# Measuring Tess Voice on macOS

Use the [sampler](../scripts/footprint.mjs) to measure the whole application across the host, service, speech worker and formatter. The default budget is exactly 100,000,000 bytes (about 95.37 MiB). Use `--budget-mib N` to override it explicitly in binary units.

The [native sampler](../scripts/footprint-macos.c) obtains `ri_phys_footprint` and `ri_lifetime_max_phys_footprint` from macOS. The report also includes RSS. Summing RSS can count shared pages multiple times and omit compressed ones. The sampled footprint is the primary measure here. It cannot attribute all shared GPU or Core ML daemon allocations to a single app. The recorded maximum can miss spikes between samples.

## Identify the application

The sampler deduplicates entries by PID. It includes the root, recursive children, its process group and, when available, the process coalition. Start the installed app with LaunchServices, or put a synthetic process in a new session. Launching from a shared shell process group could include unrelated commands. Use `--no-coalition` to match the staged measurements. Those runs used a dedicated process group for the app. Check the names and roles of every included process. A role is inferred from a process name and several workers may have the same executable.

The sampler logs process names and resource counts. Do not collect command-line arguments, audio, transcript content or screenshots. Use local, private output files. Reading an app's footprint does not require granting that app any new privacy permissions.

## Idle sample

Run from the checkout on a Mac with Node.js and the Apple command line tools. Wait at least 25 seconds after finishing a recording and confirm both model workers exited. The menu-bar **Release idle models** command can be used to measure manual release separately.

```sh
umask 077
reports="$(mktemp -d)"
node scripts/footprint.mjs --verify-compile-only
pid="$(pgrep -x 'Tess Voice')"
node scripts/footprint.mjs --pid "$pid" --mode idle --no-coalition \
  --duration-ms 10000 --interval-ms 250 --out-jsonl "$reports/idle.jsonl"
```

Record the median, 95th percentile and maximum with the main window visible. Repeat after hiding it if the app will normally stay in the menu bar. Settings, training and the drawing overlay are AppKit views. A settled native launch should have no WebKit child.

## Active sample

Start sampling just before replaying [the synthetic clip](verification.md). For the standalone self-test use its own PID. Sample long enough to cover initial loading, a repeat take and the natural release window. Separate the active region, warm interval and final idle region when reporting results.

```sh
node scripts/footprint.mjs --pid "$pid" --mode active --no-coalition \
  --duration-ms 40000 --interval-ms 160 --out-jsonl "$reports/active.jsonl"
```

The **simultaneous peak** is the largest observed sum across the tree at a single timestamp. Summing individual lifetime peaks overstates the total when workers run at different times. Record startup time, first provisional text, delay from release to the final formatted result, temperature or memory pressure when available, and exact transcript and identifier differences. See the [M2 results](accelerators.md).

## Replay and compare

Use the same settings, fixture, units and sample interval for both runs. Change one variable at a time. Compare warmed runs separately from first compilation or machine-wide memory pressure. The replay and test commands also work on Linux.

```sh
node scripts/footprint.mjs --from-jsonl "$reports/idle.jsonl" --mode idle
node scripts/footprint.mjs --from-jsonl "$reports/active.jsonl" --mode active --json
node scripts/footprint.mjs --compare "$reports/active.jsonl" "$reports/candidate.jsonl" \
  --mode active --baseline-label "Current" --candidate-label "Candidate"
node --test --test-concurrency=1 scripts/footprint.test.mjs
```

Report elapsed time and sample count alongside memory. A trace that misses the active models, contains an empty interval or loses access to a worker cannot demonstrate compliance with the budget.
