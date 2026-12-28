#!/usr/bin/env node
/**
 * scripts/footprint.mjs — macOS whole-process-group physical footprint harness.
 *
 * Pure library exports:
 *   - classifyProcessRole(name, isRoot)
 *   - sanitizeProcessName(raw)
 *   - deduplicateProcesses(entries)
 *   - summarizeSamples(samples, options)
 *   - formatReport(summary)
 *   - compareSummaries(baselineSummary, candidateSummary, labels)
 *   - formatComparisonReport(comparison)
 *
 * CLI modes:
 *   - Offline replay (Linux & macOS):
 *       node scripts/footprint.mjs --from-jsonl <path> [--mode idle|active] [--budget-mib N] [--json]
 *   - Side-by-side A/B comparison (Linux & macOS):
 *       node scripts/footprint.mjs --compare <baseline.jsonl> <candidate.jsonl>
 *         [--mode idle|active] [--budget-mib N]
 *         [--baseline-label <label>] [--candidate-label <label>] [--json]
 *   - Live sampling (macOS only; compiles scripts/footprint-macos.c into a temp cache):
 *       node scripts/footprint.mjs --pid <pid> [--mode idle|active] [--duration-ms 5000]
 *         [--interval-ms 250] [--budget-mib N] [--no-coalition] [--out-jsonl <path>] [--json]
 *   - Compile check (macOS only):
 *       node scripts/footprint.mjs --verify-compile-only
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const BYTES_PER_MIB = 1024 * 1024;
const MAX_NAME_LENGTH = 128;

export const MATCH_PRIORITY = Object.freeze({
  root: 4,
  child: 3,
  pgid: 2,
  coalition: 1,
});

const WEBKIT_ROLES = new Set([
  'webkit-content',
  'webkit-networking',
  'webkit-gpu',
  'webkit-other',
]);

/**
 * Strip directory paths (including /Users/... and /home/...) and ASCII control
 * characters from a process name, keeping only a safe basename.
 */
export function sanitizeProcessName(raw) {
  if (typeof raw !== 'string') {
    return 'unknown';
  }
  // Remove ASCII control characters (0x00-0x1F, 0x7F).
  let cleaned = raw.replace(/[\x00-\x1f\x7f]+/g, '').trim();
  if (!cleaned) {
    return 'unknown';
  }

  // If the string looks like a filesystem path, keep only the final segment
  // and guard against bare /Users/<user> or /home/<user> leaking a username.
  if (cleaned.includes('/')) {
    const trimmed = cleaned.replace(/\/+$/, '');
    if (!trimmed) {
      return 'unknown';
    }
    if (/^\/(?:Users|home)\/[^/]+$/.test(trimmed)) {
      return 'unknown';
    }
    // If the string itself starts with a path prefix, keep only the basename
    // (preserving spaces inside macOS bundle paths like "Superwhisper Local.app").
    // Otherwise redact embedded home-directory tokens preceded by whitespace.
    if (/^(?:\/|~\/|\.\.?\/)/.test(trimmed)) {
      const idx = trimmed.lastIndexOf('/');
      cleaned = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
    } else if (/\s\/(?:Users|home)\//.test(trimmed)) {
      cleaned = trimmed.replace(/\s\/(?:Users|home)\/\S+/g, '').trim();
    } else {
      const idx = trimmed.lastIndexOf('/');
      cleaned = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
    }
  }

  cleaned = cleaned.replace(/[\x00-\x1f\x7f]+/g, '').trim();
  if (!cleaned) {
    return 'unknown';
  }
  return cleaned.length > MAX_NAME_LENGTH ? cleaned.slice(0, MAX_NAME_LENGTH) : cleaned;
}

/**
 * Classify a sanitized process name into a reporting role.
 * Roles:
 *   'host' | 'webkit-content' | 'webkit-networking' | 'webkit-gpu' |
 *   'webkit-other' | 'node-worker' | 'helper' | 'child'
 */
export function classifyProcessRole(name, isRoot = false) {
  if (isRoot) {
    return 'host';
  }
  const safe = sanitizeProcessName(name).toLowerCase();
  if (safe.includes('webkit.webcontent')) {
    return 'webkit-content';
  }
  if (safe.includes('webkit.networking')) {
    return 'webkit-networking';
  }
  if (safe.includes('webkit.gpu')) {
    return 'webkit-gpu';
  }
  if (safe.includes('webkit')) {
    return 'webkit-other';
  }
  if (safe === 'tess-engine' || safe === 'tess-s1' || safe.includes('worker') || /^node(?:\b|[-_.])/.test(safe)) {
    return 'node-worker';
  }
  if (
    safe === 'tess-ane' ||
    safe === 'tess-nano' ||
    safe.includes('helper') ||
    safe.includes('shortcut') ||
    safe.includes('accessibility') ||
    safe.includes('hotkey')
  ) {
    return 'helper';
  }
  return 'child';
}

function toNonNegNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Deduplicate process entries by PID, keeping the strongest matchReason
 * priority (root > child > pgid > coalition) while retaining the highest
 * observed lifetimeMaxPhysFootprintBytes for that PID.
 */
