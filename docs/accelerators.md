# Memory and execution on Apple silicon

## Default path

The Mac host is a Swift AppKit executable. It owns microphone capture, the keyboard shortcut, windows, drawings and insertion. A local Node service owns settings and SQLite. Separate speech and formatting workers start on demand and exit to give back their native allocations. Neither a browser nor a server is required.

The selected English pair uses [Cohere Transcribe 2 Nano Q8_0](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf) through transcribe.cpp and [S1-mini by Superwhisper Q4_K_M](https://huggingface.co/superwhisper/s1-mini-GGUF) through llama.cpp. Their files contain 527,797,280 and 484,219,808 bytes. They remain outside the application bundle. File size, RSS and the memory charged to the app by macOS measure different things.

The goal is **100 MB (95.37 MiB) across all processes**. Use the [process tree sampler](footprint.md) and report active peaks, the warm interval and settled idle separately. The installed application met this goal at idle on an M2. Every measured full-quality active configuration exceeded it.

- Dictation starts the speech worker first. Once recognition is ready, S1 can load while the user speaks or during a final speech pass if the user has already released the shortcut. The delay keeps the initial reads and model loads from starting simultaneously.
- Short, live English dictations can overlap a single on-device formatting pass with a pause. A changed final transcript discards that work. The [Linux replay and scheduling checks](responsiveness.md) cover this version. All the M2 measurements below refer to earlier builds.
- The default warm interval is six seconds after use. An S1 worker started while the user is still speaking can wait for up to 20 seconds for its first request. Turn off **Settings → Performance → Faster repeat dictation** for sequential operation. A memory-pressure signal also releases idle models, avoids speculative loading and releases active workers when their current work finishes.
- Meetings and file imports wait for the final transcript before loading S1. Practice clips bypass formatting. A cancelled operation can never restart a worker from a late acknowledgement.
- The native S1 helper starts with a 256-token context. The reference JavaScript worker starts at 512. If a longer prompt needs more space, the worker disposes the small context and uses a temporary one of up to 2,048 tokens. The model weights, 128-token batch and default cache precision are unchanged. Prompt-prefix reuse remains off because it changed punctuation in a test.
- On the first load the service hashes the full model file in a single reusable 256 KiB buffer. It keeps the result in memory when using the native Nano and S1 helpers. The reference JavaScript workers share private receipts across restarts using a random session ID per role. The service removes those receipts on exit. On subsequent loads verification checks the pinned digest, size, file identity, nanosecond modification and change times, plus three 64 KiB samples. A mismatch invalidates the cached check. Installation always checks the full digest. Set `TESS_VERIFY_FULL=1` to rehash at every load.
- Microphone input is separate from the model workers. Only opted-in audio retention writes recording blocks. Playback queues at most two two-second PCM buffers.

## Apple Neural Engine

The optional [Nano Core ML conversion](https://huggingface.co/FluidInference/cohere-transcribe-2.0-nano-coreml) uses a separate 22-file set totaling 585,271,929 bytes. Download it explicitly in Settings → Models. The app checks pinned file sizes and digests before activating the directory. Selecting Metal retains the original GGUF execution path. Automatic selection can use Core ML once installed.

The Swift helper uses the encoder, shared cross-attention and external-cache decoder from [FluidAudio v0.18.8](https://github.com/FluidInference/FluidAudio/releases/tag/v0.18.8). It requests CPU and Neural Engine execution for recognition and CPU and GPU execution for alignment. The M2 compute plan for the encoder preferred the Neural Engine for 3,061 operations and CPU for seven, with 3,117 unassigned. This reports scheduling preferences. No hardware counters were collected. S1-mini continues to use llama.cpp. A Core ML conversion of another speech model would change the selected model.

The optional path had a higher measured memory peak, a slower cached release and a substantial first compilation on this Mac. The main installation therefore reuses the selected Metal weights and avoids a second copy of Nano. The four-bit speech model also remains an explicit space-saving option. Matching a few generated clips cannot demonstrate quality parity across voices.

## M2 measurements

The MacBook Pro has 8 GB of unified memory. The following figures sum simultaneous macOS physical footprints of the host, service and both model workers, without a coalition. Each active run used the same generated 4.115-second English clip, a fresh test database, one thread per model and no microphone. A release measurement ends when the final formatted result reaches the host. It excludes insertion into another app.

### Installed release

The final signed application occupied 66,316 KiB (64.76 MiB) on APFS, down from about 352 MiB for the original Electron app. Both builds use the same two independent model files. The upgrade reuses them in place. The original model directory occupied 976.68 MiB on the test machine.

After opening the app normally through LaunchServices, the idle footprint was **70.02 MiB** in all 33 samples across 8.104 seconds. The host used 38.66 MiB and the service 31.36 MiB. Both model workers were absent. Over 8.433 seconds the processes used a combined 1.585 milliseconds of CPU time, about **0.019% of one core**. This short interval measures settled idle only.

| Generated take at installed path | First partial | Speech after release | Cleanup | Release to final text |
| --- | ---: | ---: | ---: | ---: |
| First use during installation | 16,889 ms | 12,828 ms | 21,496 ms | 34,404 ms |
| Repeat | 1,774 ms | 94 ms | 205 ms | 304 ms |
| After both workers exited | 409 ms | 97 ms | 240 ms | 345 ms |

This separate self-test took 377 process-tree samples. Its simultaneous peak was **303.63 MiB** with the host at 40.61 MiB, service at 36.99 MiB, Nano at 106.75 MiB and S1 at 119.28 MiB. Median footprint fell from 270.74 MiB while ready to **76.62 MiB** across 40 readings after the workers exited. The third take launched fresh processes. All three raw and cleaned transcripts matched the expected sentence. The first Nano process had already exited while the first cleanup was still running. macOS reported one memory warning after the test exited, followed by two normal readings. These observations cannot establish what caused the initial delay. The installer primes this path with generated speech before opening the app.

### Development comparisons

The first installed native build with the 512-token adaptive context occupied **62.73 MiB** on APFS. A normal LaunchServices launch with the real profile measured **69.60 MiB** at idle. All 25 observations over 6.005 seconds were between 69.46 and 69.60 MiB. The host accounted for 38.24 MiB and the local service 31.36 MiB. Neither inference worker was present. Over a separate 6.293-second interval starting around sampler startup, the pair used 0.19 CPU seconds. These short startup readings cannot establish long-term background power use.

| Staged configuration | Peak physical MiB | After release, two takes | Observations |
| --- | ---: | --- | --- |
| Native Metal, original 2,048-token context | 758.20 | 399 / 468 ms | Cached shaders, no observed pressure |
| Native Core ML, same S1 | 934.93 | 612 / 645 ms | Cached compilation at the same path |
| Metal, compressed bundle, original context | 640.07 | 58,355 / 1,326 ms | System pressure during the first take, worker restarts |
| Installed Metal, compressed bundle, adaptive context | 480.87 | 43,371 / 652 ms | First run at the installed path, then repeat |
| Metal, standalone S1 worker, 512-token starting context | 363.65 | 14,137 / 296 ms | First pass in a new bundle, 364 ms after a subsequent unload and restart |
| Metal, standalone Nano and S1 workers, 512 tokens | 335.70 | 347 / 305 ms | Model comparison just before this run, 306 ms after unloading both workers |
| Metal, sequential standalone workers, 256 tokens | 199.40 | 1,154 / 534 ms | No overlap observed, both workers replaced for the second take |
| Metal, overlapping standalone workers, 256 tokens | 306.57 | 348 / 321 ms | Six-second warm interval, 380 ms after unloading both workers |

The third run returned from four processes to two after about 20 seconds. Its warm median was 613.28 MiB. All 31 samples in the final five seconds read 73.16 MiB. The earlier Electron application's median idle footprint was 202.80 MiB. The compressed signed bundle occupied 62.34 MiB, down from about 352 MiB for the original application. These figures exclude the model files.

The fourth run used a separate process group at the installed path and excluded the live user's app. At the peak, the host accounted for 39.89 MiB, the service 34.85 MiB, S1-mini 319.02 MiB and recognition 87.11 MiB. Warm median footprint was 411.23 MiB and the last 31 samples after unloading read 73.66 MiB. Time to the first partial was 26.36 seconds on the first attempt and 1.525 seconds on the repeat. Both preflight readings showed normal memory pressure. The stall affected both speech and cleanup. The longest gap between samples was 619 ms, so the true peak may have been higher.

The fifth run used the same llama.cpp binaries through a small C++ process. Compared with the binding-based S1 worker, the native process reproduced seven reference answers exactly, including formatting, and refused the same repetitive input at its token limit. A separate model-only test took 17,932 ms to start. That may have warmed system caches for the full-app test. The app’s first partial took 1,293 ms on the first take, 608 ms on the second and 478 ms after standby. At the 363.65 MiB peak, the host accounted for 41.97 MiB, the service 35.54 MiB, speech 132.49 MiB and S1 153.66 MiB. The warm median fell from 345.70 to 77.22 MiB when both workers exited, with 45 samples in the unloaded interval. The signed test app took 65.84 MiB on disk.

The standalone Nano helper returned the same fields as the original binding on all three speech fixtures. Neither implementation returned token probabilities for those clips. A synthetic frame covered populated token metadata separately. At 512 tokens the two native workers produced first partials in 1,014, 434 and 380 ms. The median fell from 324.63 MiB while ready to 78.27 MiB after unloading. The highest of 253 simultaneous samples included the host at 42.47 MiB, service at 36.08 MiB, Nano at 107.39 MiB and S1 at 149.75 MiB.

The 256-token S1 helper matched the seven reference answers and refused the same truncated answer. In the sequential run we measured first partials in 1,463 and 383 ms, then 80.01 MiB at standby. At the highest of 106 samples, the host accounted for 42.69 MiB, the service 37.54 MiB and S1 119.17 MiB. Nano alone reached a kernel high water mark of 110.61 MiB on the first take.

The final staged configuration kept S1 at 256 tokens and allowed the two workers to overlap. First partials took 841, 370 and 372 ms. Both workers had exited about six seconds after the second take, leaving 75.88 MiB across 41 standby observations. The third take started new workers. Its peak was the highest of 161 samples and included 40.74 MiB for the host, 36.16 MiB for the service, 107.44 MiB for speech and 122.24 MiB for formatting. Recognition and cleanup produced the expected sentence on all three takes. No audio blocks were saved.

S1-mini's pinned GGUF metadata specifies 28 blocks, eight key/value heads per block and a width of 128 for both keys and values. At 512 tokens, a full half-precision cache has room for 28 × 8 × 128 × 2 × 2 × 512 bytes, or 56 MiB. The 256-token version has room for 28 MiB. These are capacity figures. They explain why shrinking only the cache cannot bring a working set of several hundred MiB down to 100 MB. We kept both model files and their cache precision unchanged.

Forcing S1 to zero GPU layers raised sampled S1 peak memory from roughly 500 MiB to 846–849 MiB. Lazy mapping saved about 20–26 MiB for S1 in the same experiments. The Mac experienced severe contention during these checks. Those timings cannot isolate the effect of a load flag. On first use at a new path, GPU shader compilation or Core ML compilation can dominate runtime. The installer primes caches at the final path with generated speech.

## Linux experiments

These are single-thread CPU measurements with a 20% quota on one core. They describe the effect of settings in that environment. Times are unsuitable for predicting interactive Mac performance. The five S1 cases cover prose, a spoken correction, identifiers, an email and a list. Memory comes from Linux process accounting.

| Config | Load (ms) | Total Gen (ms) | `afterModel` Anon (MiB) | `afterCtx` Anon (MiB) | `afterInf` RSS / PSS (MiB) | `afterInf` Anon / Dirty (MiB) | `afterInf` File (MiB) | Parity vs Baseline |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Baseline `ctx=2048, b=128, fa=auto, mmap=auto` | 29,696.2 | 82,401.2 | 415.9 | 642.6 | 1,161.6 / 1,136.9 | 648.9 / 649.0 | 512.6 | Baseline |
| `ctx=1024, b=128, fa=auto, mmap=true` | 26,994.6 | 80,995.9 | 414.6 | 529.4 | 1,048.4 / 1,011.1 | 535.6 / 535.6 | 512.8 | **5/5 exact** |
| `ctx=768, b=128, fa=auto, mmap=true` | 27,492.8 | 80,615.4 | 416.3 | 503.0 | 1,022.1 / 984.0 | 509.3 / 509.3 | 512.8 | **5/5 exact** |
| **`ctx=512, b=128, fa=auto, mmap=true` (new default)** | 29,404.6 | 80,983.1 | 428.5 | **470.6** | 989.6 / 963.4 | **476.9 / 476.9** | 512.7 | **5/5 exact** |
| `ctx=512, b=64, fa=auto, mmap=true` | 27,886.0 | 79,710.6 | 416.1 | 474.8 | 992.2 / 965.9 | 479.4 / 479.4 | 512.8 | 4/5 (`D`: `5pm,`→`5pm.`) |
| `ctx=512, b=32, fa=auto, mmap=true` | 26,412.3 | 83,889.0 | 416.0 | 474.7 | 990.5 / 953.6 | 477.7 / 477.8 | 512.8 | 4/5 (`D`: `5pm,`→`5pm.`) |
| `ctx=512, b=128, fa=true, mmap=true` | 27,088.0 | 79,810.3 | 415.2 | 473.9 | 993.0 / 966.6 | 480.2 / 480.2 | 512.8 | **5/5 exact** |
| `ctx=512, b=128, fa=false, mmap=true` | 27,892.0 | 91,795.8 | 416.9 | 475.7 | 996.0 / 969.6 | 483.2 / 483.2 | 512.8 | 4/5 (`D`: `5pm,`→`5pm.`) |
| `ctx=512, b=128, fa=true, kv=Q8_0, mmap=true` (opt-in) | 27,486.1 | 89,362.4 | 415.9 | **448.5** | 967.7 / 941.4 | **454.8 / 454.8** | 512.9 | **5/5 exact** |
| `ctx=512, b=128, fa=auto, mmap=true, prefixCache` (opt-in) | 26,791.3 | **55,176.0** | 415.3 | 474.1 | 993.3 / 956.1 | 480.4 / 480.4 | 512.9 | 4/5 (`D`: `5pm,`→`5pm.`) |

The 512-token setting matched the five baseline outputs and reduced anonymous memory after inference by 172 MiB in this test. A smaller batch or prefix reuse changed the email punctuation. Disabling mapping raised anonymous memory after context creation to 728.6 MiB. The original streaming full-hash check read about 529.5 MB for Nano. Repeated verification of an unchanged file read about 211 KB in the session cache experiment.

For Cohere, turning off mapping raised dirty memory by about 499 MB. The four cases below gave the same text and word timing on the generated sample.

The transcribe.cpp 0.6.0 session API returned an effective context and maximum decoder cache of zero for Nano Q8 at requested contexts of 0, 512, 256, 128, 64 and 32. Lowering that setting did not expose a smaller allocation for this model. Nano retains the library default.

| Config | Load (ms) | Post-decode `Rss` Δ (MB) | Post-decode `Anon` / Dirty Δ (MB) | Post-decode file-backed Δ (MB) | `VmHWM` Δ (MB) | `clip1` / `clip2` wall (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `noMmap: false, kvType: auto` (default) | **1,301.10** | +618.94 | +54.51 / +54.52 | **+564.43** | +625.50 | 12,105 / 8,296 |
| `noMmap: true, kvType: auto` | 4,505.69 | +615.72 | **+553.20 / +553.21** | +62.52 | +622.83 | 10,889 / 7,997 |
| `noMmap: false, kvType: f16` | 1,343.90 | +612.43 | **+48.10 / +48.11** | +564.33 | **+618.84** | 11,613 / 8,473 |
| `noMmap: false, kvType: f32` | 1,283.22 | +618.97 | +54.30 / +54.31 | +564.66 | +625.64 | 11,299 / 8,222 |

## Reproduction

Use the [verification instructions](verification.md) for the application and the [footprint guide](footprint.md) for sampling. `TESS_S1_CONTEXT_SIZE`, `TESS_S1_BATCH_SIZE`, `TESS_S1_FLASH_ATTENTION`, `TESS_S1_MMAP`, `TESS_S1_LAZY_MODE`, `TESS_S1_GPU`, `TESS_S1_PREFIX_CACHE`, `TESS_S1_UNLOAD_AFTER_CLEAN` and `TESS_S1_KV_TYPE` are experimental overrides for controlled comparisons. See [the configuration parser](../src/main/s1-config.ts) for allowed values. Set `TESS_S1_NATIVE=0` to exercise the JavaScript binding in a comparison build. The standalone worker accepts `TESS_S1_CONTEXT_SIZE=256` or `512` and `TESS_S1_GPU=cpu` for controlled tests. The native app sets the idle policy in [the service](../src/main/mac-service.ts). Recognition accepts `TESS_RECOGNITION_BACKEND` and `TESS_RECOGNITION_NO_MMAP`. A changed output disqualifies a candidate from exact parity, even when the change is punctuation.
