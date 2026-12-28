# Teaching Tess a name

Use **Speech → Voice practice…** for a name, project term or short phrase you often have to fix. Tess learns a small set of corrections for your current speech model. The model files stay unchanged. Ten clips cannot teach a whole accent or identify a speaker.

## One practice set

1. Type your preferred spelling and choose **Start practice**. Leave the field blank to try the example, `tess-1`. Tess uses this field only to write prompts in the window. Recognition receives the audio without seeing the prompt.
2. Press the microphone, wait for **Listening**, speak naturally and press **Stop**. Escape cancels the current recording. Use your usual microphone and background conditions. Each clip lasts at most 20 seconds.
3. Check what Tess heard. If you read the line exactly, **Use prompt** fills in the spelling for you. If you said something else, edit the transcript to match your words. **Restore original** undoes a change. Approve correct results too. **Record again** discards this attempt. **Undo last** removes the most recently approved clip.
4. The first eight lines repeat the name in two groups. Varying the start of the sentence while keeping the words next to the name familiar helps Tess learn when a correction belongs. With a model that supplies only text, repeat the entire short phrase. The last two lines check words Tess should leave alone. If a short mishearing recurs, the last prompt uses it in a different context.
5. Choose **Train & check**. **Finish early** is available after three approvals. More examples give the check more chances to catch a bad correction. Include sentences where you really mean the ordinary words, such as “Please run test one” when practicing `tess-1`.

## Reading the result

**Before** counts mistakes in the original speech recognition. **After** counts mistakes with a proposed profile. Each clip is checked with a profile fitted from the other recordings. The screen also shows an example of a change that passed this check and the number of clips it helped. When comparing a new candidate with a saved profile for the same model, the table shows **Original**, **Previous** and **New** on the same recordings.

- A word error is an insertion, a deletion or a substitution. The comparison ignores capitalization and surrounding punctuation. Changing “test one” into `tess-1` can remove **two** word errors.
- Exact identifier errors count misspelled, missing or extra technical terms separately. The same change removes **one** identifier error. The check is case-sensitive and looks for letters alongside digits, dots, underscores, slashes, hyphens or internal capitals. It can miss unusual identifiers.
- A saved profile improved the word score without making any reviewed clip worse on either measure. The app also checks a previous profile for the same model. A tie or a worse result on any of these clips keeps the previous profile. A successful new set **replaces** the saved profile. Terms outside the new set have no guarantee of carrying over.
- If the original words were right, there may be nothing to learn. If errors varied, try one name in several sentences with the same word immediately before it. If two meanings sound alike, include examples of both. For capitalization alone, use **Settings → Vocabulary**.

Practice scores help select which corrections to activate. They cannot establish accuracy on new speech. Choose **Test saved profile** and record a fresh sentence to compare the original with the profile before formatting. Try the ordinary meaning too. A test never trains the profile, enters History or inserts text. It shows a reason when the profile leaves the words alone.

For regular use, dictate for up to 20 seconds with the same speech model and formatting enabled. Longer takes discard the temporary sample buffer and transcribe normally. Meetings and verbatim dictation skip the profile. If S1-mini removes or repeats a newly learned identifier or a capitalized name, Tess keeps the corrected text for review. The original is available for comparison.

## What stays on this Mac

Practice clips stay in memory, even with saved audio enabled for regular dictation. Training, closing the window, **Manage → Clear clips** and 30 minutes of inactivity clear the set. A fresh test discards its audio as soon as the comparison finishes. A cancelled or discarded take is identified separately from approved clips.

The saved profile contains the accepted spellings, sound patterns, word-context features, model ID and aggregate scores. A short phrase can include a whole sentence. These data are private. The profile contains no audio, per-clip feature sequences, utterance IDs or editor contents. **Manage → Remove profile** erases the profile while keeping wording lessons. **Reset** removes the profile, lessons and current clips.

**Manage → Export approved** is optional. Before training, it writes approved WAV recordings, transcripts and lesson files to a folder you choose. To add an optional edited output for an offline cleanup example, open **Manage** during review, enter the export text and go **Back** to approve the clip. Local voice training ignores this extra text. Exports remain until you delete them separately. See [offline fine-tuning](fine-tuning.md).

## Wording lessons

Choose **Manage → Wording lessons** to teach a literal replacement after S1-mini formatting. This always replaces a matching phrase outside inline code, so use it only if the replacement is appropriate in every context. Select a saved lesson to edit or remove it. Each lesson also gets a separate entry for S2 export. Saving one leaves language model weights unchanged.