export function deduplicateProcesses(entries) {
  if (!Array.isArray(entries)) {
    return [];
  }
  const byPid = new Map();

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const pid = Number(entry.pid);
    if (!Number.isInteger(pid) || pid <= 0) {
      continue;
    }

    const matchReason = Object.prototype.hasOwnProperty.call(MATCH_PRIORITY, entry.matchReason)
      ? entry.matchReason
      : 'coalition';
    const priority = MATCH_PRIORITY[matchReason];
    const name = sanitizeProcessName(entry.name);
    const physFootprintBytes = toNonNegNumber(entry.physFootprintBytes);
    const lifetimeMaxPhysFootprintBytes = Math.max(
      toNonNegNumber(entry.lifetimeMaxPhysFootprintBytes),
      physFootprintBytes,
    );
    const rssBytes = toNonNegNumber(entry.rssBytes);
    const ppid = Number.isInteger(Number(entry.ppid)) ? Number(entry.ppid) : 0;

    const normalized = {
      pid,
      ppid,
      role: classifyProcessRole(name, matchReason === 'root'),
      name,
      matchReason,
      physFootprintBytes,
      lifetimeMaxPhysFootprintBytes,
      rssBytes,
    };

    const existing = byPid.get(pid);
    if (!existing) {
      byPid.set(pid, normalized);
      continue;
    }

    const existingPriority = MATCH_PRIORITY[existing.matchReason] ?? 0;
    const maxLifetime = Math.max(
      existing.lifetimeMaxPhysFootprintBytes,
      normalized.lifetimeMaxPhysFootprintBytes,
    );

    if (
      priority > existingPriority ||
      (priority === existingPriority && normalized.physFootprintBytes > existing.physFootprintBytes)
    ) {
      byPid.set(pid, {
        ...normalized,
        lifetimeMaxPhysFootprintBytes: maxLifetime,
      });
    } else {
      existing.lifetimeMaxPhysFootprintBytes = maxLifetime;
    }
  }

  return Array.from(byPid.values()).sort((a, b) => a.pid - b.pid);
}

