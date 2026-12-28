"""Synthetic, dependency-free pipeline tests. No model downloads or microphone."""

import io
import json
import math
import tempfile
import unittest
import wave
from array import array
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from .head import Adapter, MAX_NORM, MAX_GAIN, Contrast, calibrate, fit, loss
from .lessons import Lesson, load, pcm16, separate_controls, split
from .local import CONTROL, GreedyCheck, LocalModel, s1_tokens, verify
from .tune import identity, main, protect_name, repeated_names, restore, score, train


class FixtureDecoder:
    """A two-token frozen decoder whose state depends on the input signal."""
    kind = "nano"
    output = SimpleNamespace(in_features=2, out_features=3)
    special = {0}

    def __init__(self):
        self.trained = set()

    @staticmethod
    def features(pcm):
        return array("f", [1, 0] if pcm[0] % 2 else [0, 1])

    def contrasts(self, lesson):
        self.trained.add(lesson.id)
        target = 1 if lesson.target == "Tess" else 2
        return [Contrast(self.features(lesson.source), target, 3 - target, -0.5 if target == 1 else 0.5)]

    def generate(self, source, language, weights):
        margin = Contrast(self.features(source), 1, 2, -0.5).adjusted(weights or {})
        return "Tess" if margin > 0 else "test"


