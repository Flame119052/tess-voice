# Optional local fine-tuning

Use **Speech → Voice practice…** for everyday personalization. The app fits a small profile locally with the models already installed. This optional experiment trains an additional output layer on a frozen Transformers checkpoint. The desktop app uses its own GGUF models and does **not** load these Python adapters. The trainer can apply a saved adapter to a new input.

## Try it without a model

On the Mac, approve about ten clips in **Teach my voice**. Fill in the optional preferred output for each S1-mini example. Choose **Export approved** before **Train & check** clears the clips. Select a private local folder. Each export creates a new `tess-voice-lessons-…` subfolder.

Python 3.11 or later can run the downloaded trainer archive directly. The first command checks the trainer using generated data. The next two inspect an explicit export and print counts. None of these commands installs software or contacts a service.

```sh
kit="/path/to/tess-voice-training.zip"
data="/path/to/tess-voice-lessons-12345678"
python3 -IB "$kit" self-test
python3 -IB "$kit" check nano --data "$data"
python3 -IB "$kit" check s1-mini --data "$data"
```

For the remaining commands use the source checkout or extract the archive to a separate working directory. Avoid installing dependencies or writing training data inside the signed app. The ZIP also supports `train`, `evaluate` and `predict` in an environment with the optional dependencies installed.

