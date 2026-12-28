# Verification

Only synthetic speech and a temporary editor were used. The tests never need a Tess account. The application does not load test profiles.

## Reproduce the checks

The [responsiveness report](responsiveness.md) covers the Swift recorder, CPU-limited Nano and S1-mini comparison, early previews and release handling. The earlier measurements below remain useful as historical references.

Run `npm ci`, `npm run check` and `npm test` with Node.js 24. Tests run serially. Run `npm run test:e2e` with a graphical display for the Electron UI checks. They use a temporary profile, Chromium’s simulated input and the actual preload and main process. The default suite makes no model download.

For real recognition, first use Dictation to download Moonshine Tiny. Set `SUPERWHISPER_TEST_MODELS` to the directory containing `moonshine-streaming-tiny-Q8_0.gguf`. Install FFmpeg with the Flite filter for synthetic audio.

| Optional variable | What it exercises |
| --- | --- |
| `SUPERWHISPER_TEST_IMPORT_MODEL=1` | Installs the weights from the model directory via the Settings flow, including the checksum check. The test supplies the file picker result. |
| `SUPERWHISPER_TEST_DOWNLOAD=1` | Downloads the model into a disposable profile when no model directory is set. |
| `SUPERWHISPER_TEST_EXECUTABLE` | Launches a packaged executable with Chromium sandboxing enabled. On Ubuntu with restricted user namespaces use the installed binary at `/opt/tess-voice/tess-voice`. |
| `SUPERWHISPER_TEST_IDLE=1` | Samples Electron process CPU time and working sets for five seconds before loading the model. |
| `SUPERWHISPER_TEST_SCREENSHOTS` | Saves images of the temporary profile in the given directory. |
| `SUPERWHISPER_TEST_PAIR=1` | Runs the Cohere Transcribe 2 Nano and S1-mini by Superwhisper file import test with both weights from `SUPERWHISPER_TEST_MODELS`. It checks the selected models, raw and cleaned history, word timings and transient audio. |

On Linux, use a separate Xvfb server and session bus when exercising the global shortcut. The test drives a temporary GTK editor via xdotool. Do not set `TEST_DICTATION_XVFB` in a real desktop session. The extra packages on Ubuntu are `xvfb`, `xauth`, `dbus-daemon`, `xdotool`, `python3-gi`, `gir1.2-gtk-3.0` and `gir1.2-atspi-2.0`.

```sh
export SUPERWHISPER_TEST_MODELS="/absolute/path/to/models"
dbus-run-session -- xvfb-run -a env TEST_DICTATION_XVFB=1 npm test
npm run build
dbus-run-session -- xvfb-run -a -s '-screen 0 1440x960x24' \
  env TEST_DICTATION_XVFB=1 SUPERWHISPER_TEST_IDLE=1 SUPERWHISPER_TEST_IMPORT_MODEL=1 node scripts/e2e.mjs
```

On a Mac with Xcode tools, run `npm run build` and grant Accessibility access to the test helper if requested. Use `SUPERWHISPER_TEST_MAC_EDITOR=1 node --import tsx --test tests/desktop-macos.test.ts` in an isolated desktop session. This opt-in test focuses an editor fixture. Also check a physical microphone, release and Escape under inference load, rejection of secure controls, and Undo in the apps you use. Linux runs cannot establish macOS behavior.

### Keeping a Mac app identity across releases

The native host owns editor insertion and shortcut access. The installer signs it with a persistent Keychain identity. It looks up the installed leaf certificate by its complete fingerprint and checks the [designated requirements](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements) of both versions before replacing a certificate-signed installation. It never falls back to ad hoc signing. For a build that already uses an Apple signing identity, keep using that identity. To explicitly select a certificate, set `TESS_VOICE_SIGNING_IDENTITY` to its full 40-hex Keychain identifier. A different certificate must still satisfy both requirements.

The default self-signed certificate is for local use on this Mac. It permits code signing only, lasts ten years and has a non-exportable private key. The installer leaves system trust settings alone. The certificate provides a stable identity for the local build. Public distribution requires a separate signing and notarization process.

