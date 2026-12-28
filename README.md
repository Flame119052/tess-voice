<img src="assets/icon.svg" width="64" height="64" alt="">

# Tess Voice

[Download the Mac installer](https://github.com/Flame119052/tess-voice/releases/latest/download/tess-voice-Mac.zip) · [Release notes and checksum](https://github.com/Flame119052/tess-voice/releases/latest)

A standalone, on-device speech app with **Dictation** and **Meeting recorder**. The Apple silicon app uses native AppKit controls, a menu-bar recorder, microphone capture, verified text insertion and Draw. The cross-platform desktop build uses Electron. Both share the recognition engine, formatting, model catalog and local library. Neither requires a Tess server, chat or agent account.

The workflow draws on the [Superwhisper desktop examples](https://superwhisper.com/docs/get-started/history) and [Draw gestures](https://superwhisper.com/changelog). This independent app has no hosted subscription, calendar import or mobile sync.

![Tess Voice in dark mode with synthetic dictations](docs/dictation-dark.png)

## On an Apple silicon Mac

The native build requires macOS 14 or later on Apple silicon and Apple Command Line Tools. If needed, install the tools with `xcode-select --install`.

1. Download the Mac installer above and extract `tess-voice-Mac.zip`.
2. Quit any running copy of Tess Voice and open **Install Tess Voice.command**. The first run downloads build dependencies and about 1 GB of speech and formatting models.
3. Click the striped **T** in the menu bar and choose **Open Tess Voice**. Use **Settings → Shortcuts** to choose your dictation key and editors.

The installer builds the app locally in a private directory. It checks the signature and both models with generated speech. New installations use `/Applications` when writable, or `~/Applications` otherwise. Updates keep the existing location. Running the same installer again reopens a verified matching build, preserving its local signature. The installer contains no user profile or model weights.

To build the installer yourself, use Node.js 24, FFmpeg with Flite, tar and zip. Run `npm ci` and then `npm run dist:mac-trial`. The archive appears in `release/`.

**Keeping permissions across updates.** On the first installation or the first update from a temporary signature, the installer creates **Tess Voice Local Signing** in your login Keychain. The private key stays on this Mac. If Keychain asks whether `codesign` can use this key during installation, you can approve it in the macOS prompt. After switching, macOS may ask once more for microphone, editor or shortcut access. Keep the Keychain item and use the new installer for future updates.

The installer checks [Apple’s code identity requirements](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements) in both directions. If the key is unavailable or the new build fails the check, it leaves your app in place. Unlock your original Keychain before retrying. Changing Macs, losing the key, resetting privacy settings or adding a new editor can still require approval.

The Swift interface uses [Liquid Glass](https://developer.apple.com/documentation/appkit/nsglasseffectview) for the controls and floating recorder when built with the macOS 26 SDK and run on macOS 26 or newer. Earlier systems use standard AppKit materials. In the Speech menu, **⌘1** and **⌘2** switch workspaces, **⌘R** starts or stops a recording, **⌘N** starts fresh, **⌘F** searches history and **⌘O** imports a file. History is grouped by day.

Tess Voice starts in the menu bar. Click the striped **T** and choose **Open Tess Voice** to see your library. Closing the window keeps the shortcut active. **Show in Dock** applies while the window is open.

To start automatically, use **Settings → General → Open at login**. If an older login item reports a missing document, check that it points to the installed app itself. Avoid adding a second entry through a symbolic link. Keep backup bundles outside Applications.

### Keyboard and updates

Press **⌘,** for Settings, **⌘F** to search and **⌘S** to save. **Escape** cancels a shortcut recording, then clears a search, then closes Settings. **⌘W** closes the current window or sheet. **⌘Q** quits Tess Voice. While recording a new shortcut, Quit and Close remain available.

In builds with **Settings → General → Updates**, choose **Beta** to follow tested development builds or **Stable** to follow GitHub Releases. Version 0.2.0 needs one manual installer upgrade to get this feature. Switching channels waits for a newer build and never downgrades your current app.

Each Mac checks the same signed GitHub feed on launch and about every six hours. Choose **Check now** to refresh. When a new build is available, choose **Update** on the home screen, in the menu bar or in the notification. Quick updates can prepare automatically at startup while the app stays idle. Turn off **Quick updates at startup** to approve each one. Larger updates always ask. If you start recording or editing, finish first and use **Restart to update** when ready. A sleeping or offline Mac catches up separately.

Only the updater contacts GitHub for these checks. It sends no speech, transcripts or editor contents. See [publishing and verification](docs/mac-updates.md) for the release process.

### Dictation

1. Click in a text field in another app. Hold your shortcut, speak and release to paste. The default is **Option + Space**. Click the microphone in Tess Voice to record for review here. To change the shortcut, click the displayed keys and press the new combination. For a single modifier, press it and let go. Test it in **Settings → Shortcuts** with the microphone off.
2. **Escape** cancels the recording and pending sketches. Hiding the floating recorder keeps the microphone on. Use the menu bar to show it again, stop or cancel. Pause stops the microphone until Resume. Tess Voice never simulates Return or submits a draft.
3. **Hold Shift and drag while recording** to draw. Either Shift works, including while you hold a dictation shortcut. Lift the pointer between strokes. Release Shift to attach the sketch and keep speaking. This works in dictation and meetings. A sketch contains just your lines. To include a screen crop, use the camera button in the full recorder or right-click the compact recorder and choose **Annotate screen…**. That option needs Screen Recording access.
4. Only the text is inserted automatically. The drawings stay with the transcript in Tess Voice. Click a thumbnail to copy, drag the image into another app, or use **Copy** for rich text with plain text as a fallback. Export as RTFD for a durable copy. Pictures appear beside the matching spoken words when timing and text allow.
5. In **Settings → Dictation modes**, choose a language, a style and whether to insert in other apps. Turn off formatting for verbatim input. **Original** shows the unchanged transcript. To teach a spelling in **Vocabulary**, enter `SpeechService.ts` in **Write this** and `speech service dot ts, speech service.ts` in **Also heard as**. Choose **Save** or **Revert**. Choosing another page or **Done** saves valid edits. Switches save immediately.

At the end of a word or sentence, the next dictation adds a space before a new phrase. This works after typed text too. Existing spaces, line breaks and selected text are left to the editor. Dictating punctuation such as a comma or period adds no space before it.

Finishing dictation leaves the main window where you left it. When automatic insertion is on and the editor cannot confirm a paste, Tess Voice copies the final transcript to this Mac’s clipboard. Check the field first, then press **⌘V** if needed. If you copied something else during dictation, Tess Voice keeps your newer copy and offers **Copy** in the floating recorder. A confirmed paste, a cancelled take, a meeting and a review-only mode do not trigger recovery. Recorder notices disappear after six seconds or when another recording starts.

**Shortcuts and pasting have separate permissions.** Option + Space can start a recording without access to other apps. If a single key such as Left Option is unavailable, choose **Use ⌥ Space**. To keep Left Option, the app can also use Input Monitoring for modifier changes. You can test the result in **Settings → Shortcuts** with the microphone off.

To allow pasting, open **Settings → Shortcuts → Editor access → Choose apps…** on macOS 27.3 or later. In [System & App Protection Override](https://support.apple.com/en-us/149699), click the info button next to **Tess Voice** to review your editors. If Tess Voice is missing, click **+** and select the installed copy. Choose just the apps where you dictate. With **Ask First**, a permission dialog can move focus. In that case the first transcript stays in Tess Voice and you can dictate again in your editor. Earlier systems use **Accessibility**.

If dictation worked before an update, [check the installed copy’s permissions](docs/verification.md#paste-drawing-and-the-compact-recorder). A grant can still appear in Settings after a [local signing identity changes](https://developer.apple.com/forums/thread/751658). If macOS denies that copy, remove only the old Tess Voice entry and add the current app from Applications. Check Input Monitoring separately if a single-key shortcut has stopped working. Open Tess Voice again and try dictating in a normal text field. Secure input temporarily blocks insertion.

Keep **Insert at the cursor** on in **Settings → Shortcuts** and in the active dictation mode. If the editor, text or selection changes, or the cursor cannot be verified, the transcript stays in Tess Voice for review. In Chromium, Electron and compatible web editors, Tess Voice uses the editor’s Paste command so the draft updates along with the visible text. When the menu is missing, it can send ⌘V directly to the verified app if macOS permits. A paste briefly puts plain text on the local clipboard. Tess Voice restores the previous items unless you copy something else. If an editor reports that it received the command but the result is unclear, check the field before copying. The app never sends a second paste to guess the outcome.

### Meeting recorder

Tell participants and obtain permission before recording. Use the selected microphone, enter a title, type private notes as you listen, and stop to review. Notes go straight to the library. They stay out of recognition and formatting. **Import** processes an audio or video file up to one hour in the selected workspace. Recordings never insert into another app.

On macOS 14.2 or newer, select **Include Mac audio** before starting a new meeting to mix your microphone with sound from **all apps**, including notifications. Use headphones to avoid echo. The app uses an [audio-only Core Audio tap](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps). macOS may ask for System Audio Recording permission. The setting resets after each take. Menu-bar starts, Dictation and practice clips always use just the microphone.

### Speech, memory and storage

- The initial English pair is [Cohere Transcribe 2 Nano Q8_0](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf) and [S1-mini by Superwhisper Q4_K_M](https://huggingface.co/superwhisper/s1-mini-GGUF), about 1.01 GB in total. Nano covers 14 languages. S1-mini is skipped for non-English speech. The smaller Nano Q4 release is optional and may produce different results.
- **Settings → Models** lets you install, select and remove speech models. The optional [Core ML Nano release](https://huggingface.co/FluidInference/cohere-transcribe-2.0-nano-coreml) uses [FluidAudio](https://github.com/FluidInference/FluidAudio) on Apple silicon. The encoder and decoder allow the CPU and Neural Engine. The word alignment heads allow the CPU and GPU. Automatic uses Core ML when the verified variant is installed. Choosing Metal uses the original GGUF. The optional download is 585 MB. The [S1-mini license](assets/notices/S1-mini/LICENSE), [notice](assets/notices/S1-mini/NOTICE) and [FluidAudio notice](assets/notices/FluidAudio/NOTICE) ship with the app.
- Speech workers start with a recording. **Settings → Performance → Faster repeat dictation** loads S1-mini while you speak and keeps workers ready for six seconds after use. Turn it off to run recognition and cleanup sequentially and release each worker immediately afterward. macOS memory pressure and **Release idle models** in the menu bar unload unused workers. Choose the accelerator and CPU limit in **Performance**. **Recording** contains the microphone, floating recorder and live text controls. See [measuring memory](docs/footprint.md) and [verification](docs/verification.md).
- Audio and pictures are temporary by default. **Settings → Privacy** controls audio playback, saving crops and retention. Saved audio uses two-second PCM blocks. Text and recognition details default to 30 days. Until quit deletes stored history after confirmation and retains new recordings only in memory. Turning off audio retention affects future recordings. **Delete…** beside Saved audio also clears older audio without deleting notes.
- **Settings → Privacy → Show in Finder** opens the local folder containing `library.sqlite` and `models/`. Fresh installs use `~/Library/Application Support/tess-voice`. Upgrades reuse `~/Library/Application Support/Superwhisper Local` in place to avoid duplicating models. These files have no additional application-level encryption.

The compact recorder shows a timer, meter, Cancel and Stop. Right-click it for more controls. Choose **Settings → Recording → Floating recorder** to switch sizes. With **Live preview** on, the full recorder shows the latest words during dictation. The compact recorder and menu bar keep them out of view. A short pause can let S1-mini start formatting eligible English dictation on this Mac. The app checks the final transcript before using that work. Choose **Use original** or the floating recorder’s forward button to skip formatting. Escape discards the take. The editor receives only the final result after the app rechecks the destination and selection. See [responsiveness measurements](docs/responsiveness.md).

### Teach my voice

Open **Speech → Voice practice…**. Type a name and choose **Start practice**, or try the “tess-1” example. The name shapes the ten prompts and stays out of recognition. Record one line at a time, up to 20 seconds each. If you read the line exactly, choose **Use prompt**. Otherwise edit the text to match what you said. Choose **Approve clip** even when it was correct. **Undo last** lets you redo an example. **Finish early** is available after three approvals. The last two lines check words Tess should leave alone.

**Train & check** fits a small correction layer specific to the speech model. It tests each clip with that recording left out of training and shows the word and identifier errors before and after. The original model weights stay intact. Tess saves one profile. A better set can replace it, so repeat names you still need. **Test saved profile** compares a fresh recording with and without the correction, before formatting. It adds nothing to training or history.

Use the microphone and background conditions you usually dictate in. The profile applies to dictations up to 20 seconds with the same speech model and formatting enabled. Longer takes, meetings and **Verbatim** skip the acoustic correction. If S1-mini rewrites a learned identifier, the app keeps the corrected spelling and opens the result for review.

Approved clips remain in memory until you train, close the panel or leave it idle for 30 minutes. The resulting profile may contain short phrases and voice features. **Manage** lets you remove just the profile, edit wording lessons or reset all personalization. Wording lessons apply after S1-mini and can be exported for S2. S2-Language weights are not included. **Export approved** writes approved WAVs and lesson files to a folder you choose. Use it before training for the [offline model fine-tuning pipeline](docs/fine-tuning.md). See [how the on-device classifier works](docs/learning.md).

## Other desktop builds

On Ubuntu or Debian use the package from `release/`. The Debian installer places the Chromium sandbox helper under `/opt/tess-voice`. The AppImage requires unprivileged user namespaces. Both use the same local profile. Use **Settings → Models**, **Settings → Dictation modes** and **Settings → Vocabulary** to configure them. On the cross-platform build, **Settings → Application** controls retention and CPU use, **Shortcuts** controls trigger behavior, and **Appearance** controls live previews. Optionally select an installed local Ollama model in a mode to apply its custom prompt. No audio, selection or surrounding text is sent to Ollama.

| Platform | Default shortcut | Editing support |
| --- | --- | --- |
| macOS | Option + Space | Supported Accessibility text controls with the same contents and selection |
| Linux X11 | Ctrl + Shift + Space | In-app draft and verifiable AT-SPI text fields with a collapsed caret |
| Linux Wayland | Ctrl + Shift + Space in the app | In-app draft, review and copy |
| Windows | Ctrl + Shift + Space in the app | In-app draft and copy. Toggle mode can register a global shortcut. |

On Linux X11 the global shortcut needs `/usr/bin/python3` and libX11. External insertion also needs PyGObject and AT-SPI. Ubuntu packages include python3-gi and gir1.2-atspi-2.0.

## Build and verification

Use Node.js 24 and npm. Run the tests on synthetic or approved data. The Mac installer archive can be built on a Linux host with FFmpeg's Flite filter, tar and zip. Compilation of the signed native application itself takes place on the Mac.

```sh
npm ci
npm run check
npm test
node --test scripts/footprint.test.mjs
python3 -B -m unittest training.test_tune
npm run dist:mac-trial
```

The Electron build uses `npm start`, `npm run test:e2e`, `npm run package` and `npm run dist`. On Linux, `npm run dist:deb` creates a Debian package without root. Run `node scripts/prepare-pair.mjs /path/to/profile /path/to/models` after building to install the pinned pair for a specified profile. Add `--preserve` to keep existing model choices. See [verification](docs/verification.md) for isolated desktop checks.

Run `python3 -B scripts/package-training.py` to build the separate offline trainer. Run `python3 -IB release/tess-voice-training.zip self-test` to test the archive without a model. The [training guide](docs/fine-tuning.md) explains how to check an approved export, fit a model and evaluate it on independent examples.

The standalone [recognition engine](src/recognition/index.ts) consumes mono Float32 samples at 16 kHz. Render committed and tentative text separately. Wait for `finish()` before changing an editor. `cancel()` invalidates a session. Capture, formatting, storage, editor verification and any future Tess adapter remain separate.

## The first interaction

Hold a shortcut, speak, then release to insert a draft at the original cursor. Show where the audio goes and when the microphone is live. Let the speaker see words change while the recognizer catches up. Escape cancels the recording and leaves the original text alone.

For example, dictate “Set the timeout to forty, sorry, fourteen seconds” in the middle of a paragraph. With cleanup enabled, the inserted text should read “Set the timeout to 14 seconds.” One undo should restore the paragraph. If the user switches windows before recognition finishes, offer the transcript for review and leave both windows untouched.

## What Tess will reuse

Keep recognition independent of the shortcut, overlay, clipboard and text insertion. The same audio should produce the same transcript whether the caller is this app or a Tess composer. Keep the recognizer's original text available for the current edit so a user can undo cleanup. Preserve names, paths, flags and project vocabulary.

| Situation | Expected result |
| --- | --- |
| “Open `SpeechService.ts` on `tess-1`” | Insert the words and identifiers. No file opens and no command runs. |
| The recognizer revises “test one” to “tess-1” | Replace the tentative words. Insert the final phrase once. |
| The microphone disconnects or permission is revoked | Stop capture immediately, preserve the draft and offer an explicit retry. |
| The chosen remote recognizer goes offline | Show the failure. Keep the audio off every other service. |
| A reply arrives after cancellation | Discard it, even if a new recording has begun. |

See [verification](docs/verification.md) for test procedures and results.
