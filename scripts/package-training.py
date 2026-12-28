"""Build and smoke-test the optional offline trainer with the Python standard library."""

import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
# Never recurse through a directory which may contain a private export, a
# virtual environment, a local checkpoint or the result of a training run.
FILES = (
    "training/__init__.py", "training/__main__.py", "training/head.py",
    "training/lessons.py", "training/local.py", "training/requirements.txt",
    "training/test_tune.py", "training/tune.py", "scripts/synthetic-lessons.py",
    "docs/fine-tuning.md", "docs/learning.md",
    "assets/notices/S1-mini/LICENSE", "assets/notices/S1-mini/NOTICE",
)


def build():
    dest = ROOT / "release" / "tess-voice-training.zip"
    dest.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as stage:
        archive = Path(stage) / dest.name
        with ZipFile(archive, "w") as package:
            for name in (*FILES, "__main__.py"):
                source = ROOT / ("training/__main__.py" if name == "__main__.py" else name)
                if source.is_symlink() or not source.is_file():
                    raise ValueError(f"Expected a regular source file at {source}")
                member = ZipInfo(name)
                member.create_system = 3
                member.external_attr = 0o100644 << 16
                package.writestr(member, source.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
        # Isolated mode keeps the checkout and user packages off sys.path.
        subprocess.run([sys.executable, "-IB", str(archive), "self-test"], cwd=stage, check=True)
        archive.replace(dest)
    print(f"{dest} ({dest.stat().st_size:,} bytes)")


if __name__ == "__main__":
    build()
