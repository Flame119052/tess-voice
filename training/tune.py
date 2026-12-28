"""Run with python3 -m training.tune. See docs/fine-tuning.md."""

import argparse
import hashlib
import json
import math
import os
import re
import wave
from collections import Counter
from dataclasses import asdict
from pathlib import Path

from .head import (MAX_NORM, MAX_ROWS, MAX_GATES, MAX_GAIN, MIN_SIMILARITY,
                   Adapter, Gate, calibrate, fit, loss)
from .lessons import LANGUAGES, Lesson, load, pcm16, read_local, separate_controls, split, text
from .local import NAMES, SHA256, LocalModel

# A decoder's first token can also begin an unrelated word. For an adapter
# trained on repeated technical names, accept one complete learned name at
# a time. Never use scoring labels or validation transcripts to build this set.
TERM = re.compile(r"[\w]+(?:[./’'+:#-]+[\w]+)*")


def name_windows(value: str):
    words = list(TERM.finditer(value))
    for i, hit in enumerate(words):
        term = hit.group()
        if (len(term) > 128 or not any(c.isalpha() for c in term)
                or not re.search(r"[._:/+#\d-]|[a-z][A-Z]", term)):
            continue
        left = words[i - 1].group().casefold() if i else ""
        right = words[i + 1].group().casefold() if i + 1 < len(words) else ""
        key = "\0".join((left, term, right)).encode("utf-8")
        yield hit, hashlib.sha256(key).hexdigest()


def repeated_names(training: list[Lesson]) -> tuple[str, ...]:
    counts, windows = Counter(), set()
    for row in training:
        seen = set()
        for hit, key in name_windows(row.target):
            windows.add((hit.group(), key))
            seen.add(hit.group())
        counts.update(seen)
    return tuple(sorted(key for word, key in windows if counts[word] >= 3)[:128])


def protect_name(original: str, candidate: str, terms: tuple[str, ...]) -> str:
    if not terms or candidate == original:
        return candidate
    for hit, key in name_windows(candidate):
        if key not in terms:
            continue
        prefix, suffix = candidate[:hit.start()], candidate[hit.end():]
        if not original.startswith(prefix) or not original.endswith(suffix):
            continue
        replaced = original[len(prefix):len(original) - len(suffix)]
        if 1 <= len(TERM.findall(replaced)) <= 4 and len(replaced) <= 128:
            return candidate
    return original


def compare(model, source, language, weights: Adapter | None):
    if not weights:
        original = model.generate(source, language, None)
        return original, original
    if hasattr(model, "generate_pair"):
        original, candidate = model.generate_pair(source, language, weights)
    else:
        original = model.generate(source, language, None)
        candidate = model.generate(source, language, weights)
    return original, protect_name(original, candidate, weights.terms)


def word_errors(reference, prediction):
    row = list(range(len(prediction) + 1))
    for i, a in enumerate(reference, 1):
        prev, row = row, [i]
        for j, b in enumerate(prediction, 1):
            row.append(min(row[-1] + 1, prev[j] + 1, prev[j - 1] + (a != b)))
    return row[-1]


def score(lesson: Lesson, prediction: str) -> dict:
    def words(value):
        return re.findall(r"[^\W_]+", value.casefold())

    reference = words(lesson.target)
    identifiers = errors = 0
    for term in lesson.identifiers:
        pattern = re.compile(r"(?<!\w)" + re.escape(term) + r"(?!\w)")
        expected = len(pattern.findall(lesson.target))
        identifiers += expected
        errors += abs(expected - len(pattern.findall(prediction)))
    return dict(words=len(reference), word_errors=word_errors(reference, words(prediction)),
                identifiers=identifiers, identifier_errors=errors,
                strict_word_errors=word_errors(lesson.target.split(), prediction.split()),
                inexact_lines=int(lesson.target != prediction))


