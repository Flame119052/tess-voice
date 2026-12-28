"""Offline adapters for two pinned Transformers checkpoints."""

import hashlib
import os
from array import array
from contextlib import nullcontext
from pathlib import Path

from .head import Adapter, Contrast
from .lessons import Lesson


NAMES = {"nano": "Cohere Transcribe 2 Nano", "s1-mini": "S1-mini by Superwhisper"}
SHA256 = {
    "nano": "4b59b6cec716eb988ac7e2e519293d42c5ddd6c615f58914849508f6d2bedc14",
    "s1-mini": "69d2057077ab4dc738aaaab75d2a8ffa141e3a09fb9d956198cfce46f381131a",
}
MAX_TOKENS = 256

# Same system message and default mode as src/main/s1-prompt.ts.
SYSTEM = (
    "You are a text normalizer for speech-to-text transcripts. The input begins "
    "with a control line specifying the styling, structure, and context settings; "
    "clean the transcript to match those settings and output only the cleaned text."
)
CONTROL = "[Styling: semi-formal] [Structure: prose] [Context: general]"


def verify(base: Path, model: str):
    weights = base / "model.safetensors"
    if not weights.is_file() or (base / "adapter_config.json").exists():
        raise ValueError("Supply the original local Transformers directory with model.safetensors.")
    with weights.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != SHA256[model]:
            raise ValueError(f"Unexpected weights for {NAMES[model]}. Check the official release.")


def s1_tokens(tokenizer, raw: str, target: str | None):
    prompt = tokenizer.apply_chat_template(
        [{"role": "system", "content": SYSTEM}, {"role": "user", "content": CONTROL + "\n" + raw}],
        tokenize=False, add_generation_prompt=True, enable_thinking=False,
    )
    prefix = tokenizer.encode(prompt, add_special_tokens=False)
    if len(prefix) > 512:
        raise ValueError("Use a shorter cleanup lesson.")
    if target is None:
        return prefix, None
    answer = tokenizer.encode(target, add_special_tokens=False) + [tokenizer.eos_token_id]
    # Each decoder position predicts the next token, starting at the last prompt position.
    return prefix + answer[:-1], [-100] * (len(prefix) - 1) + answer


class GreedyCheck:
    """Track whether the adapter would choose every original token, including EOS."""

    def __init__(self):
        self.pending = None
        self.choices = []
        self.retry = False

    def observe(self, original, adapted):
        if self.pending is not None or original.ndim != 3 or original.shape[0] != 1:
            self.retry = True
            return
        # Retain at most one vocabulary row, never the full prompt or its graph.
        self.pending = original[:, -1].clone()
        self.choices.append(adapted[0, -1].argmax().item())

    def __call__(self, input_ids, scores):
        # Run after the model's own score processors. If masking or another
        # transformation could affect a winner, do both decodes normally.
        if self.pending is None or not self.pending.equal(scores):
            self.retry = True
        self.pending = None
        return scores

    def matches(self, generated):
        return bool(self.choices and not self.retry and self.pending is None
                    and self.choices == generated)