The [lesson API](../src/learning/lessons.ts) accepts up to 100 entries of 120 characters per side, counting S1 and S2 separately. `learnLesson` creates or revises a reviewed pair, `readLessons` restores it and `applyLessons` runs each stage in a single pass without cascading. Keep the original text to undo a change. Lessons never submit a draft or trigger actions.

## How training works

The [local adapter](../src/learning/index.ts) consumes explicitly approved recordings with independent utterance IDs, mono 16 kHz Float32 audio, the original final recognition result and reviewed text. Silence, severe clipping, exact duplicate recordings and clips longer than 20 seconds or 80 words fail validation. The app uses up to ten clips. The reusable training API accepts up to 24.

1. Align recognized words with reviewed words by edit distance. A contiguous substitution with exact word intervals supplies a candidate correction. Malformed timings are skipped. Without timing information, only the entire recognized phrase can be a candidate. The engine never invents timestamps.
2. Compute 24 log-mel bands on 25 ms windows with a 10 ms hop. Pool active frames in temporal thirds to form a normalized 72-value vector. Each clip contributes at most one observation per class for a given confusion.
3. Fit a two-class linear discriminant with fixed spherical covariance and a smoothed prior from corrected and unchanged counts. A correctly decoded example of the target can supply acoustic support. If holding out one of two repeated mistakes leaves a single positive example, another decoding of the **same reviewed target** can corroborate its sound. This requires word timings, cosine similarity of at least 0.8, a duration within half to twice the remaining example and no high-confidence veto on the corroborating span. Only its acoustic evidence is shared. Each source spelling still needs two independently corrected clips, and the final fit has two direct corrections.
4. When there are fewer than two acoustically distinct unchanged examples, a timed phrase also needs a familiar pair of immediate neighbours, including utterance boundaries. A profile that learned “open tess-1” at the end of a sentence should leave “open test one of the files” alone. Each fold computes its features from its own training recordings.
5. Refit without each recording in turn. Require successful corrections on at least two held-out clips and two clips in the final fit. Reject a correction if any predicted edit disagrees with a reviewed label. The combined held-out score must reduce word errors. Neither the held-out nor the final fit may increase word or identifier errors on any clip.
6. On a new utterance, require the same model ID, an observed source phrase and similar audio. Abstain outside half to twice the learned active duration, below 0.75 cosine similarity or below 0.8 classifier score. High-confidence recognition also vetoes a change. The score is uncalibrated. The implementation evaluates a dot product plus a bias directly on matching phrases.

The [split-spelling test](../tests/learning.test.ts) uses generated tones and scripted outputs for four spellings of a single target, each heard twice, plus two unchanged controls. With direct examples alone, holding out either clip of a pair leaves too little evidence. Sharing acoustic support gives 16 → 0 word errors and 8 → 0 identifier errors in this synthetic set. Both controls stay unchanged. The test also checks new contexts and unrelated sounds. This demonstrates the decision rule on generated data. Actual microphone accuracy and desktop timing need separate measurements.

### Reusing the engine

```ts
import { assessVoice, rescoreVoice } from '../src/learning/index.js'

const { profile, report } = assessVoice(approvedClips, { modelId, signal }, previousProfile)
if (report.reason === 'improved') {
  const { text, changes } = rescoreVoice(profile, finalResult, pcm, { modelId, signal })
  // Preserve finalResult for review. Pass text to optional cleanup.
}
```

Call `validateTrainingClip(clip, earlier)` before admitting a clip. `trainVoice` still returns a profile directly. `assessVoice` adds a transient report and optional comparison with an installed profile. Store only an accepted profile. Load it with `readVoiceProfile`. Each correction stores at most eight words and 120 characters per side. Treat neighbouring-word features as private because a familiar word can be guessed from its feature.

`metrics.words` counts reviewed words. Divide `baselineErrors` and `adaptedErrors` by that count to get word error rates. `identifiers`, `baselineIdentifierErrors` and `adaptedIdentifierErrors` count exact identifier occurrences and errors separately.

The caller owns audio, cancellation and the active utterance ID. Run rescoring on a finished result and the exact samples used for that result. Stop capture first. These synchronous functions check the supplied abort signal between work units. A same-thread cancellation event cannot interrupt running JavaScript. Check the utterance ID and signal again before accepting a result, particularly across a worker boundary. The adapter has no storage or network access.