function computeStats(values) {
  if (!values.length) {
    return { min: 0, median: 0, mean: 0, p95: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Idx = Math.min(n - 1, Math.max(0, Math.ceil(0.95 * n) - 1));
  return {
    min: sorted[0],
    median,
    mean: sum / n,
    p95: sorted[p95Idx],
    max: sorted[n - 1],
  };
}

function bytesToMiB(bytes) {
  return bytes / BYTES_PER_MIB;
}

function roundMiB(bytes) {
  const rounded = Math.round(bytesToMiB(bytes) * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function evaluateBudget(bytes, budgetBytes) {
  const deltaBytes = bytes - budgetBytes;
  return {
    bytes,
    mib: roundMiB(bytes),
    withinBudget: bytes <= budgetBytes,
    deltaBytes,
    deltaMiB: roundMiB(deltaBytes),
  };
}

/**
 * Summarize an array of raw JSONL sample objects into idle steady-state metrics,
 * simultaneous active high-water, staggered lifetime-max upper bound, per-role
 * breakdowns, budget comparison, and warnings.
 */
export function summarizeSamples(samples, options = {}) {
  if (!Array.isArray(samples)) {
    throw new TypeError('samples must be an array');
  }

  const budgetMiB =
    Number.isFinite(Number(options.budgetMiB)) && Number(options.budgetMiB) > 0
      ? Number(options.budgetMiB)
      : 100_000_000 / BYTES_PER_MIB;
  const budgetBytes = Math.round(budgetMiB * BYTES_PER_MIB);
  const mode = options.mode === 'active' ? 'active' : 'idle';
  const warnings = [];

  if (samples.length === 0) {
    warnings.push('No samples provided.');
    const emptyStats = computeStats([]);
    return {
      mode,
      sampleCount: 0,
      durationMs: 0,
      rootPid: null,
      coalitionAvailable: null,
      synthetic: Boolean(options.synthetic),
      idle: {
        physFootprint: emptyStats,
        rss: emptyStats,
        roleMedianBytes: {},
        webkitPresent: false,
        webkitSampleCount: 0,
        webkitMedianBytes: 0,
        webkitMedianWhenPresentBytes: 0,
        webkitMaxBytes: 0,
      },
      activeHighWater: {
        elapsedMs: 0,
        totalPhysFootprintBytes: 0,
        totalRssBytes: 0,
        roleBytes: {},
        processCount: 0,
        processes: [],
      },
      transientPidPeaks: [],
      summedLifetimeMaxUpperBoundBytes: 0,
      summedSamplePeakUpperBoundBytes: 0,
      staggeredDeltaBytes: 0,
      budget: {
        budgetMiB,
        budgetBytes,
        idleMedian: evaluateBudget(0, budgetBytes),
        activeHighWater: evaluateBudget(0, budgetBytes),
      },
      warnings,
    };
  }

  const ordered = [...samples].sort(
    (a, b) => toNonNegNumber(a?.elapsedMs) - toNonNegNumber(b?.elapsedMs),
  );

  const totalPhysSeries = [];
  const totalRssSeries = [];
  const webkitSeries = [];
  const webkitPresentSeries = [];
  const rolesSeen = new Set();
  const sampleRoleMaps = [];
  const pidMap = new Map();

  let coalitionAvailable = null;
  let coalitionFalseSeen = false;
  let rootPid = null;
  let peakSample = null;
  let maxIntervalMs = 0;

  for (let i = 0; i < ordered.length; i++) {
    const raw = ordered[i] ?? {};
    const elapsedMs = toNonNegNumber(raw.elapsedMs);
    if (i > 0) {
      const prevMs = toNonNegNumber(ordered[i - 1]?.elapsedMs);
      const dt = elapsedMs - prevMs;
      if (dt > maxIntervalMs) {
        maxIntervalMs = dt;
      }
    }

    if (rootPid === null && Number.isInteger(Number(raw.rootPid)) && Number(raw.rootPid) > 0) {
      rootPid = Number(raw.rootPid);
    }

    if (raw.coalitionAvailable === false) {
      coalitionFalseSeen = true;
      coalitionAvailable = false;
    } else if (raw.coalitionAvailable === true && !coalitionFalseSeen) {
      coalitionAvailable = true;
    }

    const processes = deduplicateProcesses(raw.processes ?? []);
    let samplePhys = 0;
    let sampleRss = 0;
    let sampleWebkit = 0;
    const roleBytes = {};

    for (const p of processes) {
      samplePhys += p.physFootprintBytes;
      sampleRss += p.rssBytes;
      roleBytes[p.role] = (roleBytes[p.role] ?? 0) + p.physFootprintBytes;
      rolesSeen.add(p.role);
      if (WEBKIT_ROLES.has(p.role)) {
        sampleWebkit += p.physFootprintBytes;
      }

      const prevPid = pidMap.get(p.pid);
      if (!prevPid) {
        pidMap.set(p.pid, {
          pid: p.pid,
          name: p.name,
          role: p.role,
          matchReason: p.matchReason,
          samplesSeen: 1,
          firstSeenMs: elapsedMs,
          lastSeenMs: elapsedMs,
          maxPhysFootprintBytes: p.physFootprintBytes,
          maxLifetimePhysFootprintBytes: p.lifetimeMaxPhysFootprintBytes,
          maxRssBytes: p.rssBytes,
        });
      } else {
        prevPid.samplesSeen += 1;
        prevPid.lastSeenMs = elapsedMs;
        if ((MATCH_PRIORITY[p.matchReason] ?? 0) > (MATCH_PRIORITY[prevPid.matchReason] ?? 0)) {
          prevPid.matchReason = p.matchReason;
          prevPid.role = p.role;
          prevPid.name = p.name;
        }
        prevPid.maxPhysFootprintBytes = Math.max(prevPid.maxPhysFootprintBytes, p.physFootprintBytes);
        prevPid.maxLifetimePhysFootprintBytes = Math.max(
          prevPid.maxLifetimePhysFootprintBytes,
          p.lifetimeMaxPhysFootprintBytes,
        );
        prevPid.maxRssBytes = Math.max(prevPid.maxRssBytes, p.rssBytes);
      }
    }

    totalPhysSeries.push(samplePhys);
    totalRssSeries.push(sampleRss);
    webkitSeries.push(sampleWebkit);
    if (processes.some((p) => WEBKIT_ROLES.has(p.role))) {
      webkitPresentSeries.push(sampleWebkit);
    }
    sampleRoleMaps.push(roleBytes);

    if (!peakSample || samplePhys > peakSample.totalPhysFootprintBytes) {
      peakSample = {
        elapsedMs,
        totalPhysFootprintBytes: samplePhys,
        totalRssBytes: sampleRss,
        roleBytes,
        processCount: processes.length,
        processes: processes.map((p) => ({
          pid: p.pid,
          name: p.name,
          role: p.role,
          matchReason: p.matchReason,
          physFootprintBytes: p.physFootprintBytes,
          lifetimeMaxPhysFootprintBytes: p.lifetimeMaxPhysFootprintBytes,
          rssBytes: p.rssBytes,
        })),
      };
    }
  }

  const roleMedianBytes = {};
  for (const role of Array.from(rolesSeen).sort()) {
    const series = sampleRoleMaps.map((m) => m[role] ?? 0);
    roleMedianBytes[role] = computeStats(series).median;
  }

  const idlePhys = computeStats(totalPhysSeries);
  const idleRss = computeStats(totalRssSeries);
  const webkitStatsAll = computeStats(webkitSeries);
  const webkitStatsWhenPresent = computeStats(webkitPresentSeries);

  const transientPidPeaks = Array.from(pidMap.values()).sort(
    (a, b) =>
      b.maxLifetimePhysFootprintBytes - a.maxLifetimePhysFootprintBytes || a.pid - b.pid,
  );
  const summedLifetimeMaxUpperBoundBytes = transientPidPeaks.reduce(
    (acc, p) => acc + p.maxLifetimePhysFootprintBytes,
    0,
  );
  const summedSamplePeakUpperBoundBytes = transientPidPeaks.reduce(
    (acc, p) => acc + p.maxPhysFootprintBytes,
    0,
  );
  const staggeredDeltaBytes = Math.max(
    0,
    summedLifetimeMaxUpperBoundBytes - peakSample.totalPhysFootprintBytes,
  );

  if (coalitionFalseSeen) {
    warnings.push(
      'PROC_PIDCOALITIONINFO was unavailable for at least one sample; WKWebView XPC processes may be omitted.',
    );
  }
  const configuredInterval = toNonNegNumber(options.intervalMs);
  if (configuredInterval > 500 || maxIntervalMs > 500) {
    const observed = Math.max(configuredInterval, maxIntervalMs);
    warnings.push(
      `Sampling interval (${Math.round(observed)} ms) exceeds 500 ms; short-lived worker peaks may be missed.`,
    );
  }

  const firstMs = toNonNegNumber(ordered[0]?.elapsedMs);
  const lastMs = toNonNegNumber(ordered[ordered.length - 1]?.elapsedMs);

  return {
    mode,
    sampleCount: ordered.length,
    durationMs: Math.max(0, lastMs - firstMs),
    rootPid,
    coalitionAvailable,
    synthetic: Boolean(options.synthetic),
    idle: {
      physFootprint: idlePhys,
      rss: idleRss,
      roleMedianBytes,
      webkitPresent: webkitPresentSeries.length > 0,
      webkitSampleCount: webkitPresentSeries.length,
      webkitMedianBytes: webkitStatsAll.median,
      webkitMedianWhenPresentBytes: webkitStatsWhenPresent.median,
      webkitMaxBytes: webkitStatsAll.max,
    },
    activeHighWater: peakSample,
    transientPidPeaks,
    summedLifetimeMaxUpperBoundBytes,
    summedSamplePeakUpperBoundBytes,
    staggeredDeltaBytes,
    budget: {
      budgetMiB,
      budgetBytes,
      idleMedian: evaluateBudget(idlePhys.median, budgetBytes),
      activeHighWater: evaluateBudget(peakSample.totalPhysFootprintBytes, budgetBytes),
    },
    warnings,
  };
}

function fmtMiB(bytes) {
  return `${roundMiB(bytes).toFixed(2)} MiB`;
}

function fmtDeltaMiB(deltaBytes) {
  const mib = roundMiB(deltaBytes);
  const sign = mib > 0 ? '+' : '';
  return `${sign}${mib.toFixed(2)} MiB`;
}

/**
 * Format a summary object returned by summarizeSamples() as a concise Markdown report.
 */
export function formatReport(summary) {
  const lines = [];
  const label = summary.synthetic ? ' (synthetic fixture)' : '';
  const coalitionLabel =
    summary.coalitionAvailable === true
      ? 'available'
      : summary.coalitionAvailable === false
        ? 'unavailable'
        : 'unknown';

  lines.push(`# Footprint Report${label}`);
  lines.push('');
  lines.push(
    `- Mode: \`${summary.mode}\` | Samples: ${summary.sampleCount} | Duration: ${summary.durationMs} ms | Root PID: ${summary.rootPid ?? 'n/a'} | Coalition: ${coalitionLabel}`,
  );
  lines.push(
    `- WebKit XPC: ${
      summary.idle.webkitPresent
        ? `present in ${summary.idle.webkitSampleCount}/${summary.sampleCount} samples (median when present ${fmtMiB(summary.idle.webkitMedianWhenPresentBytes)}, max ${fmtMiB(summary.idle.webkitMaxBytes)})`
        : '0 processes observed'
    }`,
  );
  lines.push('');

  lines.push('## Steady-State Summary');
  lines.push('');
  lines.push('| Metric | Min | Median | Mean | P95 | Max |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
  const pf = summary.idle.physFootprint;
  const rs = summary.idle.rss;
  lines.push(
    `| \`ri_phys_footprint\` | ${fmtMiB(pf.min)} | ${fmtMiB(pf.median)} | ${fmtMiB(pf.mean)} | ${fmtMiB(pf.p95)} | ${fmtMiB(pf.max)} |`,
  );
  lines.push(
    `| \`ri_resident_size\` (RSS, secondary) | ${fmtMiB(rs.min)} | ${fmtMiB(rs.median)} | ${fmtMiB(rs.mean)} | ${fmtMiB(rs.p95)} | ${fmtMiB(rs.max)} |`,
  );
  lines.push('');

  const roleEntries = Object.entries(summary.idle.roleMedianBytes).sort((a, b) => b[1] - a[1]);
  if (roleEntries.length > 0) {
    lines.push('## Per-Role Median `ri_phys_footprint`');
    lines.push('');
    lines.push('| Role | Median Footprint |');
    lines.push('| --- | ---: |');
    for (const [role, bytes] of roleEntries) {
      lines.push(`| \`${role}\` | ${fmtMiB(bytes)} |`);
    }
    lines.push('');
  }

  const hw = summary.activeHighWater;
  lines.push('## Active High-Water & Staggered Peak Upper Bound');
  lines.push('');
  lines.push(
    `- Simultaneous peak: **${fmtMiB(hw.totalPhysFootprintBytes)}** at \`${hw.elapsedMs} ms\` (${hw.processCount} processes; RSS ${fmtMiB(hw.totalRssBytes)})`,
  );
  lines.push(
    `- Summed per-PID lifetime max (**upper bound**, may overstate staggered peaks): **${fmtMiB(summary.summedLifetimeMaxUpperBoundBytes)}** (+${roundMiB(summary.staggeredDeltaBytes).toFixed(2)} MiB above simultaneous peak)`,
  );
  lines.push('');

  const hwRoles = Object.entries(hw.roleBytes ?? {}).sort((a, b) => b[1] - a[1]);
  if (hwRoles.length > 0) {
    lines.push('| Role at Simultaneous Peak | Footprint |');
    lines.push('| --- | ---: |');
    for (const [role, bytes] of hwRoles) {
      lines.push(`| \`${role}\` | ${fmtMiB(bytes)} |`);
    }
    lines.push('');
  }

  if (summary.transientPidPeaks.length > 0) {
    lines.push('| PID | Name | Role | Match | Seen | Max Observed | Lifetime Max |');
    lines.push('| ---: | --- | --- | --- | ---: | ---: | ---: |');
    for (const p of summary.transientPidPeaks) {
      lines.push(
        `| ${p.pid} | \`${p.name}\` | \`${p.role}\` | \`${p.matchReason}\` | ${p.samplesSeen} | ${fmtMiB(p.maxPhysFootprintBytes)} | ${fmtMiB(p.maxLifetimePhysFootprintBytes)} |`,
      );
    }
    lines.push('');
  }

  const b = summary.budget;
  lines.push(`## Budget (${b.budgetMiB} MiB Target)`);
  lines.push('');
  lines.push('| Check | Measured | Status | Delta |');
  lines.push('| --- | ---: | --- | ---: |');
  lines.push(
    `| Idle median | ${fmtMiB(b.idleMedian.bytes)} | ${b.idleMedian.withinBudget ? 'PASS' : 'OVER'} | ${fmtDeltaMiB(b.idleMedian.deltaBytes)} |`,
  );
  lines.push(
    `| Active simultaneous peak | ${fmtMiB(b.activeHighWater.bytes)} | ${b.activeHighWater.withinBudget ? 'PASS' : 'OVER'} | ${fmtDeltaMiB(b.activeHighWater.deltaBytes)} |`,
  );

  if (summary.warnings.length > 0) {
    lines.push('');
    lines.push('## Warnings');
    lines.push('');
    for (const w of summary.warnings) {
      lines.push(`- ${w}`);
    }
  }

  return lines.join('\n');
}

const ROLE_ORDER = [
  'host',
  'webkit-content',
  'webkit-networking',
  'webkit-gpu',
  'webkit-other',
  'node-worker',
  'helper',
  'child',
];

function sortRoles(roles) {
  const rank = new Map(ROLE_ORDER.map((r, idx) => [r, idx]));
  return [...roles].sort((a, b) => {
    const ra = rank.has(a) ? rank.get(a) : ROLE_ORDER.length;
    const rb = rank.has(b) ? rank.get(b) : ROLE_ORDER.length;
    if (ra !== rb) {
      return ra - rb;
    }
    return a.localeCompare(b);
  });
}

function sanitizeLabel(raw, fallback) {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const trimmed = raw.replace(/[\x00-\x1f\x7f]+/g, '').trim();
  if (!trimmed) {
    return fallback;
  }
  return sanitizeProcessName(trimmed);
}

function roundPct(value) {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function computeMetricDelta(baselineBytes, candidateBytes) {
  const base = toNonNegNumber(baselineBytes);
  const cand = toNonNegNumber(candidateBytes);
  const deltaBytes = cand - base;
  const deltaPct = base > 0 ? roundPct((deltaBytes / base) * 100) : null;
  return {
    baselineBytes: base,
    baselineMiB: roundMiB(base),
    candidateBytes: cand,
    candidateMiB: roundMiB(cand),
    deltaBytes,
    deltaMiB: roundMiB(deltaBytes),
    deltaPct,
  };
}

function compareRoleMaps(baselineMap, candidateMap) {
  const base = baselineMap && typeof baselineMap === 'object' ? baselineMap : {};
  const cand = candidateMap && typeof candidateMap === 'object' ? candidateMap : {};
  const roles = sortRoles(new Set([...Object.keys(base), ...Object.keys(cand)]));
  const deltas = {};
  for (const role of roles) {
    deltas[role] = computeMetricDelta(base[role] ?? 0, cand[role] ?? 0);
  }
  return deltas;
}

function formatBudgetTransition(baselineCheck, candidateCheck) {
  const basePass = Boolean(baselineCheck?.withinBudget);
  const candPass = Boolean(candidateCheck?.withinBudget);
  const baselineStatus = basePass ? 'PASS' : 'FAIL';
  const candidateStatus = candPass ? 'PASS' : 'FAIL';
  return {
    baselineWithinBudget: basePass,
    candidateWithinBudget: candPass,
    baselineStatus,
    candidateStatus,
    transition: `${baselineStatus} -> ${candidateStatus}`,
  };
}

/**
 * Compare two summary objects returned by summarizeSamples().
 * Computes exact signed byte, MiB, and percentage deltas for steady-state,
 * active high-water, staggered lifetime-max upper bound, per-role breakdowns,
 * and budget compliance transitions.
 */
export function compareSummaries(baselineSummary, candidateSummary, labels = {}) {
  if (!baselineSummary || typeof baselineSummary !== 'object') {
    throw new TypeError('baselineSummary must be an object');
  }
  if (!candidateSummary || typeof candidateSummary !== 'object') {
    throw new TypeError('candidateSummary must be an object');
  }

  const labelObj = labels && typeof labels === 'object' ? labels : {};
  const baselineLabel = sanitizeLabel(
    labelObj.baselineLabel ?? labelObj.baseline,
    'baseline',
  );
  const candidateLabel = sanitizeLabel(
    labelObj.candidateLabel ?? labelObj.candidate,
    'candidate',
  );

  const warnings = [];
  if (baselineSummary.coalitionAvailable === false) {
    warnings.push(
      `Baseline "${baselineLabel}": PROC_PIDCOALITIONINFO was unavailable for at least one sample; WKWebView XPC processes may be omitted.`,
    );
  }
  if (candidateSummary.coalitionAvailable === false) {
    warnings.push(
      `Candidate "${candidateLabel}": PROC_PIDCOALITIONINFO was unavailable for at least one sample; WKWebView XPC processes may be omitted.`,
    );
  }
  if (
    baselineSummary.mode &&
    candidateSummary.mode &&
    baselineSummary.mode !== candidateSummary.mode
  ) {
    warnings.push(
      `Mode mismatch: baseline is "${baselineSummary.mode}" while candidate is "${candidateSummary.mode}".`,
    );
  }
  const baseBudgetMiB = baselineSummary.budget?.budgetMiB ?? null;
  const candBudgetMiB = candidateSummary.budget?.budgetMiB ?? null;
  if (baseBudgetMiB !== null && candBudgetMiB !== null && baseBudgetMiB !== candBudgetMiB) {
    warnings.push(
      `Budget mismatch: baseline used ${baseBudgetMiB} MiB while candidate used ${candBudgetMiB} MiB.`,
    );
  }
  if (baselineSummary.sampleCount === 0) {
    warnings.push(`Baseline "${baselineLabel}" contains 0 samples.`);
  }
  if (candidateSummary.sampleCount === 0) {
    warnings.push(`Candidate "${candidateLabel}" contains 0 samples.`);
  }

  return {
    synthetic: Boolean(baselineSummary.synthetic || candidateSummary.synthetic),
    labels: {
      baseline: baselineLabel,
      candidate: candidateLabel,
    },
    baseline: {
      mode: baselineSummary.mode ?? null,
      sampleCount: baselineSummary.sampleCount ?? 0,
      durationMs: baselineSummary.durationMs ?? 0,
      coalitionAvailable: baselineSummary.coalitionAvailable ?? null,
      webkitPresent: Boolean(baselineSummary.idle?.webkitPresent),
    },
    candidate: {
      mode: candidateSummary.mode ?? null,
      sampleCount: candidateSummary.sampleCount ?? 0,
      durationMs: candidateSummary.durationMs ?? 0,
      coalitionAvailable: candidateSummary.coalitionAvailable ?? null,
      webkitPresent: Boolean(candidateSummary.idle?.webkitPresent),
    },
    deltas: {
      idlePhysFootprintMedian: computeMetricDelta(
        baselineSummary.idle?.physFootprint?.median,
        candidateSummary.idle?.physFootprint?.median,
      ),
      idlePhysFootprintP95: computeMetricDelta(
        baselineSummary.idle?.physFootprint?.p95,
        candidateSummary.idle?.physFootprint?.p95,
      ),
      idleRssMedian: computeMetricDelta(
        baselineSummary.idle?.rss?.median,
        candidateSummary.idle?.rss?.median,
      ),
      idleRssP95: computeMetricDelta(
        baselineSummary.idle?.rss?.p95,
        candidateSummary.idle?.rss?.p95,
      ),
      activeHighWaterPhysFootprint: computeMetricDelta(
        baselineSummary.activeHighWater?.totalPhysFootprintBytes,
        candidateSummary.activeHighWater?.totalPhysFootprintBytes,
      ),
      summedLifetimeMaxUpperBound: computeMetricDelta(
        baselineSummary.summedLifetimeMaxUpperBoundBytes,
        candidateSummary.summedLifetimeMaxUpperBoundBytes,
      ),
    },
    roleDeltas: {
      idleMedian: compareRoleMaps(
        baselineSummary.idle?.roleMedianBytes,
        candidateSummary.idle?.roleMedianBytes,
      ),
      activeHighWater: compareRoleMaps(
        baselineSummary.activeHighWater?.roleBytes,
        candidateSummary.activeHighWater?.roleBytes,
      ),
    },
    budget: {
      budgetMiB: candBudgetMiB ?? baseBudgetMiB,
      baselineBudgetMiB: baseBudgetMiB,
      candidateBudgetMiB: candBudgetMiB,
      idleMedian: formatBudgetTransition(
        baselineSummary.budget?.idleMedian,
        candidateSummary.budget?.idleMedian,
      ),
      activeHighWater: formatBudgetTransition(
        baselineSummary.budget?.activeHighWater,
        candidateSummary.budget?.activeHighWater,
      ),
    },
    warnings,
  };
}

function fmtSignedPct(pct) {
  if (pct === null || !Number.isFinite(pct)) {
    return 'n/a';
  }
  const rounded = roundPct(pct);
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(2)}%`;
}

function formatCoalitionState(value) {
  if (value === true) {
    return 'available';
  }
  if (value === false) {
    return 'unavailable';
  }
  return 'unknown';
}

/**
 * Format a comparison object returned by compareSummaries() as a Markdown report.
 */
export function formatComparisonReport(comparison) {
  const lines = [];
  const syntheticTag = comparison.synthetic ? ' (synthetic fixture)' : '';
  const baseLabel = comparison.labels.baseline;
  const candLabel = comparison.labels.candidate;

  lines.push(`# Footprint Comparison Report${syntheticTag}`);
  lines.push('');
  lines.push(
    `- Baseline: **${baseLabel}** (mode: \`${comparison.baseline.mode ?? 'n/a'}\`, samples: ${comparison.baseline.sampleCount}, duration: ${comparison.baseline.durationMs} ms, coalition: ${formatCoalitionState(comparison.baseline.coalitionAvailable)}, WebKit XPC: ${comparison.baseline.webkitPresent ? 'present' : '0'})`,
  );
  lines.push(
    `- Candidate: **${candLabel}** (mode: \`${comparison.candidate.mode ?? 'n/a'}\`, samples: ${comparison.candidate.sampleCount}, duration: ${comparison.candidate.durationMs} ms, coalition: ${formatCoalitionState(comparison.candidate.coalitionAvailable)}, WebKit XPC: ${comparison.candidate.webkitPresent ? 'present' : '0'})`,
  );
  lines.push('');

  lines.push('## Metric Deltas');
  lines.push('');
  lines.push(`| Metric | ${baseLabel} | ${candLabel} | Delta (MiB) | Delta (%) |`);
  lines.push('| --- | ---: | ---: | ---: | ---: |');
  const d = comparison.deltas;
  const metricRows = [
    ['Idle median `ri_phys_footprint`', d.idlePhysFootprintMedian],
    ['Idle p95 `ri_phys_footprint`', d.idlePhysFootprintP95],
    ['Idle median `ri_resident_size` (RSS)', d.idleRssMedian],
    ['Idle p95 `ri_resident_size` (RSS)', d.idleRssP95],
    ['Active simultaneous peak `ri_phys_footprint`', d.activeHighWaterPhysFootprint],
    ['Summed per-PID lifetime max (upper bound)', d.summedLifetimeMaxUpperBound],
  ];
  for (const [label, metric] of metricRows) {
    lines.push(
      `| ${label} | ${fmtMiB(metric.baselineBytes)} | ${fmtMiB(metric.candidateBytes)} | ${fmtDeltaMiB(metric.deltaBytes)} | ${fmtSignedPct(metric.deltaPct)} |`,
    );
  }
  lines.push('');

  const idleRoleEntries = Object.entries(comparison.roleDeltas.idleMedian ?? {});
  if (idleRoleEntries.length > 0) {
    lines.push('## Per-Role Deltas (Idle Median `ri_phys_footprint`)');
    lines.push('');
    lines.push(`| Role | ${baseLabel} | ${candLabel} | Delta (MiB) | Delta (%) |`);
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const [role, metric] of idleRoleEntries) {
      lines.push(
        `| \`${role}\` | ${fmtMiB(metric.baselineBytes)} | ${fmtMiB(metric.candidateBytes)} | ${fmtDeltaMiB(metric.deltaBytes)} | ${fmtSignedPct(metric.deltaPct)} |`,
      );
    }
    lines.push('');
  }

  const activeRoleEntries = Object.entries(comparison.roleDeltas.activeHighWater ?? {});
  if (activeRoleEntries.length > 0) {
    lines.push('## Per-Role Deltas (Active Simultaneous Peak `ri_phys_footprint`)');
    lines.push('');
    lines.push(`| Role | ${baseLabel} | ${candLabel} | Delta (MiB) | Delta (%) |`);
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const [role, metric] of activeRoleEntries) {
      lines.push(
        `| \`${role}\` | ${fmtMiB(metric.baselineBytes)} | ${fmtMiB(metric.candidateBytes)} | ${fmtDeltaMiB(metric.deltaBytes)} | ${fmtSignedPct(metric.deltaPct)} |`,
      );
    }
    lines.push('');
  }

  const b = comparison.budget;
  lines.push(`## Budget Compliance (${b.budgetMiB ?? 'n/a'} MiB Target)`);
  lines.push('');
  lines.push(`| Check | ${baseLabel} | ${candLabel} | Change |`);
  lines.push('| --- | --- | --- | --- |');
  lines.push(
    `| Idle median | ${b.idleMedian.baselineStatus} | ${b.idleMedian.candidateStatus} | ${b.idleMedian.transition} |`,
  );
  lines.push(
    `| Active simultaneous peak | ${b.activeHighWater.baselineStatus} | ${b.activeHighWater.candidateStatus} | ${b.activeHighWater.transition} |`,
  );

  if (comparison.warnings.length > 0) {
    lines.push('');
    lines.push('## Warnings');
    lines.push('');
    for (const w of comparison.warnings) {
      lines.push(`- ${w}`);
    }
  }

  return lines.join('\n');
}

function parseJsonlText(text, sourceLabel) {
  const samples = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      continue;
    }
    try {
      samples.push(JSON.parse(line));
    } catch (err) {
      throw new Error(`Invalid JSON on line ${i + 1} of ${sourceLabel}: ${err.message}`);
    }
  }
  return samples;
}

function compileMacSampler() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(scriptDir, 'footprint-macos.c');
  const sourceBytes = fs.readFileSync(sourcePath);
  const hash = createHash('sha256').update(sourceBytes).digest('hex').slice(0, 12);
  const cacheDir = path.join(os.tmpdir(), 'tess-voice-footprint-cache');
  const binPath = path.join(cacheDir, `footprint-macos-${hash}`);

  if (fs.existsSync(binPath)) {
    return binPath;
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const res = spawnSync('cc', ['-O2', '-Wall', '-Wextra', '-o', binPath, sourcePath], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || '').trim();
    throw new Error(
      `Failed to compile scripts/footprint-macos.c with cc (exit ${res.status}):\n${detail}`,
    );
  }
  return binPath;
}