def evaluate(model, held: list[Lesson], weights: Adapter | None):
    before, after = Counter(), Counter()
    safe = True
    for row in held:
        # Neither decoding call receives the reference, identifiers or lesson ID.
        original, candidate = compare(model, row.source, row.language, weights)
        a, b = score(row, original), score(row, candidate)
        if not candidate or any(b[k] > a[k] for k in a):
            safe = False
        before.update(a)
        after.update(b)
    return before, after, safe and before != after


def assess(model, rows: list[Lesson], weights: Adapter | None, controls: list[Lesson] | None):
    """Compare complete reviewed utterances without updating weights or retaining their text."""
    if not rows:
        raise ValueError("Provide at least one reviewed evaluation example.")
    if controls is not None:
        separate_controls(rows, controls)
    before, after, improved = evaluate(model, rows, weights)
    changed = 0
    for row in controls or ():
        baseline, adapted = compare(model, row.source, row.language, weights)
        changed += int(baseline != adapted)
    return {
        "validation": len(rows), "validation_base": before, "validation_adapted": after,
        "controls": len(controls or ()), "controls_changed": changed,
        "improved": improved and changed == 0,
    }


def identity(model):
    return {"format": "tess-output-head-v3", "model": NAMES[model.kind], "sha256": SHA256[model.kind]}


def restore(model, path: Path) -> Adapter:
    saved = json.loads(read_local(path, 5_000_000))
    if not isinstance(saved, dict) or any(saved.get(k) != v for k, v in identity(model).items()):
        raise ValueError("Adapter format or base model mismatch.")
    rows = saved.get("rows")
    if not isinstance(rows, dict) or not 1 <= len(rows) <= MAX_ROWS:
        raise ValueError("Invalid adapter row count.")
    weights = {}
    for key, row in rows.items():
        if not re.fullmatch(r"0|[1-9][0-9]{0,5}", key):
            raise ValueError("Invalid token ID.")
        token = int(key)
        if (token in model.special or token >= model.output.out_features
                or not isinstance(row, list) or len(row) != model.output.in_features
                or any(type(v) not in (int, float) or not -MAX_NORM <= v <= MAX_NORM for v in row)
                or math.hypot(*row) > MAX_NORM + 1e-6):
            raise ValueError("Invalid adapter row.")
        weights[token] = row
    active = saved.get("gates", [])
    if not isinstance(active, list) or len(active) > MAX_GATES:
        raise ValueError("Invalid conditional bias count.")
    gates = []
    seen = set()
    for fields in active:
        if not isinstance(fields, dict) or set(fields) != {"target","rivals","center","threshold","gain"}:
            raise ValueError("Invalid conditional bias.")
        gate = Gate(**fields)
        if (type(gate.target) is not int or gate.target not in weights or gate.target in seen
                or not isinstance(gate.rivals, list) or not 1 <= len(gate.rivals) <= 32
                or any(type(t) is not int or not 0 <= t < model.output.out_features
                       or t == gate.target or t in model.special for t in gate.rivals)
                or not isinstance(gate.center, list) or len(gate.center) != model.output.in_features
                or any(type(v) not in (int, float) or not -1 <= v <= 1 for v in gate.center)
                or abs(math.hypot(*gate.center) - 1) > 1e-5
                or type(gate.threshold) not in (int, float) or not MIN_SIMILARITY <= gate.threshold <= 1
                or type(gate.gain) not in (int, float) or not 0 < gate.gain <= MAX_GAIN):
            raise ValueError("Invalid conditional bias.")
        seen.add(gate.target)
        gates.append(gate)
    terms = saved.get("terms", [])
    if (not isinstance(terms, list) or len(terms) > 128
            or any(not isinstance(t, str) or not re.fullmatch(r"[a-f0-9]{64}", t) for t in terms)):
        raise ValueError("Invalid name constraints.")
    return Adapter(weights, gates, tuple(terms))