class TestTuning(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.records = []
        for i in range(10):
            name = f"clip-{i}.wav"
            with wave.open(str(self.root / name), "wb") as stream:
                stream.setparams((1, 2, 16000, 0, "NONE", "NONE"))
                stream.writeframes(bytes([2 * i + 1, 0, 0, 1]) * 1000)
            self.records.append(dict(
                consent=True, reviewed=True, language="en", id=f"sample-{i}", audio=name,
                transcript="Tess", raw=f"test clip {i}", corrected=f"Tess clip {i}.", identifiers=["Tess"],
            ))
        self.save()

    def save(self):
        (self.root / "lessons.jsonl").write_text("\n".join(map(json.dumps, self.records)))

    def test_paired_decode_requires_all_tokens_including_stop_and_unmodified_scores(self):
        def append(probe, token, matching=True):
            original = unittest.mock.MagicMock(ndim=3, shape=(1, 2, 4))
            original.__getitem__.return_value.clone.return_value.equal.return_value = matching
            adapted = unittest.mock.MagicMock()
            adapted.__getitem__.return_value.argmax.return_value.item.return_value = token
            probe.observe(original, adapted)
            self.assertFalse(probe.matches(probe.choices))
            scores = object()
            self.assertIs(probe(None, scores), scores)

        probe = GreedyCheck()
        self.assertFalse(probe.matches([]))
        append(probe, 2)
        append(probe, 0)
        self.assertTrue(probe.matches([2, 0]))
        for different in ([2], [1, 0], [2, 3], [2, 1, 0]):
            self.assertFalse(probe.matches(different))
        masked = GreedyCheck()
        append(masked, 2, False)
        append(masked, 0)
        self.assertFalse(masked.matches([2, 0]))
        probe(None, object())
        self.assertFalse(probe.matches([2, 0]))

    def test_paired_decode_falls_back_to_fresh_run_only_on_divergence(self):
        model = object.__new__(LocalModel)
        model.generate = Mock(return_value="New.")
        weights = Adapter({1: [1., 0.]}, [])
        def decode(source, language, adapter, probe):
            self.assertIs(weights, adapter)
            probe.choices = [1, 0]
            return "Base.", [source, 0]
        model._decode = decode
        self.assertEqual(model.generate_pair(1, "en", weights), ("Base.", "Base."))
        model.generate.assert_not_called()
        self.assertEqual(model.generate_pair(2, "en", weights), ("Base.", "New."))
        model.generate.assert_called_once_with(2, "en", weights)

    def test_fit_decode_and_reload_on_unseen_clips(self):
        rows = load(self.root, "nano")
        training, held = split(rows)
        self.assertEqual(split(rows[::-1]), (training, held))
        self.assertEqual((len(training), len(held)), (8, 2))
        model = FixtureDecoder()
        out = self.root / "run"
        report = train(model, training, held, out)
        self.assertEqual(model.trained, {row.id for row in training})
        self.assertTrue(report["accepted"])
        self.assertEqual(report["validation_base"]["word_errors"], 2)
        self.assertEqual(report["validation_adapted"]["word_errors"], 0)
        self.assertEqual(report["validation_adapted"]["identifier_errors"], 0)
        self.assertLess(report["training_pair_loss"]["adapted"], report["training_pair_loss"]["base"])
        adapter = out / "adapter.json"
        self.assertNotIn("sample-", (out / "report.json").read_text())
        self.assertNotIn("Tess", adapter.read_text())
        weights = restore(model, adapter)
        self.assertEqual(model.generate(bytes([99]), "en", weights), "Tess")
        self.assertEqual(model.generate(bytes([98]), "en", weights), "test")
        self.assertEqual(model.generate(bytes([99]), "en", {}), "test")
        model.kind = "s1-mini"
        with self.assertRaises(ValueError):
            restore(model, adapter)

    def test_controls_cannot_be_part_of_the_training_or_validation_set(self):
        rows = load(self.root, "nano")
        for controls in ([], [rows[0]], [rows[-1]]):
            with self.assertRaises(ValueError):
                separate_controls(rows, controls)
        words = load(self.root, "s1-mini")
        with self.assertRaises(ValueError):
            separate_controls(words, [Lesson("other", "en", "  TEST  CLIP 0 ", "test", ())])

    def test_incomplete_or_unrelated_name_changes_fall_back_to_the_base(self):
        labels = [Lesson(str(i), "en", f"{verb} test one.", f"{verb} tess-1.", ("unseen",))
                  for i, verb in enumerate(["Open", "Now open", "Go open"])]
        self.assertEqual(repeated_names(labels[:2]), ())
        terms = repeated_names(labels)
        self.assertEqual(len(terms), 1)
        self.assertNotIn("tess-1", str(terms))
        original = "Please open test one."
        good = "Please open tess-1."
        self.assertEqual(protect_name(original, good, terms), good)
        for bad in ["Please open tessellation one.", "Please open tess-11.", "Please open tess-1.ts.",
                    "Run tess-1.", "Please open tess-1 one.", "Please open unseen.", ""]:
            self.assertEqual(protect_name(original, bad, terms), original)
        control = "Please run test one."
        self.assertEqual(protect_name(control, "Please run tess-1.", terms), control)

    def test_even_one_changed_control_blocks_a_better_adapter(self):
        training, held = split(load(self.root, "nano"))
        for i, unchanged in enumerate((True, False)):
            model = FixtureDecoder()
            source = bytes([80 + i, 0]) * 5000
            row = Lesson("control", "en", source, "test", ())
            out = self.root / str(i)
            report = train(model, training, held, out, [row])
            self.assertEqual(report["controls"], 1)
            self.assertEqual(report["controls_changed"], int(not unchanged))
            self.assertEqual(report["accepted"], unchanged)
            self.assertEqual((out / "adapter.json").exists(), unchanged)
            self.assertNotIn("control", model.trained)

    def test_no_adapter_on_regression_or_tie(self):
        training, held = split(load(self.root, "nano"))
        for status, candidate in (("tie", "test"), ("regression", "TESS")):
            model = FixtureDecoder()
            model.generate = Mock(side_effect=["test", "Tess", "Tess", candidate] if status == "regression"
                                  else ["test", "test", "test", "test"])
            out = self.root / status
            report = train(model, training, held, out)
            self.assertFalse(report["accepted"])
            self.assertFalse((out / "adapter.json").exists())
            self.assertTrue((out / "report.json").is_file())
        self.assertEqual(score(held[0], "TESS")["word_errors"], 0)
        self.assertEqual(score(held[0], "TESS")["identifier_errors"], 1)
        self.assertEqual(score(held[0], "Tessera")["identifier_errors"], 1)

    def test_consent_checked_before_opening_any_clip(self):
        for field, value in (("reviewed", False), ("consent", 1), ("consent", "true")):
            self.records[-1][field] = value
            self.save()
            with patch("training.lessons.pcm16") as read, self.assertRaises(ValueError):
                load(self.root, "nano")
            read.assert_not_called()
            self.records[-1][field] = True

    def test_no_traversal_links_duplicates_or_overlong_audio(self):
        (self.root / "link.wav").symlink_to(self.root / "clip-2.wav")
        for name in ("../clip.wav", "https://example.org/a.wav", "link.wav", "clip-2.wav"):
            self.records[0]["audio"] = name
            self.save()
            with self.assertRaises(ValueError):
                load(self.root, "nano")
        with wave.open(str(self.root / "long.wav"), "wb") as stream:
            stream.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            stream.writeframes(b"\x01\x00" * 320001)
        with self.assertRaises(ValueError):
            pcm16(self.root / "long.wav")

    def test_cleanup_uses_only_complete_english_pairs_and_never_opens_audio(self):
        self.records[0]["language"] = "de"
        self.records[1].pop("raw")
        self.save()
        with patch("training.lessons.pcm16") as read:
            rows = load(self.root, "s1-mini")
        read.assert_not_called()
        self.assertEqual(len(rows), 8)
        self.assertEqual((rows[0].source, rows[0].target), ("test clip 2", "Tess clip 2."))
        with self.assertRaises(ValueError):
            split(rows[:4])
        self.records[3]["raw"] = self.records[2]["raw"].upper()
        self.save()
        with self.assertRaises(ValueError):
            load(self.root, "s1-mini")

    def test_cleanup_masks_prompt_and_shifts_labels_once(self):
        tokenizer = Mock(eos_token_id=42)
        tokenizer.encode.side_effect = [[5, 6, 7], [8, 9]]
        ids, labels = s1_tokens(tokenizer, "raw", "answer")
        self.assertEqual(ids, [5, 6, 7, 8, 9])
        self.assertEqual(labels, [-100, -100, 8, 9, 42])
        call = tokenizer.apply_chat_template.call_args
        self.assertIs(call.kwargs["enable_thinking"], False)
        self.assertEqual(call.args[0][1]["content"], CONTROL + "\nraw")

    def test_optimizer_excludes_special_rows_and_limits_updates(self):
        samples = [Contrast(array("f", [0.6, 0.8]), 2, 0, -4)] * 100
        weights = fit(samples, {0})
        self.assertEqual(set(weights), {2})
        self.assertAlmostEqual(math.hypot(*weights[2]), MAX_NORM)
        self.assertLess(loss(samples, weights), loss(samples, {}))

    def test_strong_repeat_needs_three_independent_clusters_and_a_supported_winner(self):
        error = Contrast(array("f", [1, 0]), 1, 2, -15.0)
        rows = fit([error] * 6, {0})
        self.assertLess(error.adjusted(rows), 0)
        self.assertFalse(calibrate([[error] * 6], rows, {0}))
        groups = [[error] for _ in range(4)]
        gates = calibrate(groups, rows, {0})
        self.assertEqual(len(gates), 1)
        adapter = Adapter(rows, gates)
        self.assertGreater(error.adjusted(adapter), 0)
        unrelated = Contrast(array("f", [0, 1]), 1, 2, -15)
        different = Contrast(array("f", [1, 0]), 1, 3, -15)
        for sample in (unrelated, different):
            self.assertEqual(sample.adjusted(adapter), sample.adjusted(rows))
        correct = Contrast(array("f", [1, 0]), 2, 1, 4)
        self.assertFalse(calibrate(groups + [[correct]], rows, {0}))
        self.assertFalse(calibrate(groups, rows, {2}))

    def test_conditional_bias_round_trip_and_bounds(self):
        gate = dict(target=1, rivals=[2], center=[0, 1], threshold=0.9, gain=8)
        model = FixtureDecoder()
        path = self.root / "adapter.json"
        def write(candidate):
            path.write_text(json.dumps({**identity(model), "rows": {"1":[0,1]}, "gates":[candidate]}))
        write(gate)
        self.assertEqual(restore(model, path).gates[0].rivals, [2])
        for change in (dict(rivals=[]), dict(target=2), dict(center=[0,0]), dict(center=[0,math.nan]),
                       dict(threshold=0), dict(gain=MAX_GAIN+1), dict(rivals=[0]), dict(rivals=[1])):
            write({**gate, **change})
            with self.assertRaises(ValueError):
                restore(model, path)

    def test_rejects_quantized_or_wrong_weights_before_loading_runtime(self):
        (self.root / "model.gguf").write_bytes(b"GGUF")
        with self.assertRaises(ValueError):
            verify(self.root, "nano")
        (self.root / "model.safetensors").write_bytes(b"incorrect")
        with self.assertRaises(ValueError):
            verify(self.root, "s1-mini")

    def test_adapter_validation(self):
        model = FixtureDecoder()
        adapter = self.root / "adapter.json"
        for key, values in (("0", [1, 0]), ("3", [0, 1]), ("1", [1]), ("2", [1.5, 1]),
                            ("1", [math.nan, 0]), ("-1", [0, 0])):
            adapter.write_text(json.dumps({**identity(model), "rows": {key: values}}))
            with self.assertRaises(ValueError):
                restore(model, adapter)

    def test_check_command_never_loads_models_or_prints_lessons(self):
        for model in ("nano", "s1-mini"):
            output = io.StringIO()
            args = ["tune", "check", model, "--data", str(self.root)]
            with patch("sys.argv", args), patch("os.umask"), patch("training.tune.LocalModel") as loader:
                with redirect_stdout(output):
                    main()
            loader.assert_not_called()
            self.assertIn("8 training · 2 validation", output.getvalue())
            self.assertNotIn("sample-", output.getvalue())
            self.assertNotIn("test clip", output.getvalue())

    def test_evaluate_reloads_without_refitting_printing_examples_or_modifying_the_run(self):
        model = FixtureDecoder()
        train_rows, held = split(load(self.root, "nano"))
        run = self.root / "eval-run"
        train(model, train_rows, held, run)
        original = {p.name: p.read_bytes() for p in run.iterdir()}
        self.records = [record for record in self.records if record["id"] == held[0].id]
        self.save()
        fresh = FixtureDecoder()
        args = ["tune", "evaluate", "nano", "--base", str(self.root),
                "--adapter", str(run / "adapter.json"), "--data", str(self.root)]
        output = io.StringIO()
        with patch("sys.argv", args), patch("os.umask"), patch("training.tune.LocalModel", return_value=fresh):
            with redirect_stdout(output):
                main()
        report = json.loads(output.getvalue())
        self.assertEqual(report["validation"], 1)
        self.assertEqual(report["validation_base"]["word_errors"], 1)
        self.assertEqual(report["validation_adapted"]["word_errors"], 0)
        self.assertTrue(report["improved"])
        self.assertFalse(fresh.trained)
        self.assertNotIn("sample-", output.getvalue())
        self.assertEqual(original, {p.name: p.read_bytes() for p in run.iterdir()})