function parseCliArgs(argv) {
  const opts = {
    fromJsonl: null,
    compare: null,
    baselineLabel: null,
    candidateLabel: null,
    outJsonl: null,
    pid: null,
    mode: 'idle',
    durationMs: 5000,
    intervalMs: 250,
    budgetMiB: 100_000_000 / BYTES_PER_MIB,
    includeCoalition: true,
    json: false,
    verifyCompileOnly: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--from-jsonl' && i + 1 < argv.length) {
      opts.fromJsonl = argv[++i];
    } else if (arg === '--compare') {
      if (i + 2 >= argv.length) {
        throw new Error('--compare requires two JSONL file paths: --compare <baseline.jsonl> <candidate.jsonl>');
      }
      opts.compare = [argv[++i], argv[++i]];
    } else if (arg === '--baseline-label' && i + 1 < argv.length) {
      opts.baselineLabel = argv[++i];
    } else if (arg === '--candidate-label' && i + 1 < argv.length) {
      opts.candidateLabel = argv[++i];
    } else if (arg === '--out-jsonl' && i + 1 < argv.length) {
      opts.outJsonl = argv[++i];
    } else if (arg === '--pid' && i + 1 < argv.length) {
      opts.pid = Number(argv[++i]);
    } else if (arg === '--mode' && i + 1 < argv.length) {
      const m = argv[++i];
      if (m !== 'idle' && m !== 'active') {
        throw new Error(`Invalid --mode "${m}" (expected idle or active)`);
      }
      opts.mode = m;
    } else if (arg === '--duration-ms' && i + 1 < argv.length) {
      opts.durationMs = Number(argv[++i]);
    } else if (arg === '--interval-ms' && i + 1 < argv.length) {
      opts.intervalMs = Number(argv[++i]);
    } else if (arg === '--budget-mib' && i + 1 < argv.length) {
      opts.budgetMiB = Number(argv[++i]);
    } else if (arg === '--include-coalition') {
      opts.includeCoalition = true;
    } else if (arg === '--no-coalition') {
      opts.includeCoalition = false;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--verify-compile-only') {
      opts.verifyCompileOnly = true;
    } else {
      throw new Error(`Unknown or incomplete option: ${arg}`);
    }
  }

  if (opts.compare && opts.fromJsonl) {
    throw new Error('Cannot combine --compare with --from-jsonl.');
  }
  if (!Number.isFinite(opts.budgetMiB) || opts.budgetMiB <= 0) {
    throw new Error('Invalid --budget-mib (must be > 0)');
  }
  if (!Number.isFinite(opts.intervalMs) || opts.intervalMs < 50) {
    throw new Error('Invalid --interval-ms (must be >= 50)');
  }
  if (!Number.isFinite(opts.durationMs) || opts.durationMs < 0) {
    throw new Error('Invalid --duration-ms (must be >= 0)');
  }

  return opts;
}