def train(model, training: list[Lesson], held: list[Lesson], out: Path,
          controls: list[Lesson] | None = None) -> dict:
    if controls is not None:
        separate_controls(training + held, controls)
    groups = [model.contrasts(row) for row in training]
    samples = [s for group in groups for s in group]
    rows = fit(samples, model.special)
    gates = calibrate(groups, rows, model.special)
    adapter = Adapter(rows, gates, repeated_names(training))
    initial, final = loss(samples, {}), loss(samples, adapter)
    assessment = assess(model, held, adapter if rows else None, controls)
    accepted = bool(rows) and assessment["improved"] and final < initial
    report = {
        **identity(model), "training": len(training), **assessment,
        "parameters": sum(map(len, rows.values())) + sum(len(g.center)+2 for g in gates),
        "conditional_biases": len(gates), "name_contexts": len(adapter.terms),
        "training_pair_loss": {"base": initial, "adapted": final},
        "accepted": accepted,
    }
    out.mkdir(mode=0o700)
    with (out / "report.json").open("x") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
    if accepted:
        with (out / "adapter.json").open("x") as stream:
            json.dump({**identity(model), "rows": rows, "gates": [asdict(g) for g in gates],
                       "terms": adapter.terms},
                      stream, allow_nan=False)
    return report


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description="Local output adapters for " + " and ".join(NAMES.values()))
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("self-test", help="run generated checks without downloading or loading a model")
    for name in ("check", "train", "evaluate", "predict"):
        command = commands.add_parser(name)
        command.add_argument("model", choices=NAMES)
        if name != "predict":
            command.add_argument("--data", type=Path, required=True, help="directory containing lessons.jsonl")
            command.add_argument("--controls", type=Path, help="independent reviewed export whose base output must stay unchanged")
        if name != "check":
            command.add_argument("--base", type=Path, required=True, help="local Transformers snapshot")
        if name == "train":
            command.add_argument("--out", type=Path, required=True, help="new run directory")
        if name == "evaluate":
            command.add_argument("--adapter", type=Path, required=True, help="approved adapter.json")
        if name == "predict":
            command.add_argument("--input", type=Path, required=True, help="PCM16 WAV or UTF-8 raw transcript")
            command.add_argument("--adapter", type=Path, help="adapter.json, omit for the base model")
            command.add_argument("--language", choices=LANGUAGES, default="en")
    args = parser.parse_args()
    if args.action == "self-test":
        import unittest
        unittest.main(module="training.test_tune", argv=["training"])
        return
    if args.action == "predict":
        if args.model == "nano":
            source = pcm16(args.input)
        else:
            if args.language != "en":
                parser.error("S1-mini by Superwhisper supports English only.")
            source = text(read_local(args.input, 8192).decode("utf-8"))
        model = LocalModel(args.base, args.model)
        weights = restore(model, args.adapter) if args.adapter else None
        if weights and weights.terms:
            print(compare(model, source, args.language, weights)[1])
        else:
            print(model.generate(source, args.language, weights))
        return
    records = load(args.data, args.model)
    controls = None
    if args.controls:
        controls = separate_controls(records, load(args.controls, args.model))
    if args.action == "evaluate":
        if not records:
            parser.error("Provide at least one eligible example for evaluation.")
        model = LocalModel(args.base, args.model)
        adapter = restore(model, args.adapter)
        print(json.dumps({**identity(model), **assess(model, records, adapter, controls)}, indent=2))
        return
    training, held = split(records)
    if args.action == "check":
        print(f"{NAMES[args.model]} · {len(training)} training · {len(held)} validation · {len(controls or ())} controls")
        return
    if args.out.exists() or not args.out.parent.is_dir():
        parser.error("Use a new run directory under an existing private parent.")
    report = train(LocalModel(args.base, args.model), training, held, args.out, controls)
    print(json.dumps(report, indent=2))
    if not report["accepted"]:
        print("Kept the base model. The adapter did not pass validation.")


def cli():
    try:
        main()
    except ImportError:
        raise SystemExit("Install the optional local dependencies in training/requirements.txt.") from None
    except (OSError, EOFError, wave.Error, UnicodeError, json.JSONDecodeError):
        raise SystemExit("Check local file access, lessons.jsonl, WAV format and output location.") from None
    except ValueError as exc:
        raise SystemExit(str(exc)) from None


if __name__ == "__main__":
    cli()