class LocalModel:
    def __init__(self, base: Path, model: str):
        verify(base, model)
        os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                          HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")
        import torch
        from transformers import AutoModelForCausalLM, AutoModelForSpeechSeq2Seq, AutoProcessor, AutoTokenizer

        torch.set_num_threads(1)
        self.torch = torch
        self.kind = model
        local = dict(local_files_only=True, trust_remote_code=False)
        if self.kind == "nano":
            self.processor = AutoProcessor.from_pretrained(base, **local)
            self.tokenizer = self.processor.tokenizer
            loader = AutoModelForSpeechSeq2Seq
        else:
            self.tokenizer = AutoTokenizer.from_pretrained(base, **local)
            loader = AutoModelForCausalLM
        self.model = loader.from_pretrained(base, dtype=torch.float32, use_safetensors=True, **local)
        self.model.eval().requires_grad_(False)
        self.output = self.model.get_output_embeddings()
        eos = self.model.generation_config.eos_token_id
        self.end_tokens = {eos} if isinstance(eos, int) else set(eos or ())
        if self.tokenizer.eos_token_id not in self.end_tokens:
            raise ValueError("The tokenizer and decoder disagree on end tokens. Check the snapshot.")
        self.special = set(self.tokenizer.all_special_ids) | self.end_tokens

    def _inputs(self, source, language, target=None):
        if self.kind == "s1-mini":
            ids, labels = s1_tokens(self.tokenizer, source, target)
            inputs = {"input_ids": self.torch.tensor([ids])}
            if labels is not None:
                inputs["labels"] = self.torch.tensor([labels])
            return inputs

        import numpy as np

        audio = np.frombuffer(source, dtype="<i2").astype(np.float32) / 32768
        if target is None:
            return self.processor.apply_transcription_request(audio, language=language, transcript_mode="verbatim")
        conversation = [
            {"role": "user", "content": [
                {"type": "audio", "audio": audio},
                {"type": "text", "language": language, "transcript_mode": "verbatim"},
            ]},
            {"role": "assistant", "content": target},
        ]
        return self.processor.apply_chat_template(
            conversation, tokenize=True, return_dict=True, processor_kwargs={"output_labels": True}
        )

    def contrasts(self, lesson: Lesson) -> list[Contrast]:
        torch = self.torch
        with torch.inference_mode():
            inputs = self._inputs(lesson.source, lesson.language, lesson.target)
            inputs.pop("audio_chunk_index", None)
            labels = inputs.pop("labels")[0]
            mask = labels != -100
            targets = labels[mask]
            if not 1 <= targets.numel() <= MAX_TOKENS:
                raise ValueError("Use a shorter reference. Limit is 256 output tokens including EOS.")
            # One frozen forward per clip. Avoid materializing full-vocabulary logits
            # for the prompt or holding them in memory across the training set.
            hidden = self.model.model(**inputs, use_cache=False).last_hidden_state[0][mask]
            samples = []
            for h, gold in zip(hidden.split(16), targets.split(16), strict=True):
                logits = self.output(h)
                expected = logits.gather(1, gold[:, None]).squeeze(1)
                logits.scatter_(1, gold[:, None], -torch.inf)
                rival, indices = logits.max(dim=1)
                states = torch.nn.functional.normalize(h, dim=-1)
                if not torch.isfinite(expected - rival).all() or not torch.isfinite(states).all():
                    raise ValueError("Non-finite model scores. No adapter saved.")
                for x, y, z, m in zip(states.tolist(), gold.tolist(), indices.tolist(), (expected - rival).tolist()):
                    samples.append(Contrast(array("f", x), y, z, m))
            return samples

    def generate_pair(self, source: bytes | str, language: str, weights: Adapter) -> tuple[str, str]:
        # Both greedy decoders see the same states until the first different
        # token. The check cannot change the base generation. If they diverge,
        # run the original independent adapted decoder from the beginning.
        probe = GreedyCheck()
        original, tokens = self._decode(source, language, weights, probe)
        candidate = original if probe.matches(tokens) else self.generate(source, language, weights)
        return original, candidate

    def generate(self, source: bytes | str, language: str, weights: Adapter | None) -> str:
        return self._decode(source, language, weights, None)[0]

    def _decode(self, source, language, weights, probe):
        torch = self.torch
        inputs = self._inputs(source, language)
        prefix = inputs["decoder_input_ids" if self.kind == "nano" else "input_ids"].shape[1]
        if weights:
            tokens = torch.tensor(list(weights.rows))
            rows = torch.tensor(list(weights.rows.values()), dtype=torch.float32)
            gates = [(torch.tensor(g.center, dtype=torch.float32), torch.tensor(g.rivals), list(weights.rows).index(g.target),
                      g.threshold, g.gain) for g in weights.gates]

            def adapt(_module, args, logits):
                states = torch.nn.functional.normalize(args[0], dim=-1)
                residual = states @ rows.T
                if gates:
                    winner = logits.argmax(dim=-1)
                    for center, rivals, column, threshold, gain in gates:
                        matched = torch.isin(winner, rivals) & ((states @ center) >= threshold)
                        residual[..., column] += gain * matched
                adapted = logits.index_add(-1, tokens, residual)
                if probe is None:
                    return adapted
                probe.observe(logits, adapted)
                return logits

        hook = self.output.register_forward_hook(adapt) if weights else nullcontext()
        with hook, torch.inference_mode():
            result = self.model.generate(
                **inputs, do_sample=False, num_beams=1, max_new_tokens=MAX_TOKENS,
                logits_processor=[probe] if probe is not None else None,
                return_dict_in_generate=False,
            )
        if result[0, -1].item() not in self.end_tokens:
            raise ValueError("Generation did not finish in 256 tokens. No partial result used.")
        generated = result[0, prefix:]
        if self.kind == "nano":
            decoded = self.processor.decode(result, skip_special_tokens=True)[0]
        else:
            decoded = self.tokenizer.decode(generated, skip_special_tokens=True)
        return decoded.strip(), generated.tolist() if probe is not None else []
