// Synthetic unit tests for the macOS physical footprint harness.
// All memory numbers and process fixtures below are synthetic test data, not real measurements.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  classifyProcessRole,
  compareSummaries,
  deduplicateProcesses,
  formatComparisonReport,
  formatReport,
  sanitizeProcessName,
  summarizeSamples,
} from './footprint.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(SCRIPT_DIR, 'footprint.mjs');
const C_SOURCE_PATH = path.join(SCRIPT_DIR, 'footprint-macos.c');
const MIB = 1024 * 1024;

test('deduplicateProcesses removes double-counts and keeps highest match priority', () => {
  const entries = [
    {
      pid: 100,
      ppid: 1,
      name: 'Superwhisper Local',
      matchReason: 'coalition',
      physFootprintBytes: 20 * MIB,
      lifetimeMaxPhysFootprintBytes: 22 * MIB,
      rssBytes: 40 * MIB,
    },
    {
      pid: 100,
      ppid: 1,
      name: 'Superwhisper Local',
      matchReason: 'root',
      physFootprintBytes: 20 * MIB,
      lifetimeMaxPhysFootprintBytes: 21 * MIB,
      rssBytes: 40 * MIB,
    },
    {
      pid: 200,
      ppid: 100,
      name: 'node',
      matchReason: 'pgid',
      physFootprintBytes: 30 * MIB,
      lifetimeMaxPhysFootprintBytes: 35 * MIB,
      rssBytes: 50 * MIB,
    },
    {
      pid: 200,
      ppid: 100,
      name: 'node',
      matchReason: 'child',
      physFootprintBytes: 30 * MIB,
      lifetimeMaxPhysFootprintBytes: 31 * MIB,
      rssBytes: 50 * MIB,
    },
    {
      pid: 300,
      ppid: 1,
      name: 'com.apple.WebKit.WebContent',
      matchReason: 'coalition',
      physFootprintBytes: 45 * MIB,
      lifetimeMaxPhysFootprintBytes: 60 * MIB,
      rssBytes: 80 * MIB,
    },
    {
      pid: 300,
      ppid: 1,
      name: 'com.apple.WebKit.WebContent',
      matchReason: 'coalition',
      physFootprintBytes: 45 * MIB,
      lifetimeMaxPhysFootprintBytes: 65 * MIB,
      rssBytes: 80 * MIB,
    },
  ];

  const deduped = deduplicateProcesses(entries);
  assert.equal(deduped.length, 3);

  const root = deduped.find((p) => p.pid === 100);
  assert.equal(root.matchReason, 'root');
  assert.equal(root.role, 'host');
  assert.equal(root.lifetimeMaxPhysFootprintBytes, 22 * MIB);

  const child = deduped.find((p) => p.pid === 200);
  assert.equal(child.matchReason, 'child');
  assert.equal(child.role, 'node-worker');
  assert.equal(child.lifetimeMaxPhysFootprintBytes, 35 * MIB);

  const wk = deduped.find((p) => p.pid === 300);
  assert.equal(wk.matchReason, 'coalition');
  assert.equal(wk.role, 'webkit-content');
  assert.equal(wk.lifetimeMaxPhysFootprintBytes, 65 * MIB);
});

test('classifyProcessRole covers native AppKit host, WebKit XPC services, workers, and helpers', () => {
  assert.equal(classifyProcessRole('Superwhisper Local', true), 'host');
  assert.equal(classifyProcessRole('com.apple.WebKit.WebContent', false), 'webkit-content');
  assert.equal(classifyProcessRole('com.apple.WebKit.Networking', false), 'webkit-networking');
  assert.equal(classifyProcessRole('com.apple.WebKit.GPU', false), 'webkit-gpu');
  assert.equal(classifyProcessRole('com.apple.WebKit.WebContent.EnhancedSecurity', false), 'webkit-content');
  assert.equal(classifyProcessRole('com.apple.WebKit.Plugin', false), 'webkit-other');
  assert.equal(classifyProcessRole('node', false), 'node-worker');
  assert.equal(classifyProcessRole('worker.js', false), 'node-worker');
  assert.equal(classifyProcessRole('s1-worker.js', false), 'node-worker');
  assert.equal(classifyProcessRole('shortcut-helper', false), 'helper');
  assert.equal(classifyProcessRole('TessAccessibilityHelper', false), 'helper');
  assert.equal(classifyProcessRole('other-subprocess', false), 'child');
});