Run `node --import tsx --test tests/mac-install.test.ts tests/mac-signing.test.ts` for the portable policy checks. Run `bash tests/native/SigningUpdate.sh` on macOS for real signing and verification. It uses two disposable keychains under an isolated home, sets key access only on the test keys, and never opens an app. It tests the initial migration, reuse across changed binaries, and refusal of a missing key, a same-name replacement, an ad hoc downgrade or a damaged signature.

For a one-time migration with unchanged application code, the packager accepts `TESS_SIGNING_BASE_ZIP` and `TESS_SIGNING_BASE_CDHASH` from a previously verified build. Before using these options, check that the only staging changes concern signing. The packager compares the two extracted payloads excluding the signing and staging scripts and binds the prior code hash to both archive receipts. The installer reuses a copy only when the signature, receipts and code hash match. All other upgrades build normally.

To establish privacy retention on a real Mac, check the installed app’s grants for the same editor before and after a changed release with the same signer. Verify insertion into a disposable field without reapproving it. Signature tests alone cannot establish what macOS granted to a particular app.

### Paste, drawing and the compact recorder

The examples below use the main Applications folder. Substitute `$HOME/Applications` for a personal installation. To check the installed app's own grants, launch its silent diagnostic through LaunchServices. This example only asks for permission status for TextEdit. The check never launches TextEdit, opens an editor, requests access, reads text, or starts a keyboard tap.

```sh
umask 077
probe="$(mktemp -d "${TMPDIR:-/tmp}/tess-access.XXXXXXXX")"
touch "$probe/status"
open -n -g --stdout "$probe/status" "/Applications/Tess Voice.app" --args --check-access --editor-id com.apple.TextEdit
# Once the short-lived diagnostic exits
cat "$probe/status"
```

On macOS 27.3 and later, `allEditors` and `editor` are separate checks. A false result for the former says nothing about a specific editor. `inputMonitoring` is separate from permission to insert. A working shortcut also requires the system to register the combination or enable the modifier listener. Run `node --import tsx --test tests/mac-install.test.ts` to verify installation path selection without touching Applications.

The native self-test checks the original field, window, text and range with an offscreen text view. A private pasteboard checks normal restoration, a late selection change and a copy that occurs during paste. The test renders two separate strokes and a short line without sampling the desktop. It checks the compact recorder at 0:03 and 1:00:00. Use a fresh, empty test profile for each run.

```sh
profile="$(mktemp -d "${TMPDIR:-/tmp}/tess-test-ui.XXXXXXXX")"
"/Applications/Tess Voice.app/Contents/MacOS/Tess Voice" --self-test "$profile" --check-keys --render-fixtures
```

The offline web editor test uses synthetic Accessibility attributes and a private pasteboard. It tests a nested empty text field, a menu that updates one frame after the clipboard, a UTF-16 selection, delayed selection changes, read-only and secure fields, multiple selections and a disabled command. A simulated timeout checks that the editor receives just one command even when the change cannot be confirmed. On macOS, `npm test` runs both offline editor tests without an Accessibility grant. To run just these fixtures with the command line tools, use the commands below.

```sh
work="$(mktemp -d)"
for test in BrowserEditorTest AppKitEditorTest; do
  xcrun clang -Os -fobjc-arc -fblocks -framework AppKit -framework ApplicationServices -framework Carbon -o "$work/$test" "tests/native/$test.m" || exit 1
  "$work/$test" || exit 1
done
```

The AppKit fixture reads the native Accessibility attributes of a real, offscreen text view. It checks empty and filled fields, selection changes, explicit disablement, missing enablement, a communication timeout and a selectable read-only field. Both fixtures simulate the secure input flag and test rejection while it is active. The app always checks the system flag.

For a live cross-process check on a test Mac where the signed app already has access to all editors, use `--check-insertion` with LaunchServices. This opt-in test briefly focuses its own disposable window. It addresses only the child it just launched and uses a separate pasteboard. It checks a single menu paste into an empty text view, selection replacement and refusal after a caret move. No keyboard events, user clipboard, microphones or personal documents are involved. It skips if the necessary access is missing. Keep per-app permissions as they are for normal use.

