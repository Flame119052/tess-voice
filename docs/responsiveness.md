# Dictation responsiveness

## Launch and shortcuts

The Swift host starts the local service on its serial writer while it builds the window. The packaged entry point bundles the service dependencies. Speech and formatting still load only on demand. The Shortcuts page can confirm a binding without opening the microphone. The main window shows recording controls while you work there. Moving into another app reveals the floating recorder unless you hid it or selected menu-bar-only recording.

Two batches of five alternating fresh-profile launches on Linux used Node 24.19.0, a 20% quota on one logical CPU and the same dependency tree. Median time from spawning the service to its ready reply fell from 1,792 ms to 1,093 ms in the first batch and from 1,665 ms to 1,096 ms in the second. A separate five-second idle sample after an empty history query showed 73.62 MiB and 66.90 MiB of service RSS respectively, no children and no measurable CPU time. These measurements exclude the AppKit process, model loading and recognition. To repeat the launch comparison, run `node scripts/bench-startup.mjs OLD NEW` with two extracted installer payloads or app Resources directories and their dependencies.

The same constrained CPU replay with native Nano Q8 and S1-mini helpers matched the earlier raw text, final text and word metadata on quiet, noisy, technical, paused, repeated and post-cancellation examples. The quiet and noisy sentences each had zero errors in 12 words. The technical example still missed both identifiers and had four errors in nine words before personalization. Cancellation took 1 ms at the service boundary and produced no history entry. These quality checks do not establish an improvement in time from releasing a shortcut to inserting text.

## What the recording controls do

The native recorder starts the microphone and the speech service before clearing the previous document. The first audio packet can drive the meter after 20 ms of captured audio. Subsequent packets target 64 ms. Real devices choose their own callback sizes. Only visible meters draw, at most 25 times per second. The elapsed time changes once per second of captured audio. The interface has no idle meter timer.

Live dictation shows revisable words in the full floating recorder. The newest revision replaces the changed part of the text in the window. Reading earlier lines or selecting text pauses automatic scrolling. Compact and menu-bar-only recording keep the words off the floating display. Closing the window keeps the recorder's visibility choice. The menu bar can show it again.

Stop closes the input gate immediately. One ordered writer handles microphone packets, encoding and the finish request. In microphone-only dictation, the speech service can process the last packet while the device shuts down. Delivery waits for shutdown and a fresh check of the editor and selection. Meeting audio drains its own tail first. Escape drops pending delivery and cancels early formatting.

## Cold starts and queued audio

With **Faster repeat dictation** enabled for live English dictation, the service can verify S1-mini’s file while Nano initializes. Nano’s own file check finishes first. The service waits for Nano to signal readiness before opening S1-mini and rechecks the verified file’s identity and samples at that point. A changed file needs a fresh full digest. Escape and memory pressure cancel the pending check. The sequential setting, imports, meetings and practice clips skip this overlap.

The service lets the current batch of incoming microphone messages finish before starting an optional Nano Q8 preview. Stop dispatches the final audio immediately if the worker is available. If an inference has already begun, the final still waits for it. Escape cancels the recording and any pending preview.

A Linux scheduling check compared the installer with SHA-256 `cd627e08ea3b081d35457a15602e01f10bb654bc617caa936d4a65377641961d` and the updated sources under a 20% quota on one CPU. Both received the same one-second tone with 40 ms of initial silence in 64 ms packets. An instantaneous test decoder recorded the following audio cutoffs in milliseconds.

| Input to the speech service | Earlier passes | Current passes |
| --- | --- | --- |
| All packets and Stop together | 256, 1,000 | 1,000 |
| All packets and Escape together | 256 | None |
| One packet per event loop turn, then Stop | 256, 832, 1,000 | 256, 832, 1,000 |

Both completed cases delivered identical final samples. The test counts avoided calls. It does not measure model execution time or Mac microphone latency. Run the [recognition](../tests/decoder-perf.test.ts) and [cleanup](../tests/dictation.test.ts) checks with `node --import tsx --test --test-concurrency=1 tests/decoder-perf.test.ts tests/dictation.test.ts`.

## Earlier local comparison

On 27 December 2026, the two runs used the previous installer and the new sources on one Linux x86-64 VM, Node 24, CPU inference, one pinned logical CPU and a cgroup quota of **30% of one CPU**. The baseline archive's SHA-256 was `adc7be8e0eb4bd381259fab39c4f15f354197a2f445be3ab356a53176926a796`. Each run used the same helper binaries, Cohere Transcribe 2 Nano Q8_0 and S1-mini Q4_K_M with the 256-token initial context. All input was generated. There were two fresh processes per build, each with a separate temporary library. The second group started at the fourth row.

Release time measures from the end of paced input to a saved result including final recognition and formatting. The first preview is timed from the start of input. All values are milliseconds. A dash means no preview event before the final result. A preview can arrive after release.

| Synthetic take | Previous release | New release | Previous first preview | New first preview |
| --- | ---: | ---: | ---: | ---: |
| Quiet, cold | 43,193 | 34,243 | 15,889 | — |
| Noisy | 26,741 | 18,520 | 2,701 | 2,419 |
| Technical | 14,700 | 14,255 | 2,227 | 2,277 |
| Quiet + 550 ms silence, cold | 44,130 | 35,315 | 15,889 | — |
| Quiet repeat | 26,666 | 19,116 | 3,077 | 2,463 |
| Quiet after cancellation | 25,409 | 24,933 | 5,989 | 6,720 |
| **Total release time** | **180,839** | **146,382** | | |