test('sanitizeProcessName strips home paths and control characters without leaking usernames', () => {
  assert.equal(
    sanitizeProcessName('/Users/alice/Applications/Superwhisper Local.app/Contents/MacOS/Superwhisper Local'),
    'Superwhisper Local',
  );
  assert.equal(sanitizeProcessName('/home/ubuntu/.local/bin/node'), 'node');
  assert.equal(sanitizeProcessName('/Users/alice'), 'unknown');
  assert.equal(sanitizeProcessName('/home/ubuntu/'), 'unknown');
  assert.equal(sanitizeProcessName('node\x00\x1b\r\n'), 'node');
  assert.equal(sanitizeProcessName('helper /Users/alice/private.txt'), 'helper');
  assert.equal(sanitizeProcessName(''), 'unknown');
  assert.equal(sanitizeProcessName(null), 'unknown');
});

test('summarizeSamples distinguishes zero-WebKit native idle from optional WebKit open state', () => {
  // Synthetic fixture: native AppKit idle (no WebKit processes).
  const nativeIdleSamples = [0, 250, 500].map((elapsedMs) => ({
    elapsedMs,
    rootPid: 10,
    coalitionAvailable: true,
    processes: [
      { pid: 10, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 24 * MIB, lifetimeMaxPhysFootprintBytes: 26 * MIB, rssBytes: 42 * MIB },
      { pid: 11, ppid: 10, name: 'node', matchReason: 'child', physFootprintBytes: 28 * MIB, lifetimeMaxPhysFootprintBytes: 30 * MIB, rssBytes: 50 * MIB },
      { pid: 12, ppid: 10, name: 'shortcut-helper', matchReason: 'child', physFootprintBytes: 6 * MIB, lifetimeMaxPhysFootprintBytes: 6 * MIB, rssBytes: 12 * MIB },
    ],
  }));

  const idleSummary = summarizeSamples(nativeIdleSamples, { mode: 'idle', budgetMiB: 100, synthetic: true });
  assert.equal(idleSummary.idle.webkitPresent, false);
  assert.equal(idleSummary.idle.webkitSampleCount, 0);
  assert.equal(idleSummary.idle.webkitMedianBytes, 0);
  assert.equal(idleSummary.idle.physFootprint.median, 58 * MIB);
  assert.equal(idleSummary.idle.rss.median, 104 * MIB);
  assert.equal(idleSummary.budget.idleMedian.withinBudget, true);
  assert.equal(idleSummary.budget.idleMedian.deltaMiB, -42);
  assert.equal(idleSummary.warnings.length, 0);

  // Synthetic fixture: advanced settings open, loading WKWebView XPC services.
  const webkitOpenSamples = [0, 250, 500].map((elapsedMs) => ({
    elapsedMs,
    rootPid: 10,
    coalitionAvailable: true,
    processes: [
      { pid: 10, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 30 * MIB, lifetimeMaxPhysFootprintBytes: 32 * MIB, rssBytes: 55 * MIB },
      { pid: 11, ppid: 10, name: 'node', matchReason: 'child', physFootprintBytes: 28 * MIB, lifetimeMaxPhysFootprintBytes: 30 * MIB, rssBytes: 50 * MIB },
      { pid: 12, ppid: 10, name: 'shortcut-helper', matchReason: 'child', physFootprintBytes: 6 * MIB, lifetimeMaxPhysFootprintBytes: 6 * MIB, rssBytes: 12 * MIB },
      { pid: 20, ppid: 1, name: 'com.apple.WebKit.WebContent', matchReason: 'coalition', physFootprintBytes: 52 * MIB, lifetimeMaxPhysFootprintBytes: 60 * MIB, rssBytes: 90 * MIB },
      { pid: 21, ppid: 1, name: 'com.apple.WebKit.Networking', matchReason: 'coalition', physFootprintBytes: 8 * MIB, lifetimeMaxPhysFootprintBytes: 10 * MIB, rssBytes: 18 * MIB },
      { pid: 22, ppid: 1, name: 'com.apple.WebKit.GPU', matchReason: 'coalition', physFootprintBytes: 16 * MIB, lifetimeMaxPhysFootprintBytes: 20 * MIB, rssBytes: 30 * MIB },
    ],
  }));

  const webkitSummary = summarizeSamples(webkitOpenSamples, { mode: 'idle', budgetMiB: 100, synthetic: true });
  assert.equal(webkitSummary.idle.webkitPresent, true);
  assert.equal(webkitSummary.idle.webkitSampleCount, 3);
  assert.equal(webkitSummary.idle.webkitMedianBytes, 76 * MIB);
  assert.equal(webkitSummary.idle.roleMedianBytes['webkit-content'], 52 * MIB);
  assert.equal(webkitSummary.idle.roleMedianBytes['webkit-networking'], 8 * MIB);
  assert.equal(webkitSummary.idle.roleMedianBytes['webkit-gpu'], 16 * MIB);
  assert.equal(webkitSummary.budget.idleMedian.withinBudget, false);
  assert.equal(webkitSummary.budget.idleMedian.deltaMiB, 40);
});

