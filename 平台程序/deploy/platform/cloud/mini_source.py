"""Build a fresh WeChat project from the approved inventory and verified source bytes."""
import gzip
import hashlib
import json
import logging
import os
from pathlib import Path, PurePosixPath
import stat
import tarfile
import tempfile
import zipfile

from prepare import hex_value as valid_hex, require


MIB = 1024 * 1024
MAX_SOURCE = 256 * MIB
MAX_TAR = 512 * MIB
MAX_MEMBERS = 30000
MAX_FILE = 16 * MIB
MAX_PROJECT = 64 * MIB
MAX_MANIFEST = 8 * MIB
PROJECT = "wechat-project/"


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "Duplicate CI manifest field")
    return result


def safe_path(name):
    require(0 < len(name) <= 1024 and name.count("/") < 32 and name.isprintable()
            and "\\" not in name and ":" not in name and not any(p in ("", ".", "..") for p in name.split("/")),
            "Unsafe archive path")


def inventory(lite, frontend):
    # The caller has already authenticated this immutable ZIP against the approved artifact digest.
    require(valid_hex(frontend, 40) and stat.S_ISREG(lite.lstat().st_mode), "Invalid WeChat candidate")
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
    require(not os.path.lexists(output), "WeChat destination exists")
    require(stat.S_ISREG(archive.lstat().st_mode) and 0 < archive.stat().st_size <= MAX_SOURCE,
            "Invalid source artifact")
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


def cached_files(cache, expected):
    """The private cache holds one generation of content, never paths or upload authority."""
    if not os.path.lexists(cache):
        return {}
    info = cache.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_size <= MAX_PROJECT + 8 * MIB, "Invalid WeChat cache")
    found = {}
    total = 0
    damaged = False
    try:
        with zipfile.ZipFile(cache) as bundle:
            require(len(bundle.infolist()) <= MAX_MEMBERS, "Excessive WeChat cache entries")
            for digest in set(expected.values()):
                entry = bundle.NameToInfo.get(digest)
                if not entry:
                    continue
                if (entry.compress_type != zipfile.ZIP_STORED or entry.flag_bits & 1
                        or not 0 <= entry.file_size == entry.compress_size <= MAX_FILE):
                    damaged = True
                    continue
                total += entry.file_size
                require(total <= MAX_PROJECT, "Excessive WeChat cache data")
                try:
                    data = bundle.read(entry)
                except zipfile.BadZipFile:
                    damaged = True
                    continue  # A damaged member costs one blob, not a new archive.
                if hashlib.sha256(data).hexdigest() == digest:
                    found[digest] = data
                else:
                    damaged = True
    except zipfile.BadZipFile:
        logging.getLogger(__name__).warning("wechat_cache_unreadable")
        return {}  # An unreadable directory needs a new project-only seed.
    if damaged:
        logging.getLogger(__name__).warning("wechat_cache_member_invalid")
    return found


def project_tree(api, frontend, expected):
    tree = api.get("git/trees/" + frontend + "?recursive=1")
    require(tree.get("truncated") is False, "Incomplete WeChat tree")
    blobs = {}
    total = 0
    for item in tree["tree"]:
        name = item["path"]
        if item["type"] == "tree" or not (name.startswith("miniprogram/") or name == "project.config.json"):
            continue
        size = item.get("size")
        require(name in expected and name not in blobs and item["type"] == "blob" and item["mode"] == "100644"
                and valid_hex(item.get("sha"), 40) and type(size) is int and 0 <= size <= MAX_FILE,
                "Invalid WeChat tree entry")
        total += size
        require(total <= MAX_PROJECT, "Excessive WeChat project")
        blobs[name] = (item["sha"], size)
    require(blobs.keys() == expected.keys(), "WeChat tree differs from the approved inventory")
    return blobs


def assemble(api, source, lite, frontend, cache, output):
    """Use the scoped artifact only to bootstrap. A warm project needs just its missing blobs."""
    require(not os.path.lexists(output), "WeChat destination exists")
    expected = inventory(lite, frontend)
    contents = cached_files(cache, expected)
    reused = sum(digest in contents for digest in expected.values())
    if contents:
        blobs = project_tree(api, frontend, expected)
        downloaded = 0
        for name, digest in expected.items():
            sha, size = blobs[name]
            if digest not in contents:
                data = api.blob(sha, size)
                require(hashlib.sha256(data).hexdigest() == digest, "WeChat blob differs from the accepted file")
                contents[digest] = data
                downloaded += len(data)
            require(len(contents[digest]) == size, "WeChat blob length differs from tree")
        transport = "cache" if reused == len(expected) else "incremental"
        output.mkdir(mode=0o700)
        for name, digest in expected.items():
            target = output / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as handle:
                handle.write(contents[digest])
    else:
        wrapper = output.parent / "wechat-source.zip"
        archive = output.parent / "project.tar.gz"
        api.download(source, wrapper)
        unwrap(wrapper, archive)
        extract(archive, lite, frontend, output)
        transport, downloaded = "archive", source["size"]

    # The per-request workspace is private, on the same filesystem and removed on failure.
    staged = output.parent / "next-cache.zip"
    with zipfile.ZipFile(staged, "x") as bundle:
        for name, digest in expected.items():
            if digest not in bundle.NameToInfo:
                bundle.write(output / name, digest)
    os.replace(staged, cache)
    return dict(files=len(expected), source_transport=transport, source_bytes=downloaded, source_reused=reused)
