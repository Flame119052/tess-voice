"""Read a deliberately exported, reviewed lesson set. No access to app history."""

import hashlib
import io
import json
import re
import wave
from dataclasses import dataclass
from pathlib import Path


LANGUAGES = "ar de el en es fr it ja ko nl pl pt vi zh".split()


@dataclass(frozen=True)
class Lesson:
    id: str
    language: str
    source: bytes | str  # PCM16 for Nano, raw English ASR text for S1-mini
    target: str
    identifiers: tuple[str, ...]


def read_local(path: Path, limit: int) -> bytes:
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError("Expected a bounded, regular local file without symlinks.")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("File exceeds the size limit.")
    return data


def pcm16(path: Path) -> bytes:
    with wave.open(io.BytesIO(read_local(path, 700_000))) as audio:
        n = audio.getnframes()
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, 16000):
            raise ValueError("Use 16 kHz mono PCM16 WAV files.")
        if not 1600 <= n <= 320_000:
            raise ValueError("Each clip must last 0.1 to 20 seconds.")
        samples = audio.readframes(n)
        if len(samples) != 2 * n or not any(samples):
            raise ValueError("A clip is truncated or silent.")
        return samples


def text(value: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 2048:
        raise ValueError("Expected a nonempty string up to 2048 characters.")
    if any(token in value for token in ("<|", "<think>", "</think>", "\0")):
        raise ValueError("Remove model control tokens from lesson text.")
    return value.strip()


def source_key(source: bytes | str):
    if isinstance(source, bytes):
        return hashlib.sha256(source).digest()
    return " ".join(source.casefold().split())


def load(data: Path, model: str) -> list[Lesson]:
    records = read_local(data / "lessons.jsonl", 512_000).decode("utf-8").splitlines()
    if not 1 <= len(records) <= 32:
        raise ValueError("Use one to 32 records per export.")
    rows = [json.loads(line) for line in records]
    ids = set()
    for row in rows:
        if not isinstance(row, dict) or row.get("consent") is not True or row.get("reviewed") is not True:
            raise ValueError("Every record needs explicit consent and review before any clip is read.")
        key = text(row.get("id"))
        if key in ids or row.get("language") not in LANGUAGES:
            raise ValueError("Provide unique IDs and a supported language for every record.")
        ids.add(key)

    unique = {}
    for row in rows:
        if model == "nano":
            name = row.get("audio")
            if not name and not row.get("transcript"):
                continue
            if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.wav", name):
                raise ValueError("Audio must name a WAV in the export directory.")
            target = text(row.get("transcript"))
            source = pcm16(data / name)
        else:
            if row["language"] != "en" or not row.get("raw") or not row.get("corrected"):
                continue
            source, target = text(row["raw"]), text(row["corrected"])
        identity = source_key(source)
        terms = row.get("identifiers", [])
        if not isinstance(terms, list) or len(terms) > 32:
            raise ValueError("Expected an array of up to 32 identifiers.")
        terms = tuple(dict.fromkeys(text(term) for term in terms))
        if identity in unique:
            raise ValueError("Duplicate PCM audio or cleanup input. Keep one lesson per distinct input.")
        unique[identity] = Lesson(row["id"].strip(), row["language"], source, target, terms)
    return list(unique.values())


def separate_controls(records: list[Lesson], controls: list[Lesson]) -> list[Lesson]:
    if not controls:
        raise ValueError("The control set needs at least one applicable example.")
    inputs = {source_key(row.source) for row in records}
    if any(source_key(row.source) in inputs for row in controls):
        raise ValueError("Keep the control inputs separate from training and validation.")
    return controls


def split(rows: list[Lesson]) -> tuple[list[Lesson], list[Lesson]]:
    if len(rows) < 5:
        raise ValueError("Need at least five distinct applicable lessons. Aim for ten.")
    ordered = sorted(rows, key=lambda row: hashlib.sha256(row.id.encode()).digest())
    held = max(1, round(len(rows) / 5))
    return ordered[held:], ordered[:held]
