"""Make ten private, generated examples for the offline training smoke test."""
import argparse
import json
import os
import subprocess
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="a new, empty output directory")
    parser.add_argument("--set", choices=["guided", "varied", "controls", "probe", "probe-controls"], default="guided")
    args = parser.parse_args()
    folder = args.directory
    os.umask(0o077)
    folder.mkdir(mode=0o700)
    verbs = (["Open", "Go open", "Now open", "Then open", "First open",
              "Update", "Go update", "Now update", "Then update", "First update"]
             if args.set == "guided" else
             ["Open", "Use", "Check", "Restart", "Update", "Select", "Inspect", "Try", "Show", "Visit"])
    inputs = [(f"{verb} Tess one.", f"{verb} test one.", f"{verb} tess-1.") for verb in verbs]
    if args.set == "controls":
        inputs = [(phrase, phrase, phrase) for phrase in
                  ["Please test one of the files.", "Please run test one.",
                   "Keep the original wording.", "Please select one."]]
    if args.set == "probe":
        inputs = [(phrase.replace("test one","Tess one"), phrase, phrase.replace("test one","tess-1"))
                  for phrase in ["We need to open test one.", "I can update test one."]]
    if args.set == "probe-controls":
        inputs = [(phrase, phrase, phrase) for phrase in
                  ["Go to test one.", "We need to run test one.", "Open test one of the files.",
                   "Do not change test one.", "Update test two.", "Open my calendar."]]
    examples = []
    for n, (spoken, raw, target) in enumerate(inputs, 1):
        output = folder / f"clip-{n:02}.wav"
        subprocess.run(
            ["ffmpeg", "-v", "error", "-n", "-threads", "1", "-filter_threads", "1",
             "-f", "lavfi", "-i", f"flite=text='{spoken}':voice=slt", "-ar", "16000",
             "-ac", "1", "-c:a", "pcm_s16le", str(output)],
            check=True,
        )
        # These flags apply only to the generated fixture and its fixed label.
        examples.append({
            "id": output.stem, "audio": output.name, "language": "en", "consent": True,
            "reviewed": True, "transcript": target, "raw": raw,
            "corrected": target, "identifiers": ["tess-1"],
        })
    (folder / "lessons.jsonl").write_text(
        "".join(json.dumps(item) + "\n" for item in examples), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