**19.1% less aggregate time after release** in this run. The two cold recordings skipped obsolete previews during catch-up. The technical first preview and the first one after cancellation took longer. None met the 500 ms target on this host. One cancellation took 6 ms before and 1 ms after at the service boundary. It created no history entry. Six paired cases and one cancellation are too few to establish an expected speedup.

Input hashes, raw words, formatted output and hashes of the recognition details matched across all six pairs. The quiet and noisy sentences had zero word errors out of twelve. The technical phrase had four errors out of nine and missed both exact identifiers on both builds. With an empty vocabulary, both returned “Open Speech Service.ts on test one.” Applying the explicit aliases in the README to that text produced “Open SpeechService.ts on tess-1.” This dictionary check was separate from the benchmark.

The test covers the actual speech and formatting service with native CPU helpers. It excludes microphone startup, macOS drawing, hardware acceleration and editor insertion. The [earlier Apple silicon measurements](accelerators.md) belong to earlier builds.

A separate five-second Linux idle sample launched the speech service with a fresh temporary profile, sent initialization and empty history requests, then waited a second before sampling. The previous and new services stayed at 73.18 MiB and 73.30 MiB RSS, respectively. Neither started a model worker or accumulated a measurable CPU tick during sampling. This measures the Node service alone. Active model memory and the full AppKit process group require separate measurements.

## Separate Linux desktop checks

An isolated X server and temporary editor exercised the Electron build with Moonshine Tiny and synthetic audio. Under the same 30% CPU cap, one click-to-input event took 8,713 ms and one global shortcut release command to an external GTK edit took 3,993 ms. These are single functional checks on another speech path, including automation overhead. They cannot establish native Mac insertion speed. The idle Electron processes used 0.4% of one core in a separate five-second sample and had a summed working set of 555 MiB, which can count shared pages multiple times.

The desktop test also passed overlay hide, pause and resume, Escape, undo, review on selection change, private meeting notes, playback, persistence across restart, repeat transcription and audio deletion. A second desktop run selected the pinned Nano and S1-mini pair, imported generated speech and verified both versions of the text, actual word timings, metadata and the absence of saved audio. All tests ran on generated audio in disposable profiles.

## How frequently words can change

A separate test feeds the same audio to an instantaneous decoder and counts eligible preview passes. This isolates scheduling from device performance. For a 4.115-second sentence in 64 ms packets, the previous passes were at 320 and 3,392 ms. The new quiet passes were at 448, 832, 1,344, 1,856, 2,880 and 3,904 ms. Background noise moved the first pass to 576 ms. The longest interval between opportunities fell from 3,072 to 1,024 ms. The 2.925-second technical phrase had five opportunities instead of one.

Real Nano prefix checks on the quiet and noisy sentence produced “Hello.” at the first new cutoff and the entire correct sentence at 3,904 ms. The technical prefix produced “Open.” at 448 ms. These are **audio positions**. Wall-clock time includes model load and inference. On slower hardware a single inference stays in flight, further updates back off with measured cost, and extra previews stop during a silent tail. Final recognition still processes the complete audio.

## Early formatting

The optional overlap applies to live English Nano dictation with S1-mini already available, live preview and warm models enabled. The service can try one short, punctuated phrase of at most 144 characters during a pause of at least 240 ms, or at release with at least 80 ms of quiet. The latest preview must be close to the last detected speech. Pressure, active acoustic adaptation, meeting audio, imports and practice exclude this optimization. Only an exact match to the final recognition text can reuse the result. A correction cancels the tentative job, and a failed attempt falls back to the normal path. No speculative text goes to an editor, history or a different provider.

The service remembers the latest eligible phrase and pause timing while S1-mini opens. This needs no extra recording buffer. A preview already in flight at Stop can still overlap the final pass. If the final arrives first, a late readiness signal cannot launch a second job.

## Reproducing the checks

Use a compiled baseline tree with the same dependencies as the working tree. Set `BASE` to that directory and `MODELS` to the directory containing the two pinned weights. On Linux, run each comparison inside the same CPU allocation. The helpers use the production libraries installed in the current checkout.

```sh
npx --no-install tsc -p tsconfig.main.json
work=$(mktemp -d)
bash scripts/build-nano.sh "$work/tess-nano"
bash scripts/build-s1.sh "$work/tess-s1"
node scripts/bench-dictation.mjs --generate "$work/input"
for group in core tail
do
  node scripts/bench-dictation.mjs "$BASE" "$work/input" "$MODELS" "$work" - "$group" > "$work/pre-$group.jsonl"
  node scripts/bench-dictation.mjs . "$work/input" "$MODELS" "$work" "$work/pre-$group.jsonl" "$group" > "$work/post-$group.jsonl"
done
node scripts/bench-previews.mjs "$BASE" "$work/input"
node scripts/bench-previews.mjs . "$work/input" "$MODELS" "$work/tess-nano"
swiftc -parse-as-library src/mac/app/LiveFeedback.swift tests/native/LiveFeedbackTest.swift -o "$work/feedback"
"$work/feedback"
```

The second run fails on mismatched input, recognition details or text. The Swift test exercises meter cadence, revision order, hidden views, cancellation and both possible shutdown orders without audio hardware. The separate installer self-test checks the two workspaces at normal and minimum sizes, all settings pages, recorder controls, voice practice, synthetic drawing and the audio mixer. Only an Apple SDK and macOS can validate the AppKit build and its rendering.