```sh
umask 077
check="$(mktemp -d)"
touch "$check/result"
open -n -g -W --stdout "$check/result" "/Applications/Tess Voice.app" --args --check-insertion
cat "$check/result"
```

Read the diagnostic output even when `open` exits successfully. Status 77 means the test skipped because the app lacks a global editor grant. Status 78 means Secure Event Input was active. Status 66 means the disposable editor did not take focus. Statuses 67, 68 and 69 identify the empty-field paste or clipboard restore, selection replacement and caret-move checks respectively. A successful result establishes insertion in the disposable AppKit editor. Test each real web editor separately with a throwaway draft.

For a synthetic drawing round trip, compile `tests/native/ShiftSketchTest.swift` alongside `src/mac/app/Engine.swift` and `src/mac/app/Draw.swift` with `swiftc -parse-as-library -swift-version 5 -framework AppKit -framework ScreenCaptureKit`. This needs a display for panel coordinates. It exercises Shift-only sketch creation, cancellation before and during encoding, multiple strokes and duplicate pen-up. The test never requests a screenshot or posts keyboard or pointer events.

For the service test, point `TESS_PASTE_MODELS` at a directory containing the verified Cohere Nano Q8 model and `TESS_PASTE_FIXTURE` at the installer’s generated `speech.f32le`. Run `node --import tsx --test tests/service.test.ts`. This checks that the original dictation can return its one-use insertion token with a drawing, that cancellation cannot reuse it and that meetings and disabled modes return no token. Set `TESS_PASTE_S1=1` when the directory also contains S1-mini. The extra case verifies that the final, cleaned transcript carries the original insertion token. It uses a synthetic destination name and never opens a real editor.

For a manual check, start in a disposable text field, hold the configured shortcut, then hold either Shift while dragging two strokes. Release Shift, keep speaking and release the shortcut. The original field should get the final text once, with the drawing available in Tess Voice. Repeat after changing the selection, switching windows or pressing Escape. The original field should remain unchanged in all three cases.

### Apple silicon

Installer SHA-256 `38d8c3094d26a772aa039c0f4ff815580dd897327cb46898460f10a1593bbe90` passed both native editor fixtures and the isolated signed self-test on macOS 27.4. The latter measured 485 ms to initialize AppKit and its service. In a direct comparison, the previous reader rejected an empty and a filled editable AppKit field that both omitted `AXEnabled`. The updated reader accepted both. It rejected a disabled control, a failed attribute query and a read-only control whose selection could be moved.

Installer SHA-256 `62e6040e1699b74d422c77c646f4ab1414725bd48ab4934d481b6f40329fa413` passed the signed AppKit self-test with shortcut checks and the offline browser editor test on macOS 27.4. Both compiled without warnings. The simulated menu tests covered a delayed enable, a disabled command and an uncertain result without a duplicate paste.

On Linux, the same installer’s packaged service processed synthetic speech with Cohere Nano and S1-mini. It returned the original one-use insertion token with the cleaned transcript for the synthetic destination names Spotify, Aside and T3 Code, including a new take after cancellation. No real editor was opened. These checks do not establish that a specific browser has published its cursor or accepted a paste.

The Mac installer with SHA-256 `13dad1867f10b35680273f4b8119911a4e9c3d8c3e9f2bfa43ddadcf83c24fae` was checked on Apple silicon with macOS 27.4. The signed host started AppKit and its service in 461 ms in one isolated test. Synthetic checks covered the modifier-only event path, Shift sketches, review-only modes, guarded replacement in an offscreen text view, a private pasteboard, and a 164 × 40 compact recorder. An installed diagnostic resolved the per-editor permission API with an older build SDK. No live microphone, user documents, physical keyboard input or cross-app text changes were used in those checks.

The native build from installer SHA-256 `e6444f99c8a450f43d30476bde1f9772851c0ab6bd02e90ae0c0624a49831641` passed the shortcut and layout checks below on the MacBook. The self-test measured 479 ms from app controller initialization to AppKit and service readiness on a fresh profile. After normal installation and launch, a single idle sample showed 35.2 MiB for the host and 24.9 MiB for its service, 60.1 MiB combined. No speech or cleanup worker was loaded at the time. This measurement excludes active inference. The test did not use a physical shortcut, a live microphone or an external editor.