test('summarizeSamples tracks staggered worker peaks and transient 1-sample workers without inflating simultaneous peak', () => {
  // Synthetic fixture: Cohere spikes and exits, then S1 spikes, plus a 1-sample transient helper.
  const samples = [
    {
      elapsedMs: 0,
      rootPid: 10,
      coalitionAvailable: true,
      processes: [
        { pid: 10, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 25 * MIB, lifetimeMaxPhysFootprintBytes: 25 * MIB, rssBytes: 40 * MIB },
      ],
    },
    {
      elapsedMs: 250,
      rootPid: 10,
      coalitionAvailable: true,
      processes: [
        { pid: 10, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 25 * MIB, lifetimeMaxPhysFootprintBytes: 25 * MIB, rssBytes: 40 * MIB },
        // Cohere worker spikes to 520 MiB then exits before t=500.
        { pid: 101, ppid: 10, name: 'worker.js', matchReason: 'child', physFootprintBytes: 520 * MIB, lifetimeMaxPhysFootprintBytes: 540 * MIB, rssBytes: 600 * MIB },
        // Transient helper appears for 1 sample only.
        { pid: 103, ppid: 10, name: 'transient-helper', matchReason: 'child', physFootprintBytes: 5 * MIB, lifetimeMaxPhysFootprintBytes: 12 * MIB, rssBytes: 8 * MIB },
      ],
    },
    {
      elapsedMs: 500,
      rootPid: 10,
      coalitionAvailable: true,
      processes: [
        { pid: 10, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 25 * MIB, lifetimeMaxPhysFootprintBytes: 25 * MIB, rssBytes: 40 * MIB },
        // S1 worker spikes to 470 MiB after Cohere exited.
        { pid: 102, ppid: 10, name: 's1-worker.js', matchReason: 'child', physFootprintBytes: 470 * MIB, lifetimeMaxPhysFootprintBytes: 490 * MIB, rssBytes: 510 * MIB },
      ],
    },
  ];

  const summary = summarizeSamples(samples, { mode: 'active', budgetMiB: 100, synthetic: true });
  // Simultaneous peak is at t=250: 25 + 520 + 5 = 550 MiB.
  assert.equal(summary.activeHighWater.elapsedMs, 250);
  assert.equal(summary.activeHighWater.totalPhysFootprintBytes, 550 * MIB);
  // Staggered lifetime-max upper bound is 25 + 540 + 12 + 490 = 1067 MiB.
  assert.equal(summary.summedLifetimeMaxUpperBoundBytes, 1067 * MIB);
  assert.equal(summary.staggeredDeltaBytes, (1067 - 550) * MIB);
  assert.equal(summary.budget.idleMedian.withinBudget, false);
  assert.equal(summary.budget.activeHighWater.withinBudget, false);

  const transient = summary.transientPidPeaks.find((p) => p.pid === 103);
  assert.ok(transient);
  assert.equal(transient.samplesSeen, 1);
  assert.equal(transient.maxLifetimePhysFootprintBytes, 12 * MIB);

  const report = formatReport(summary);
  assert.match(report, /synthetic fixture/i);
  assert.match(report, /upper bound/i);
  assert.match(report, /550\.00 MiB/);
  assert.match(report, /1067\.00 MiB/);
});