function printHelp() {
  console.log(
    [
      'Usage:',
      '  Offline replay (Linux & macOS):',
      '    node scripts/footprint.mjs --from-jsonl <path> [--mode idle|active] [--budget-mib N] [--json]',
      '  Side-by-side A/B comparison (Linux & macOS):',
      '    node scripts/footprint.mjs --compare <baseline.jsonl> <candidate.jsonl>',
      '      [--mode idle|active] [--budget-mib N]',
      '      [--baseline-label <label>] [--candidate-label <label>] [--json]',
      '  Live sampling (macOS only):',
      '    node scripts/footprint.mjs --pid <pid> [--mode idle|active] [--duration-ms 5000] [--interval-ms 250]',
      '      [--budget-mib N] [--no-coalition] [--out-jsonl <path>] [--json]',
      '  Compile check (macOS only):',
      '    node scripts/footprint.mjs --verify-compile-only',
    ].join('\n'),
  );
}

async function runLiveMac(opts) {
  const binPath = compileMacSampler();
  const samplerArgs = [
    '--pid',
    String(opts.pid),
    '--interval-ms',
    String(Math.round(opts.intervalMs)),
    '--duration-ms',
    String(Math.round(opts.durationMs)),
    opts.includeCoalition ? '--include-coalition' : '--no-coalition',
  ];

  const outStream = opts.outJsonl ? fs.createWriteStream(opts.outJsonl, { encoding: 'utf8' }) : null;
  const child = spawn(binPath, samplerArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  const samples = [];
  let stderrText = '';

  const onSignal = (sig) => {
    if (!child.killed) {
      child.kill(sig);
    }
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrText += chunk;
  });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  let lineNo = 0;
  for await (const line of rl) {
    lineNo += 1;
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    if (outStream) {
      outStream.write(`${trimmed}\n`);
    }
    try {
      samples.push(JSON.parse(trimmed));
    } catch (err) {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      if (outStream) {
        outStream.end();
      }
      throw new Error(`Invalid JSON from sampler on line ${lineNo}: ${err.message}`);
    }
  }

  const exitCode = await new Promise((resolve) => child.on('close', resolve));
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);

  if (outStream) {
    await new Promise((resolve, reject) => {
      outStream.end((err) => (err ? reject(err) : resolve()));
    });
  }

  if (exitCode !== 0 && samples.length === 0) {
    throw new Error(stderrText.trim() || `Sampler exited with status ${exitCode}`);
  }
  if (stderrText.trim()) {
    process.stderr.write(`${stderrText.trim()}\n`);
  }

  const summary = summarizeSamples(samples, {
    mode: opts.mode,
    budgetMiB: opts.budgetMiB,
    intervalMs: opts.intervalMs,
  });
  process.stdout.write(opts.json ? `${JSON.stringify(summary, null, 2)}\n` : `${formatReport(summary)}\n`);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.compare) {
    const [baselinePath, candidatePath] = opts.compare;
    const baselineSamples = parseJsonlText(fs.readFileSync(baselinePath, 'utf8'), baselinePath);
    const candidateSamples = parseJsonlText(fs.readFileSync(candidatePath, 'utf8'), candidatePath);
    const baselineSummary = summarizeSamples(baselineSamples, {
      mode: opts.mode,
      budgetMiB: opts.budgetMiB,
      intervalMs: opts.intervalMs,
    });
    const candidateSummary = summarizeSamples(candidateSamples, {
      mode: opts.mode,
      budgetMiB: opts.budgetMiB,
      intervalMs: opts.intervalMs,
    });
    let baselineLabel = opts.baselineLabel ?? path.basename(baselinePath);
    let candidateLabel = opts.candidateLabel ?? path.basename(candidatePath);
    if (!opts.baselineLabel && !opts.candidateLabel && baselineLabel === candidateLabel) {
      baselineLabel = `${baselineLabel} (baseline)`;
      candidateLabel = `${candidateLabel} (candidate)`;
    }
    const comparison = compareSummaries(baselineSummary, candidateSummary, {
      baselineLabel,
      candidateLabel,
    });
    process.stdout.write(
      opts.json ? `${JSON.stringify(comparison, null, 2)}\n` : `${formatComparisonReport(comparison)}\n`,
    );
    return;
  }

  if (opts.fromJsonl) {
    const rawText = fs.readFileSync(opts.fromJsonl, 'utf8');
    const samples = parseJsonlText(rawText, opts.fromJsonl);
    const summary = summarizeSamples(samples, {
      mode: opts.mode,
      budgetMiB: opts.budgetMiB,
      intervalMs: opts.intervalMs,
    });
    process.stdout.write(opts.json ? `${JSON.stringify(summary, null, 2)}\n` : `${formatReport(summary)}\n`);
    return;
  }

  if (opts.verifyCompileOnly) {
    if (process.platform !== 'darwin') {
      throw new Error(
        `--verify-compile-only requires macOS (current platform: ${process.platform}). Use --from-jsonl <path> for offline replay on Linux.`,
      );
    }
    const binPath = compileMacSampler();
    process.stdout.write(`Compiled successfully: ${binPath}\n`);
    return;
  }

  if (process.platform !== 'darwin') {
    throw new Error(
      `Live sampling requires macOS (current platform: ${process.platform}). Use --from-jsonl <path> to analyze recorded JSONL samples offline.`,
    );
  }

  if (!Number.isInteger(opts.pid) || opts.pid <= 0) {
    throw new Error('Specify --pid <rootPid> on macOS or --from-jsonl <path> for offline replay.');
  }

  await runLiveMac(opts);
}

const isDirectRun =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    process.stderr.write(`footprint: ${err.message}\n`);
    process.exitCode = 1;
  });
}