For a quick check without models, use a fresh directory and the locally built app.

```sh
umask 077
work="$(mktemp -d)"
mkdir "$work/tess-test-ui"
"/Applications/Tess Voice.app/Contents/MacOS/Tess Voice" \
  --self-test "$work/tess-test-ui" --check-keys --render-fixtures
```

`--check-keys` briefly registers Control + Option + Shift + Command + F19 and delivers press, repeat and release commands directly to the test process. The shortcut recorder also receives synthetic virtual key codes. No keyboard events go to the desktop. `--render-fixtures` draws the app’s hidden test views into PNGs in the test profile’s `fixtures` folder. System materials can look different in these offscreen images. Neither check establishes delivery from a physical keyboard to a background app, microphone access or editor insertion.

The current native app is built from Swift, Objective-C and the local recognition and formatting packages. For the [measured M2 results](accelerators.md), the test harness used generated audio and a new private database. The test creates neither a microphone input nor a screen capture. It exercises two workspaces, Settings, practice controls, synthetic drawing composition, an RTFD round trip and two model passes. A finished synthetic result reaches the app but never enters another editor.

From a checkout with FFmpeg Flite installed, run the signed app against its installed weights. Each invocation needs a fresh test directory. Upgrades can point `models` to the earlier profile without copying it.

```sh
umask 077
app="/Applications/Tess Voice.app/Contents/MacOS/Tess Voice"
models="$HOME/Library/Application Support/tess-voice/models"
if [ ! -d "$models" ]; then models="$HOME/Library/Application Support/Superwhisper Local/models"; fi
work="$(mktemp -d)"
mkdir "$work/tess-test-paced"
ffmpeg -v error -threads 1 -filter_threads 1 -f lavfi \
  -i "flite=text='Hello there. I would like to schedule a meeting for tomorrow afternoon.':voice=slt" \
  -ar 16000 -ac 1 -f f32le "$work/speech.f32le"
"$app" --self-test "$work/tess-test-paced" --sample "$work/speech.f32le" \
  --models-at "$models" --paced --verify-standby
```

Add `--after-standby` to measure a third take with newly launched workers. Use `--sequential` to disable the warm interval, or `--ane` to use an already installed Core ML model. Run comparisons separately. Use the [footprint guide](footprint.md) to avoid counting unrelated processes.

The previous Electron installation occupied about 352 MiB and had a 202.80 MiB median idle footprint. Its cold normal-priority whole-file pass took 4,925 ms and the warm pass took 298 ms. A paced release overlaps work with recording and cannot be compared directly to a whole-file decode.

### Voice adaptation

Run `node scripts/bench-personal.mjs /path/to/models` after building. The program generates ten reviewed practice clips and fourteen distinct checks with FFmpeg Flite. It runs the pinned Nano Q8 model on each clip, uses the returned word times, trains a local profile, reloads it and checks four new uses of a technical name and ten other phrases. The reference words are used for scoring and training only. No cleanup model or editor participates in this test.

An early run trained on ten examples without unchanged counterexamples and changed “please test one of the files” and “please run test one” in error. Checking just the previous word still changed “open test one of the files”. The classifier now checks both immediate neighbors, including sentence boundaries, when the acoustic evidence is ambiguous.

With eight examples practicing the target and two unchanged controls, the 1,585-byte profile reduced leave-one-out word errors from 14 to 4 out of 30 and identifier errors from 8 to 3. On the fourteen further checks it reduced word errors from 10 to 2 and identifier errors from 5 to 1. All ten control outputs stayed unchanged. The remaining error was “Update test two”, heard as “Update S2”. The regression cases informed the fix, so these checks are a development benchmark. They do not measure performance on a new human voice.

To exercise the packaged service, generate the clips and use the installed models from above. The script runs with a temporary library and removes it on exit. It checks private practice, profile approval, paired lesson removal, two new uses of the learned spelling, two controls with S1 cleanup and a reset.