| Local checkpoint | Lesson input | Reviewed target |
| --- | --- | --- |
| [Cohere Transcribe 2 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) | A mono 16 kHz PCM16 WAV up to 20 seconds long | A faithful transcript, including spoken corrections and false starts |
| [S1-mini by Superwhisper](https://huggingface.co/superwhisper/s1-mini) | Raw English recognition text | The finished text you want in general, semi-formal prose |

Superwhisper [renamed its S1-Language service to S2-Language](https://superwhisper.com/changelog). Its [published model catalog](https://huggingface.co/superwhisper) lists [S2-Bonk by Superwhisper](https://huggingface.co/superwhisper/s2-bonk), a vocal sound-effect detector, and has no S2-Language checkpoint. S2 correction rules in the app remain separate. This trainer has no S2 backend and sends no text or audio to a service.

## Prepare reviewed examples

Keep the export and output in private directories outside the repository. No app history is scanned. Explicitly approve each utterance for training, check the exact words against the recording, and review cleanup separately. Use distinct examples containing both common mistakes and phrases that should stay unchanged. Include clean and noisy speech and technical names in different sentences. A repeated script can make results look better than they are.

The export directory holds `lessons.jsonl` plus the WAV files it names. Each UTF-8 line is one utterance with a stable unique ID. This is a synthetic example of one line.

```json
{"id":"clip-01","consent":true,"reviewed":true,"language":"en","audio":"clip-01.wav","transcript":"Use Tess on Friday, sorry, Thursday.","raw":"use test on friday sorry thursday","corrected":"Use Tess on Thursday.","identifiers":["Tess"]}
```

- Every row needs explicit boolean `consent` and `reviewed` values set to `true`. Use a [supported language code](https://huggingface.co/docs/transformers/en/model_doc/cohere_asr_v2#language). Keep filenames simple, such as `clip-01.wav`. Subdirectories, URLs and symbolic links to lessons or clips are rejected.
- Nano uses only `audio` and `transcript` for learning. Keep each clip between 0.1 and 20 seconds. Omit both fields for a text-only lesson.
- S1-mini by Superwhisper uses only nonempty English `raw` and `corrected` pairs. It never opens the recordings. Omit this pair to keep a clip out of cleanup training.
- Optional `identifiers` specify literal, case-sensitive strings for scoring. List terms that matter even when punctuation changes. They never enter either model's prompt.
- Use five to 32 applicable records. Duplicate audio samples or duplicate cleanup inputs after case and whitespace normalization are rejected. Keep examples short. The trainer limits a cleanup prompt to 512 tokens and each output to 256 tokens including the end token.

## Inspect the dataset before loading a model

Run from the project root or the extracted archive with Python 3.11 or later. These checks and the synthetic tests use only the standard library.

```sh
data="/private/path/to/export"
python3 -B -m training.tune check nano --data "$data"
python3 -B -m training.tune check s1-mini --data "$data"
python3 -B -m unittest -v training.test_tune
```

For a stronger test, export a separate set of correct phrases that must stay unchanged. Add `--controls /private/path/to/controls` to both `check` and `train`. This set needs at least one approved, applicable example. Audio and normalized text inputs cannot overlap the first export. The trainer excludes these examples from fitting. A single changed control, even a punctuation change, prevents saving the adapter. The report includes `controls` and `controls_changed`.

To reproduce the generated examples in new directories, use `python3 scripts/synthetic-lessons.py /private/path/to/generated` and `python3 scripts/synthetic-lessons.py /private/path/to/controls --set controls`. These commands require FFmpeg with Flite. The default exercise practices the same identifier after “open” and “update”. Use `--set varied` to test a different verb in every utterance.

## Train offline

Use an isolated Python environment with the optional dependencies in [training/requirements.txt](../training/requirements.txt). For an offline installation, supply a local wheel directory containing those packages and their dependencies, including a matching CPU build of PyTorch for your platform.

```sh
python3 -m venv training/.venv
. training/.venv/bin/activate
python3 -m pip install --no-index --find-links /path/to/wheels -r training/requirements.txt
```

Supply a complete, trusted Transformers snapshot for each model you plan to use. Include the model, configuration, tokenizer, chat template and processor files from the same release. The trainer verifies the SHA-256 of `model.safetensors` against the publisher's [Nano file](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/blob/main/model.safetensors) or [S1-mini by Superwhisper file](https://huggingface.co/superwhisper/s1-mini/blob/main/model.safetensors). It disables Hub downloads, telemetry and custom model code. The app's quantized GGUF files cannot substitute for these snapshots.

Each command uses one CPU inference thread and one model at a time. The frozen model runs in float32. Allow several GB of free RAM for the model and runtime. Choose a new run directory under an existing private parent for each attempt.

```sh
nano="/path/to/cohere-transcribe-2.0-nano"
cleanup="/path/to/s1-mini"
runs="/private/path/to/runs"
python3 -B -m training.tune train nano --data "$data" --base "$nano" --out "$runs/nano-01"
python3 -B -m training.tune train s1-mini --data "$data" --base "$cleanup" --out "$runs/cleanup-01"
```

## Protect a recurring technical name

The first experimental output adapter learned parts of an identifier. On a new phrase it produced “tessellation one” and on a control it changed “Please run test one.” The current version extracts technical names repeated in at least three reviewed training targets. If the set contains such names, the candidate must replace a short phrase with a complete name in a familiar immediate word context. The rest of the output must match the base model exactly. Otherwise the base output wins. The same check runs during evaluation, on controls and after reloading the adapter. It costs a second decoding pass when active. Only training targets contribute these checks. The `identifiers` field remains reserved for scoring.

The adapter records fingerprints of nearby words and names. People with access to the file might guess common terms. Treat the whole directory as private. Older experimental adapters need retraining.

## Read the result and try a fresh input

With ten eligible lessons, the trainer uses eight for learning and holds out two complete utterances. It sorts by SHA-256 of the stable lesson ID before splitting, so reordering lines preserves the split. The holdout never contributes to optimization. The sample is too small to establish a general accuracy improvement.

Each completed run writes `report.json`. Read `validation_base` and `validation_adapted` to compare greedy decoding on the same held-out inputs. Divide `word_errors` by `words` for the alphanumeric, case-insensitive word error rate when the denominator is positive. `strict_word_errors` uses whitespace-separated words including case and punctuation. `identifier_errors` counts missing or extra exact occurrences of the listed terms. Zero identifiers means there was no coverage of those terms. `inexact_lines` counts outputs that differ from the reference.

Only a run with lower training loss, an improvement on at least one held-out metric and **no regression on any held-out clip** writes `adapter.json`. Empty candidate outputs fail the check. A tie keeps the base model. The adapter contains token IDs and learned weights. The report contains aggregate counts and scores. Treat both as sensitive. The export can include your voice, personal terms and private text in plaintext, and remains until you delete it separately.

When `accepted` is true, try a separate WAV or UTF-8 text file. Omit `--adapter` for the original output. Predictions print to the terminal. They never enter an editor or trigger actions.

```sh
python3 -B -m training.tune predict nano --base "$nano" --language en \
  --input /private/path/to/fresh.wav --adapter "$runs/nano-01/adapter.json"
python3 -B -m training.tune predict s1-mini --base "$cleanup" \
  --input /private/path/to/raw.txt --adapter "$runs/cleanup-01/adapter.json"
```

## How the head learns

[Nano's encoder and decoder](https://huggingface.co/docs/transformers/en/model_doc/cohere_asr_v2#training) stay frozen. Its processor builds the verbatim prompt and aligns next-token labels from the assistant transcript. The timestamp heads are untouched. S1-mini by Superwhisper is based on Qwen3. The trainer uses the app's default control line and system message, disables thinking and masks the entire prompt.

For each labeled token, one frozen forward pass per lesson provides the decoder state, the reference score and the highest competing token score. Six passes of projected stochastic gradient descent minimize pairwise logistic loss on these cached contrasts. Up to 128 token rows involved in base errors can change, excluding special tokens. A learned row adds its dot product with the normalized decoder state to the corresponding output score. The linear row norm bounds that contribution at 1.5.

The second stage addresses errors where the original token wins by a large margin. At least three different training utterances must support the same corrected token. The trainer fits a center for their normalized decoder states and checks each state against a center fitted without that recording. Examples where the recognizer should keep the original word raise the similarity threshold. Only a matching state and a previously observed competing token can receive the learned conditional bias. The bias is capped at 24 logits. There are at most 16 such corrections. Both stages run before greedy token selection, with no reference text at inference. The base embeddings and checkpoints stay unchanged.

## Generated speech and text checks

The unit tests use a two-token synthetic decoder to exercise learning, rejection, persistence and reload. A separate CPU run used the two pinned full-precision snapshots, the generated guided set above, eight training items, two held-out items and four unrelated controls. The generated inputs describe one recurring identifier. The holdout has eight words and two occurrences of that identifier.

| Model | Word errors before → after | Exact identifier errors | Changes on controls | Trainable parameters | Adapter size |
| --- | --- | --- | --- | --- | --- |
| Cohere Transcribe 2 Nano | 4 → 2 | 2 → 1 | 0 of 4 | 10,246 | 227,047 bytes |
| S1-mini by Superwhisper | 4 → 0 | 2 → 0 | 0 of 4 | 11,268 | 250,367 bytes |

Both adapters passed the acceptance check. Each model saw different inputs. Nano heard the audio and S1 received a fixed text example. The score for S1 does not describe the end-to-end system. These generated examples guided development. They cannot establish accuracy for another speaker or a different phrase. The active Mac app uses the smaller [acoustic classifier](learning.md) with its GGUF models. The Python output heads are separate, optional experiments.

After reloading, both adapters recovered the identifier in two additional phrases and left the base model's answers unchanged on six independent controls. One unchanged Nano answer was still wrong. It transcribed “Update test two” as “Update S2”. The control check catches new errors, while the word score measures the remaining ones.

The standalone trainer checks the adapter's top token during greedy base decoding. When all choices match, including the end token, the two sequences are identical and it can skip a second decode. A different choice, missing check or change to the model's scores triggers an independent adapted decode. The complete-name check still runs before a proposed correction is accepted.

On the eight examples above, the packaged trainer matched every earlier pair of outputs. Nano needed 12 full decodes and S1-mini needed 11. Independent decoding took 16 per model. The two positive phrases contained 11 reference words. Nano's word errors fell from four to zero and S1-mini's from three to zero. Both recovered two of two identifiers. This experiment measured output agreement and decode counts on generated inputs. Live microphone latency requires a separate test.

The optional Python process peaked at 2.96 GiB of resident memory for Nano and 4.65 GiB for S1-mini on Linux, including memory mapped while loading the weights. This is separate from the much smaller in-app voice profile. Run these checkpoints one at a time on a machine with enough free memory.

Use `evaluate` to score an existing adapter on separate approved examples without fitting again. The command accepts even a single eligible example and prints only aggregate metrics. Choose fresh examples yourself. The adapter does not store a list of the utterances used for training. To reproduce the generated check in new directories, run these commands from the checkout.

```sh
python3 scripts/synthetic-lessons.py "$runs/probe" --set probe
python3 scripts/synthetic-lessons.py "$runs/probe-controls" --set probe-controls
python3 -B -m training.tune evaluate nano --base "$nano" --adapter "$runs/nano-01/adapter.json" \
  --data "$runs/probe" --controls "$runs/probe-controls"
python3 -B -m training.tune evaluate s1-mini --base "$cleanup" --adapter "$runs/cleanup-01/adapter.json" \
  --data "$runs/probe" --controls "$runs/probe-controls"
```

The [Nano model card](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) lists Apache 2.0. The [S1-mini by Superwhisper license](https://huggingface.co/superwhisper/s1-mini/blob/main/LICENSE) includes an additional naming term. Preserve the name and attribution exactly, retain applicable licenses and notices, and mark modifications if redistributing. No weights or user lessons are bundled here.