test('summarizeSamples emits warnings for coalitionAvailable=false and interval > 500ms', () => {
  const samples = [
    {
      elapsedMs: 0,
      rootPid: 50,
      coalitionAvailable: false,
      processes: [
        { pid: 50, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 20 * MIB, lifetimeMaxPhysFootprintBytes: 20 * MIB, rssBytes: 30 * MIB },
      ],
    },
    {
      elapsedMs: 750,
      rootPid: 50,
      coalitionAvailable: true,
      processes: [
        { pid: 50, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 20 * MIB, lifetimeMaxPhysFootprintBytes: 20 * MIB, rssBytes: 30 * MIB },
      ],
    },
  ];

  const summary = summarizeSamples(samples, { budgetMiB: 100, intervalMs: 750 });
  assert.equal(summary.coalitionAvailable, false);
  assert.ok(summary.warnings.some((w) => w.includes('PROC_PIDCOALITIONINFO')));
  assert.ok(summary.warnings.some((w) => w.includes('500 ms')));

  const report = formatReport(summary);
  assert.match(report, /## Warnings/);
});

test('static checks on scripts/footprint-macos.c verify API usage and privacy exclusions', () => {
  const src = fs.readFileSync(C_SOURCE_PATH, 'utf8');
  assert.match(src, /\bproc_listallpids\b/);
  assert.doesNotMatch(src, /est_bytes|got_bytes/);
  assert.match(src, /\bproc_pid_rusage\b/);
  assert.match(src, /\bRUSAGE_INFO_V4\b/);
  assert.match(src, /\bri_phys_footprint\b/);
  assert.match(src, /\bri_lifetime_max_phys_footprint\b/);
  assert.match(src, /\bPROC_PIDCOALITIONINFO\b/);
  assert.doesNotMatch(src, /KERN_PROCARGS/);
  assert.doesNotMatch(src, /\bps\s/);
});

test('CLI --from-jsonl runs end-to-end and live mode fails cleanly on non-macOS', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-footprint-test-'));
  const jsonlPath = path.join(tmpDir, 'synthetic-samples.jsonl');
  try {
    // Synthetic fixture JSONL with duplicate PID entry to verify end-to-end dedup.
    const lines = [
      {
        elapsedMs: 0,
        rootPid: 10,
        coalitionAvailable: true,
        processes: [
          { pid: 10, ppid: 1, name: '/Users/alice/app/Superwhisper Local', matchReason: 'root', physFootprintBytes: 22 * MIB, lifetimeMaxPhysFootprintBytes: 24 * MIB, rssBytes: 38 * MIB },
          { pid: 10, ppid: 1, name: '/Users/alice/app/Superwhisper Local', matchReason: 'pgid', physFootprintBytes: 22 * MIB, lifetimeMaxPhysFootprintBytes: 24 * MIB, rssBytes: 38 * MIB },
          { pid: 11, ppid: 10, name: '/home/bob/bin/node', matchReason: 'child', physFootprintBytes: 30 * MIB, lifetimeMaxPhysFootprintBytes: 33 * MIB, rssBytes: 52 * MIB },
        ],
      },
      {
        elapsedMs: 250,
        rootPid: 10,
        coalitionAvailable: true,
        processes: [
          { pid: 10, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 22 * MIB, lifetimeMaxPhysFootprintBytes: 24 * MIB, rssBytes: 38 * MIB },
          { pid: 11, ppid: 10, name: 'node', matchReason: 'child', physFootprintBytes: 30 * MIB, lifetimeMaxPhysFootprintBytes: 33 * MIB, rssBytes: 52 * MIB },
        ],
      },
    ];
    fs.writeFileSync(jsonlPath, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');

    const jsonRun = spawnSync(
      process.execPath,
      [CLI_PATH, '--from-jsonl', jsonlPath, '--budget-mib', '100', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(jsonRun.status, 0, jsonRun.stderr);
    const parsed = JSON.parse(jsonRun.stdout);
    assert.equal(parsed.idle.physFootprint.median, 52 * MIB);
    assert.equal(parsed.budget.idleMedian.withinBudget, true);
    assert.doesNotMatch(jsonRun.stdout, /\/Users\/alice/);
    assert.doesNotMatch(jsonRun.stdout, /\/home\/bob/);

    const mdRun = spawnSync(
      process.execPath,
      [CLI_PATH, '--from-jsonl', jsonlPath, '--budget-mib', '100'],
      { encoding: 'utf8' },
    );
    assert.equal(mdRun.status, 0, mdRun.stderr);
    assert.match(mdRun.stdout, /# Footprint Report/);
    assert.match(mdRun.stdout, /PASS/);

    if (process.platform !== 'darwin') {
      const liveRun = spawnSync(
        process.execPath,
        [CLI_PATH, '--pid', '1234'],
        { encoding: 'utf8' },
      );
      assert.notEqual(liveRun.status, 0);
      assert.match(liveRun.stderr, /requires macOS/);
      assert.match(liveRun.stderr, /--from-jsonl/);

      const compileRun = spawnSync(
        process.execPath,
        [CLI_PATH, '--verify-compile-only'],
        { encoding: 'utf8' },
      );
      assert.notEqual(compileRun.status, 0);
      assert.match(compileRun.stderr, /requires macOS/);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compareSummaries computes exact signed deltas, per-role breakdowns, and budget transitions', () => {
  const baselineSamples = [
    {
      elapsedMs: 0,
      rootPid: 10,
      coalitionAvailable: true,
      processes: [
        { pid: 10, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 42 * MIB, lifetimeMaxPhysFootprintBytes: 44 * MIB, rssBytes: 60 * MIB },
        { pid: 11, ppid: 10, name: 's1-worker.js', matchReason: 'child', physFootprintBytes: 500 * MIB, lifetimeMaxPhysFootprintBytes: 540 * MIB, rssBytes: 580 * MIB },
        { pid: 12, ppid: 10, name: 'shortcut-helper', matchReason: 'child', physFootprintBytes: 8 * MIB, lifetimeMaxPhysFootprintBytes: 9 * MIB, rssBytes: 14 * MIB },
        { pid: 20, ppid: 1, name: 'com.apple.WebKit.WebContent', matchReason: 'coalition', physFootprintBytes: 60 * MIB, lifetimeMaxPhysFootprintBytes: 65 * MIB, rssBytes: 95 * MIB },
      ],
    },
    {
      elapsedMs: 100,
      rootPid: 10,
      coalitionAvailable: true,
      processes: [
        { pid: 10, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 42 * MIB, lifetimeMaxPhysFootprintBytes: 44 * MIB, rssBytes: 60 * MIB },
        { pid: 11, ppid: 10, name: 's1-worker.js', matchReason: 'child', physFootprintBytes: 700 * MIB, lifetimeMaxPhysFootprintBytes: 720 * MIB, rssBytes: 760 * MIB },
        { pid: 12, ppid: 10, name: 'shortcut-helper', matchReason: 'child', physFootprintBytes: 8 * MIB, lifetimeMaxPhysFootprintBytes: 9 * MIB, rssBytes: 14 * MIB },
        { pid: 20, ppid: 1, name: 'com.apple.WebKit.WebContent', matchReason: 'coalition', physFootprintBytes: 60 * MIB, lifetimeMaxPhysFootprintBytes: 65 * MIB, rssBytes: 95 * MIB },
      ],
    },
  ];

  const candidateSamples = [
    {
      elapsedMs: 0,
      rootPid: 30,
      coalitionAvailable: true,
      processes: [
        { pid: 30, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 40 * MIB, lifetimeMaxPhysFootprintBytes: 41 * MIB, rssBytes: 56 * MIB },
        { pid: 31, ppid: 30, name: 's1-worker.js', matchReason: 'child', physFootprintBytes: 42 * MIB, lifetimeMaxPhysFootprintBytes: 45 * MIB, rssBytes: 64 * MIB },
        { pid: 32, ppid: 30, name: 'shortcut-helper', matchReason: 'child', physFootprintBytes: 6 * MIB, lifetimeMaxPhysFootprintBytes: 6 * MIB, rssBytes: 12 * MIB },
        { pid: 33, ppid: 30, name: 'other-child', matchReason: 'child', physFootprintBytes: 4 * MIB, lifetimeMaxPhysFootprintBytes: 5 * MIB, rssBytes: 8 * MIB },
      ],
    },
    {
      elapsedMs: 100,
      rootPid: 30,
      coalitionAvailable: true,
      processes: [
        { pid: 30, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 40 * MIB, lifetimeMaxPhysFootprintBytes: 41 * MIB, rssBytes: 56 * MIB },
        { pid: 31, ppid: 30, name: 's1-worker.js', matchReason: 'child', physFootprintBytes: 42 * MIB, lifetimeMaxPhysFootprintBytes: 45 * MIB, rssBytes: 64 * MIB },
        { pid: 32, ppid: 30, name: 'shortcut-helper', matchReason: 'child', physFootprintBytes: 6 * MIB, lifetimeMaxPhysFootprintBytes: 6 * MIB, rssBytes: 12 * MIB },
        { pid: 33, ppid: 30, name: 'other-child', matchReason: 'child', physFootprintBytes: 4 * MIB, lifetimeMaxPhysFootprintBytes: 5 * MIB, rssBytes: 8 * MIB },
      ],
    },
  ];

  const baseSummary = summarizeSamples(baselineSamples, { mode: 'active', budgetMiB: 100, synthetic: true });
  const candSummary = summarizeSamples(candidateSamples, { mode: 'active', budgetMiB: 100, synthetic: true });

  const comparison = compareSummaries(baseSummary, candSummary, {
    baselineLabel: '/Users/alice/captures/CoreML Baseline',
    candidateLabel: 'Metal Candidate\x1b[31m',
  });

  // Labels are sanitized.
  assert.equal(comparison.labels.baseline, 'CoreML Baseline');
  assert.equal(comparison.labels.candidate, 'Metal Candidate[31m');
  assert.equal(comparison.synthetic, true);

  // Baseline idle median = (610 + 810) / 2 = 710 MiB; candidate = 92 MiB -> -618 MiB.
  assert.equal(comparison.deltas.idlePhysFootprintMedian.deltaBytes, -618 * MIB);
  assert.equal(comparison.deltas.idlePhysFootprintMedian.deltaMiB, -618);
  assert.equal(comparison.deltas.idlePhysFootprintMedian.deltaPct, -87.04);

  // Baseline idle p95 = 810 MiB; candidate = 92 MiB -> -718 MiB.
  assert.equal(comparison.deltas.idlePhysFootprintP95.deltaMiB, -718);

  // Baseline RSS median = (749 + 929) / 2 = 839 MiB; candidate = 140 MiB -> -699 MiB.
  assert.equal(comparison.deltas.idleRssMedian.deltaMiB, -699);

  // Baseline active peak = 810 MiB; candidate = 92 MiB -> -718 MiB.
  assert.equal(comparison.deltas.activeHighWaterPhysFootprint.deltaBytes, -718 * MIB);
  assert.equal(comparison.deltas.activeHighWaterPhysFootprint.deltaMiB, -718);

  // Baseline summed lifetime max = 44 + 720 + 9 + 65 = 838 MiB; candidate = 41 + 45 + 6 + 5 = 97 MiB -> -741 MiB.
  assert.equal(comparison.deltas.summedLifetimeMaxUpperBound.deltaBytes, -741 * MIB);
  assert.equal(comparison.deltas.summedLifetimeMaxUpperBound.deltaMiB, -741);

  // Per-role deltas include roles exclusive to either capture.
  assert.equal(comparison.roleDeltas.idleMedian.host.deltaMiB, -2);
  assert.equal(comparison.roleDeltas.idleMedian['node-worker'].deltaMiB, -558);
  assert.equal(comparison.roleDeltas.idleMedian.helper.deltaMiB, -2);
  assert.equal(comparison.roleDeltas.idleMedian['webkit-content'].deltaMiB, -60);
  assert.equal(comparison.roleDeltas.idleMedian.child.deltaMiB, 4);
  assert.equal(comparison.roleDeltas.idleMedian.child.deltaPct, null);

  assert.equal(comparison.roleDeltas.activeHighWater['node-worker'].deltaMiB, -658);

  // Budget compliance transitions.
  assert.equal(comparison.budget.idleMedian.transition, 'FAIL -> PASS');
  assert.equal(comparison.budget.activeHighWater.transition, 'FAIL -> PASS');
  assert.equal(comparison.warnings.length, 0);

  const report = formatComparisonReport(comparison);
  assert.match(report, /# Footprint Comparison Report \(synthetic fixture\)/);
  assert.match(report, /-618\.00 MiB/);
  assert.match(report, /-718\.00 MiB/);
  assert.match(report, /-741\.00 MiB/);
  assert.match(report, /\+4\.00 MiB/);
  assert.match(report, /FAIL -> PASS/);
  assert.match(report, /`webkit-content`/);
  assert.doesNotMatch(report, /\/Users\/alice/);
});

test('compareSummaries warns when coalitionAvailable is false, modes differ, or budgets differ', () => {
  const baseSamples = [
    {
      elapsedMs: 0,
      rootPid: 1,
      coalitionAvailable: false,
      processes: [
        { pid: 1, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 30 * MIB, lifetimeMaxPhysFootprintBytes: 30 * MIB, rssBytes: 40 * MIB },
      ],
    },
  ];
  const candSamples = [
    {
      elapsedMs: 0,
      rootPid: 2,
      coalitionAvailable: false,
      processes: [
        { pid: 2, ppid: 1, name: 'Superwhisper Local', matchReason: 'root', physFootprintBytes: 35 * MIB, lifetimeMaxPhysFootprintBytes: 35 * MIB, rssBytes: 45 * MIB },
      ],
    },
  ];

  const base = summarizeSamples(baseSamples, { mode: 'idle', budgetMiB: 100 });
  const cand = summarizeSamples(candSamples, { mode: 'active', budgetMiB: 200 });
  const comparison = compareSummaries(base, cand, { baseline: 'A', candidate: 'B' });

  assert.equal(comparison.deltas.idlePhysFootprintMedian.deltaMiB, 5);
  assert.equal(comparison.budget.idleMedian.transition, 'PASS -> PASS');
  assert.ok(comparison.warnings.some((w) => w.includes('Baseline "A"') && w.includes('PROC_PIDCOALITIONINFO')));
  assert.ok(comparison.warnings.some((w) => w.includes('Candidate "B"') && w.includes('PROC_PIDCOALITIONINFO')));
  assert.ok(comparison.warnings.some((w) => w.includes('Mode mismatch')));
  assert.ok(comparison.warnings.some((w) => w.includes('Budget mismatch')));

  const report = formatComparisonReport(comparison);
  assert.match(report, /## Warnings/);
  assert.match(report, /\+5\.00 MiB/);
  assert.match(report, /PASS -> PASS/);

  assert.throws(() => compareSummaries(null, cand), TypeError);
  assert.throws(() => compareSummaries(base, null), TypeError);
});

test('CLI --compare outputs markdown and JSON with signed deltas and sanitized names', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-footprint-compare-'));
  const basePath = path.join(tmpDir, 'baseline.jsonl');
  const candPath = path.join(tmpDir, 'candidate.jsonl');
  try {
    const baseLines = [
      {
        elapsedMs: 0,
        rootPid: 10,
        coalitionAvailable: false,
        processes: [
          { pid: 10, ppid: 1, name: '/Users/alice/app/Superwhisper Local', matchReason: 'root', physFootprintBytes: 42 * MIB, lifetimeMaxPhysFootprintBytes: 45 * MIB, rssBytes: 60 * MIB },
          { pid: 11, ppid: 10, name: '/home/bob/bin/s1-worker.js', matchReason: 'child', physFootprintBytes: 80 * MIB, lifetimeMaxPhysFootprintBytes: 90 * MIB, rssBytes: 100 * MIB },
        ],
      },
    ];
    const candLines = [
      {
        elapsedMs: 0,
        rootPid: 20,
        coalitionAvailable: true,
        processes: [
          { pid: 20, ppid: 1, name: '/Users/alice/app/Superwhisper Local', matchReason: 'root', physFootprintBytes: 40 * MIB, lifetimeMaxPhysFootprintBytes: 41 * MIB, rssBytes: 55 * MIB },
          { pid: 21, ppid: 20, name: '/home/bob/bin/s1-worker.js', matchReason: 'child', physFootprintBytes: 50 * MIB, lifetimeMaxPhysFootprintBytes: 52 * MIB, rssBytes: 70 * MIB },
        ],
      },
    ];
    fs.writeFileSync(basePath, `${baseLines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');
    fs.writeFileSync(candPath, `${candLines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');

    const jsonRun = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        '--compare',
        basePath,
        candPath,
        '--mode',
        'active',
        '--budget-mib',
        '100',
        '--baseline-label',
        '/Users/alice/metal-base',
        '--candidate-label',
        '/home/bob/metal-q8',
        '--json',
      ],
      { encoding: 'utf8' },
    );
    assert.equal(jsonRun.status, 0, jsonRun.stderr);
    const parsed = JSON.parse(jsonRun.stdout);
    assert.equal(parsed.labels.baseline, 'metal-base');
    assert.equal(parsed.labels.candidate, 'metal-q8');
    assert.equal(parsed.deltas.idlePhysFootprintMedian.deltaMiB, -32);
    assert.equal(parsed.deltas.activeHighWaterPhysFootprint.deltaMiB, -32);
    assert.equal(parsed.deltas.summedLifetimeMaxUpperBound.deltaMiB, -42);
    assert.equal(parsed.roleDeltas.idleMedian.host.deltaMiB, -2);
    assert.equal(parsed.roleDeltas.idleMedian['node-worker'].deltaMiB, -30);
    assert.equal(parsed.budget.activeHighWater.transition, 'FAIL -> PASS');
    assert.ok(parsed.warnings.some((w) => w.includes('PROC_PIDCOALITIONINFO')));
    assert.doesNotMatch(jsonRun.stdout, /\/Users\/alice/);
    assert.doesNotMatch(jsonRun.stdout, /\/home\/bob/);

    const mdRun = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        '--compare',
        basePath,
        candPath,
        '--mode',
        'active',
        '--budget-mib',
        '100',
      ],
      { encoding: 'utf8' },
    );
    assert.equal(mdRun.status, 0, mdRun.stderr);
    assert.match(mdRun.stdout, /# Footprint Comparison Report/);
    assert.match(mdRun.stdout, /baseline\.jsonl/);
    assert.match(mdRun.stdout, /candidate\.jsonl/);
    assert.match(mdRun.stdout, /-32\.00 MiB/);
    assert.match(mdRun.stdout, /FAIL -> PASS/);
    assert.match(mdRun.stdout, /## Warnings/);
    assert.doesNotMatch(mdRun.stdout, /\/Users\/alice/);
    assert.doesNotMatch(mdRun.stdout, /\/home\/bob/);

    // Missing second path fails cleanly.
    const missingArg = spawnSync(process.execPath, [CLI_PATH, '--compare', basePath], { encoding: 'utf8' });
    assert.notEqual(missingArg.status, 0);
    assert.match(missingArg.stderr, /--compare requires two JSONL/);

    // Combining --compare and --from-jsonl fails cleanly.
    const conflictRun = spawnSync(
      process.execPath,
      [CLI_PATH, '--compare', basePath, candPath, '--from-jsonl', basePath],
      { encoding: 'utf8' },
    );
    assert.notEqual(conflictRun.status, 0);
    assert.match(conflictRun.stderr, /Cannot combine --compare with --from-jsonl/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('the default budget is exactly 100 decimal megabytes across the whole tree', () => {
  const snapshot = summarizeSamples([{
    rootPid: 12, timestampMs: 1,
    processes: [
      { pid: 12, ppid: 1, matchReason: 'root', name: 'tess-voice', physFootprintBytes: 60_000_000 },
      { pid: 14, ppid: 12, matchReason: 'child', name: 'tess-engine', physFootprintBytes: 40_000_001 }
    ],
  }]);
  assert.equal(snapshot.budget.budgetBytes, 100_000_000);
  assert.equal(snapshot.budget.activeHighWater.withinBudget, false);
  assert.equal(classifyProcessRole('tess-engine'), 'node-worker');
  assert.equal(classifyProcessRole('tess-ane'), 'helper');
  assert.equal(classifyProcessRole('tess-nano'), 'helper');
});