```sh
node scripts/check-practice.mjs --generate "$work/practice"
node scripts/check-practice.mjs "/Applications/Tess Voice.app" "$work/practice" "$models"
```

In the updated Linux service replay, ten generated clips yielded seven improvements, two already-correct clips and one unresolved clip. With each clip left out of its own training, word errors fell from 14 to 2 across 30 words and exact identifier errors from 8 to 1 across eight identifiers. Both new phrases retained `tess-1` for review when S1-mini tried to change it. Neither control sentence acquired that name. Formatting still changed “test one” to “Test 1” in one control. The suite measures a small synthetic example and cannot establish accuracy for an individual speaker.

In the signed M2 candidate the fit took 26 ms. Both new phrases retained the learned identifier after S1 attempted to rewrite it. This triggered review, so neither qualified for automatic insertion. Neither control acquired the name. S1 did change “Open test one of the files.” to “Open Test 1 of the files.” The control count above measures acoustic correction alone.

Run `node scripts/bench-personal.mjs "$models" --challenge` to fit once on the same ten clips, reload the profile, then apply it to ten new sentences under three conditions. The second pass adds seeded white noise at 12 dB to the first synthetic voice. The third uses Flite's RMS voice. Each set includes four intended uses of the technical name and six controls. The check fails for a changed control or for any individual sentence with more word or identifier errors, even if the total improves.

| Same ten new sentences | Word errors out of 60, before → after | Identifier errors out of 4 | Controls changed | Regressions |
| --- | ---: | ---: | ---: | ---: |
| Quiet, original voice | 9 → 1 | 4 → 0 | 0 of 6 | 0 |
| 12 dB signal-to-noise ratio, original voice | 13 → 13 | 4 → 4 | 0 of 6 | 0 |
| Quiet, second voice | 9 → 9 | 4 → 4 | 0 of 6 | 0 |

Under noise, the recognizer sometimes heard “just one” or “best one”. The adapter had no examples for those phrases. With a second voice, even “test one” could lack the acoustic match needed to make a change. The profile helped with one repeated name in matched conditions. These results do not establish an improvement on other speakers, microphones or background noise.

The scorer in this practice benchmark treats a whitespace-delimited identifier as one word and scores its exact spelling separately. The recognition benchmark below tokenizes alphanumeric parts differently. The optional [offline output adapter](fine-tuning.md) has its own separate validation set.

## Native worker comparisons

