"""Copy only manifest-pinned WeChat files from an archive of the frozen GitHub commit."""
import gzip
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import stat
import tarfile
import tempfile
import zipfile


MIB = 1024 * 1024
MAX_SOURCE = 256 * MIB
MAX_TAR = 512 * MIB
MAX_MEMBERS = 30000
MAX_FILE = 16 * MIB
MAX_PROJECT = 64 * MIB
MAX_MANIFEST = 8 * MIB
PROJECT = "wechat-project/"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "Duplicate CI manifest field")
    return result


def valid_hex(value, length):
    return isinstance(value, str) and len(value) == length and all(c in "0123456789abcdef" for c in value)


def safe_path(name):
    require(0 < len(name) <= 1024 and name.count("/") < 32 and name.isprintable()
            and "\\" not in name and ":" not in name and not any(p in ("", ".", "..") for p in name.split("/")),
            "Unsafe archive path")


def inventory(lite, frontend):
    # The caller has already authenticated this immutable ZIP against the approved artifact digest.
    with zipfile.ZipFile(lite) as bundle:
        entries = [i for i in bundle.infolist() if i.filename == "manifest.json"]
        require(len(entries) == 1 and entries[0].orig_filename == "manifest.json"
                and stat.S_IFMT(entries[0].external_attr >> 16) in (0, stat.S_IFREG)
                and 0 < entries[0].file_size <= MAX_MANIFEST, "Invalid CI manifest entry")
        ci = json.loads(bundle.read(entries[0]), object_pairs_hook=unique)
    require(isinstance(ci, dict) and ci.get("frontendCommit") == frontend
            and isinstance(ci.get("files"), dict), "Unapproved frontend commit or missing inventory")
    files = {}
    for path, digest in ci["files"].items():
        if path.startswith(PROJECT):
            name = path[len(PROJECT):]
            safe_path(name)
            require((name == "project.config.json" or name.startswith("miniprogram/"))
                    and valid_hex(digest, 64), "Invalid WeChat inventory entry")
            files[name] = digest
    require({"project.config.json", "miniprogram/app.json", "miniprogram/config/env.js"} <= files.keys()
            and len(files) <= MAX_MEMBERS, "Incomplete or excessive WeChat inventory")
    return files


def copy_project(raw, frontend, expected, stage):
    root = "zhongshu-ai-platform-v3-" + frontend
    directories = {str(p) for name in expected for p in PurePosixPath(name).parents}
    seen = set()
    copied = set()
    total = 0
    with tarfile.open(fileobj=raw, mode="r:") as source:
        for item in source:
            safe_path(item.name)
            prefix, _, name = item.name.partition("/")
            require(prefix == root and name not in seen and len(seen) < MAX_MEMBERS,
                    "Incorrect source prefix, duplicate or excessive members")
            seen.add(name)
            if item.isdir():
                require(item.size == 0 and (not name.startswith("miniprogram/") or name in directories)
                        and name not in expected, "Unexpected source directory")
                continue
            require(item.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not item.issparse()
                    and item.size >= 0 and name and name != "miniprogram", "Unsafe source member")
            if not name.startswith("miniprogram/") and name != "project.config.json":
                continue
            total += item.size
            require(name in expected and item.size <= MAX_FILE and total <= MAX_PROJECT,
                    "Undeclared or excessive WeChat file")
            with source.extractfile(item) as stream:
                data = stream.read()
            require(len(data) == item.size and hashlib.sha256(data).hexdigest() == expected[name],
                    "WeChat source differs from the accepted file")
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open("xb") as handle:
                handle.write(data)
            dest.chmod(0o600)
            copied.add(name)
        raw.seek(source.offset)
        require(all(not block.strip(b"\0") for block in iter(lambda: raw.read(MIB), b"")),
                "Unexpected data following source tar")
    require(copied == expected.keys(), "Missing verified WeChat files")
    return len(copied)


def unwrap(wrapper: Path, output: Path):
    """Read one fixed filename, without interpreting paths or permissions from the ZIP."""
    with zipfile.ZipFile(wrapper) as bundle:
        entries = bundle.infolist()
        require(len(entries) == 1, "Unexpected source artifact contents")
        item = entries[0]
        require(item.orig_filename == "wechat-source.tar.gz" and 0 < item.file_size <= 80 * MIB
                and stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG),
                "Invalid source archive entry")
        with bundle.open(item) as source, output.open("xb") as target:
            while block := source.read(MIB):
                require(target.tell() + len(block) <= item.file_size, "Excessive source archive")
                target.write(block)
            require(target.tell() == item.file_size, "Incomplete source archive")


def extract(archive: Path, lite: Path, frontend: str, output: Path) -> int:
    """Validate from a private download area and publish into a fresh child of a trusted directory."""
    require(valid_hex(frontend, 40), "Expected full frontend SHA")
    require(not os.path.lexists(output), "WeChat destination exists")
    require(stat.S_ISREG(archive.lstat().st_mode) and 0 < archive.stat().st_size <= MAX_SOURCE
            and stat.S_ISREG(lite.lstat().st_mode), "Invalid source or delivery artifact")
    expected = inventory(lite, frontend)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".verify-mini-") as directory:
        stage = Path(directory)
        # Bound all tar headers and payloads, including unrelated files. Check gzip CRC before copying.
        with tempfile.TemporaryFile(dir=stage) as raw:
            with gzip.open(archive, "rb") as compressed:
                for chunk in iter(lambda: compressed.read(MIB), b""):
                    require(raw.tell() + len(chunk) <= MAX_TAR, "Source archive exceeds the expansion limit")
                    raw.write(chunk)
            raw.seek(0)
            count = copy_project(raw, frontend, expected, stage)
        output.mkdir(mode=0o700)
        try:
            os.replace(stage, output)
        except OSError:
            output.rmdir()
            raise
    return count