The native helpers use the same pinned shared libraries and model files as the original bindings. The S1 helper builds against headers from the matching node-llama-cpp Git bundle. The speech helper uses the SHA-256-checked [transcribe.cpp v0.6.0 header](https://github.com/handy-computer/transcribe.cpp/blob/v0.6.0/include/transcribe.h). Build the app first. From the corresponding production dependency tree, run each check separately with the three generated fixtures described below.

```sh
helpers="/Applications/Tess Voice.app/Contents/Helpers"
node scripts/check-s1.mjs "$models" "$helpers/tess-s1" metal-256
node scripts/check-nano.mjs "$models" "$helpers/tess-nano" quiet.f32le noisy.f32le technical.f32le
```

The S1 test includes a deliberately repetitive negative control. A worker that returns truncated text fails. The Nano comparison checks all fields from the recognition API, including text, language, timings and confidence. The second sample exercises language detection. To exercise the bindings separately, set `TESS_NANO_NATIVE=0` or `TESS_S1_NATIVE=0` for just that process.

The native meeting mixer can be checked without any capture device.

```sh
cc -std=c11 -O2 -Wall -Wextra -Werror -pedantic src/mac/app/MeetingMix.c tests/meeting-mix.c -lm -o "$work/mixer"
"$work/mixer"
```

Link CoreAudio on macOS with `-framework CoreAudio`. The test exercised 16, 44.1, 48 and 96 kHz synthetic sources, wrapping the buffer, alias rejection, clipping, reset and overflow. An additional Linux run used AddressSanitizer and UndefinedBehaviorSanitizer. The signed Mac test checked the audio choice resets, the disclosure mentions all apps, and a generated stream mixes correctly. None of these tests requests permission or captures live Mac audio.

## Recognition measurements

The replay tool generates three 16 kHz mono clips with Flite's SLT voice. The quiet sentence is “Hello there, I would like to schedule a meeting for tomorrow afternoon.” The noisy clip adds seeded white noise at 12 dB signal-to-noise ratio. The technical clip says “Open speech service dot T S on Tess one.” The word score uses alphanumeric tokens and ignores case. The separate identifier score looks for the exact strings `SpeechService.ts` and `tess-1` in the raw text.

On the M2, Nano returned “Open Speech Service.ts on test one.” The explicit vocabulary entries `SpeechService.ts | speech service.ts | speech service dot ts` and `tess-1 | test one | test 1` recover both identifiers in a separate formatting test. They are absent from the raw recognition score. A fixed alias can also replace a literal “test one”, so the app ships without these entries. Use voice practice when the ordinary meaning needs to stay available.

```sh
node scripts/bench-recognition.mjs "$SUPERWHISPER_TEST_MODELS" moonshine-tiny
# Optional, with Parakeet installed and an adjacent Tess checkout
TESS_REFERENCE="$(realpath ..)" node scripts/bench-recognition.mjs "$SUPERWHISPER_TEST_MODELS" moonshine-tiny parakeet
```

The following is one development run on a shared Linux VM with three logical Intel Xeon Gold 6138 CPUs and Node.js 24.19.0. The comparison used the parent Tess checkout at `12833347d20e`. Load varied substantially during replay. These are individual observations, unsuitable for ranking models or predicting laptop performance. The first clip includes cold startup. The other clips reuse a loaded model.

| Recognizer | Clip | Word errors | Missed identifiers | First preview (ms) | End of audio to raw final (ms) |
| --- | --- | --- | --- | --- | --- |
| Moonshine Tiny | Quiet | 0/12 | — | 892 | 823 |
| Moonshine Tiny | Noisy | 0/12 | — | 1,072 | 730 |
| Moonshine Tiny | Technical | 3/9 | 2/2 | 938 | 3,787 |
| Parakeet Unified | Quiet | 0/12 | — | 20,845 | 22,038 |
| Parakeet Unified | Noisy | 0/12 | — | 5,063 | 6,027 |
| Parakeet Unified | Technical | 6/9 | 2/2 | 3,715 | 3,376 |
| Tess Parakeet | Quiet | 0/12 | — | 2,936 | 1,777 |
| Tess Parakeet | Noisy | 0/12 | — | 3,273 | 2,414 |
| Tess Parakeet | Technical | 6/9 | 2/2 | 3,072 | 1,477 |

No clip reached the 500 ms preview target in that run. Moonshine returned “Open speech service dot ts on test one”. With the two explicit aliases from the README, the Electron file import test produced both exact identifiers and retained the raw transcript. That correction depends on what the recognizer actually hears.

Cancellation to pending-result rejection took 0.96 ms for Moonshine, 0.34 ms for Parakeet and 3.82 ms for the Tess comparator. This measures the caller's wait for cancellation. Device teardown and worker exit have separate lifetimes. The microphone controller stops tracks before waiting for a final worklet packet, worker, optional formatter or editor.

## Linux desktop checks

The 0.2.0 run passed 142 tests with the local models, the native S1 helper and a temporary X11 editor. The only skip was the separate macOS Accessibility fixture. All 18 offline training tests and all 12 memory sampler tests passed. The compiler and production build checks also passed.

The packaged x64 UI now checks that both workspace names fit at a window width of 756 points. The end-to-end run used the same synthetic input and separate GTK editor described below. It verified a single reversible insertion, review after moving the selection, pause, Escape, playback, note persistence across restart, repeat transcription, audio deletion and push-to-talk into the editor. The test excluded native Mac microphone, screen capture, system audio and Accessibility access.

Filtering out other architectures' libraries reduced the unpacked Linux build from 426 to 392 MiB. The packaged service, preload and renderer matched the build outputs. Linux uses Electron. The [Mac memory measurements](accelerators.md) apply only to the native app.

In an earlier Linux run, the formatting regression test applied all 400 spoken corrections in 215 ms of CPU time (781 ms elapsed).

The pair check used a 4.115-second generated English clip. Cohere Transcribe 2 Nano returned the complete sentence and word timings. S1-mini by Superwhisper preserved the sentence. In a separate correction check it reduced “um please send the the report on friday wait actually on thursday” to “Please send the report on Thursday.” The tests used local model files and no microphone input. Linux checks ran under a CPU quota and do not estimate interactive performance on Apple silicon.

The packaged Linux x64 build ran in an isolated Xvfb desktop with Chromium sandboxing, a temporary profile, synthetic microphone input and the real local CPU backend. This Ubuntu host restricts unprivileged user namespaces. For the test only, a temporary copy of the binary used the system's installed Chromium sandbox helper. The host's system files were left untouched.

The Debian package was inspected with `dpkg-deb` and extracted into a temporary directory. The launcher, application and sandbox helper matched the packaged payload. The archive marks the helper as root-owned with mode 4755. The extracted app passed the first-run UI checks with the same test helper. The test did not install the package system-wide.

The portable build uses Electron Builder's static AppImage runtime, toolset 1.0.3. The image mounted directly and started Electron 45.8.2 in Node mode on this FUSE 3 host. The UI test uses the extracted launcher and the installed sandbox helper described above. For a graphical session on Ubuntu with restricted user namespaces, use the Debian installer. To verify all releases together, run `sha256sum -c SHA256SUMS` in the directory containing the installers and the checksum file.

The run passed offline model installation, both recorder sizes, hide, pause, resume, Escape, vocabulary import, history editing, recognition details, reprocessing, live previews, a selected draft range, a single Undo and moved-selection review. Escape left the microphone tracks in the ended state. The meeting test kept live notes out of the transcript, played saved audio, recovered notes after restart, created a separate transcript from the recording and deleted the audio without losing text. Unit checks also inject a lost input, late replies, revoked permissions and an unavailable formatter.

### Measurements with limited CPU

The entire desktop test, including the app, recognizer, driver, GTK fixture and X server, shared a quota of 30% of one logical CPU. Recognition used a single thread. These numbers include scheduling delays and are separate from the model replay measurements above.

| Observation | Result |
| --- | --- |
| Stop click to the draft's input event | 13,002 ms |
| Start of the synthetic key release command to GTK's text change signal | 6,176 ms, exactly one edit |
| Electron CPU time during 5.007 seconds idle before loading a model | 0 seconds at the available counter resolution |
| Sum of Electron process working sets during that sample | 598 MiB |

The GTK measurement includes launching the key release command. It cannot measure physical key or microphone latency. The idle sample excludes the X11 helper and counts shared memory once per Electron process. An earlier run measured 6,799 ms for the draft, 3,700 ms for GTK and 596 MiB in summed working sets. The new run was slower. These single observations cannot separate changes in code from host load or CPU scheduling. Longer idle testing and physical-device latency measurements remain open.

### Editor and storage checks

The Linux helper test covers a held chord, repeat suppression, toggle, Escape, an occupied shortcut, Unicode insertion, multiline text, password fields, selection changes, moved focus and changed editor contents. A verified collapsed caret is required on Linux because the AT-SPI insertion API does not provide an atomic range replacement.

The app defaults to transient audio. The tests that enable playback do so explicitly in their temporary profile. Session-only history is checked against the SQLite file and a second database connection.

Run the following checks after building. Each imports one hour of generated samples through the real Nano Q8 worker, with single-thread CPU recognition, formatting off and a temporary SQLite library.

```sh
node scripts/check-meeting.mjs "$models"
node scripts/check-meeting.mjs "$models" --retain
```

In the Linux replay, a 12-word phrase played at the start and again at the end, separated by silence. Both runs recovered all 24 words, with the last word starting at 3,599,235 ms. The reopened library occupied 40,960 bytes with audio off and 119,201,792 bytes with retention enabled. The retained run read the first, middle and last two-second blocks. After deleting audio, the database returned to 40,960 bytes and both the transcript and notes were unchanged. This tests the import limit, timing offsets, storage and deletion. It leaves continuous speech, real-time capture and all-day CPU usage unmeasured.
