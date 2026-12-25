"""Index exact JAR bytes and reproducible Web members for a single CI artifact."""
import gzip
import hashlib
import io
import json
import os
import shutil
import struct
import sys
import tarfile
import zipfile
from pathlib import Path

EVIDENCE = ("manifest.json", "acceptance.json", "release-pair-selection.json",
            "external-handover-evidence.json", "SHA256SUMS")
MAX_RECORDS = 32768
MAX_INDEX = 4 * 1024**2


def jar_boundaries(stream):
    # Preserve headers, descriptors, compressed data and central directories verbatim.
    # No file name from either archive is ever used as a filesystem path.
    size = stream.seek(0, os.SEEK_END)
    with zipfile.ZipFile(stream) as outer:
        cuts = {0, size, outer.start_dir}
        for item in outer.infolist():
            cuts.add(item.header_offset)
            if (item.compress_type == zipfile.ZIP_STORED and 0 < item.file_size <= 12 * 1024**2
                    and item.filename.startswith(("BOOT-INF/lib/yudao", "BOOT-INF/lib/zhongshu"))
                    and item.filename.endswith(".jar")):
                # Only one level of bounded, uncompressed first-party modules is indexed.
                stream.seek(item.header_offset)
                header = stream.read(30)
                start = item.header_offset + 30 + sum(struct.unpack_from("<HH", header, 26))
                if item.compress_size != item.file_size or start + item.file_size > outer.start_dir:
                    raise ValueError("Invalid nested JAR length")
                with zipfile.ZipFile(io.BytesIO(outer.read(item))) as module:
                    cuts.add(start + module.start_dir)
                    cuts.update(start + entry.header_offset for entry in module.infolist())
            if len(cuts) > MAX_RECORDS + 1:
                raise ValueError("Too many JAR records")
    if min(cuts) != 0 or max(cuts) != size:
        raise ValueError("Invalid JAR offset")
    return sorted(cuts)


def record_digest(stream, length, destination=None):
    digest = hashlib.sha256()
    while length:
        data = stream.read(min(1024**2, length))
        if not data:
            raise ValueError("Truncated JAR record")
        digest.update(data)
        if destination is not None:
            destination.write(data)
        length -= len(data)
    return digest.hexdigest()


def jar_records(stream):
    cuts = jar_boundaries(stream)
    stream.seek(0)
    return [[b-a, record_digest(stream, b-a)] for a, b in zip(cuts, cuts[1:])]


def compressed(*blocks):
    output = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0, compresslevel=6) as stream:
        for data in blocks:
            stream.write(data)
    return output.getvalue()


def web_member(name: str, data: bytes) -> bytes:
    # Do not include build-host timestamps, permissions, ownership or directory entries.
    header = tarfile.TarInfo(name)
    header.mode = 0o644
    header.size = len(data)
    return compressed(header.tobuf(format=tarfile.PAX_FORMAT, encoding="utf-8"), data, bytes(-len(data) % 512))


def pack_web(web, target, files):
    expected = {key.removeprefix("web/admin/"): digest for key, digest in files.items()
                if key.startswith("web/admin/")}
    if web.is_symlink() or web.parent.is_symlink() or not {"index.html", "clone-upload.html"} <= expected.keys():
        raise ValueError("Missing Web entry points or unsafe Web root")
    paths = {}
    for path in web.rglob("*"):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError("Unexpected Web file type")
        if path.is_file():
            paths[path.relative_to(web).as_posix()] = path
    if paths.keys() != expected.keys():
        raise ValueError("Web inventory differs from the accepted package")
    rows = []
    with target.open("xb") as stream:
        for name in sorted(paths):
            if paths[name].stat().st_size > 32 * 1024**2:
                raise ValueError("Web file exceeds deployment limit")
            data = paths[name].read_bytes()
            if hashlib.sha256(data).hexdigest() != expected[name]:
                raise ValueError("Web file differs from the accepted package")
            member = web_member(name, data)
            stream.write(member)
            rows.append([name, len(data), len(member), hashlib.sha256(member).hexdigest()])
        stream.write(compressed(bytes(1024)))
    return rows


def main(mode):
    root = Path(os.environ["RUNNER_TEMP"])
    lite = root / "delivery-lite"
    rows = root / "delivery-web-members.json"
    if mode == "pack":
        files = json.loads((lite / "manifest.json").read_bytes())["files"]
        with (lite / "platform.jar").open("rb") as jar:
            if hashlib.file_digest(jar, "sha256").hexdigest() != files["platform.jar"]:
                raise ValueError("JAR differs from the accepted package")
        web = pack_web(lite / "web/admin", lite / "admin-web.tgz", files)
        rows.write_text(json.dumps(web), encoding="utf-8")
    elif mode == "bind":
        number = os.environ["LITE_ID"]
        digest = os.environ["LITE_DIGEST"].removeprefix("sha256:")
        if not (number.isascii() and number.isdigit() and int(number) > 0
                and len(digest) == 64 and all(c in "0123456789abcdef" for c in digest)):
            raise ValueError("Missing or invalid delivery-lite upload receipt")
        index = root / "delivery-index"
        index.mkdir()
        for name in EVIDENCE:
            shutil.copyfile(lite / name, index / name)
        with (lite / "platform.jar").open("rb") as jar:
            info = {"schema": 2, "artifact_id": int(number), "artifact_digest": digest,
                    "jar_size": os.fstat(jar.fileno()).st_size, "jar_records": jar_records(jar),
                    "web": json.loads(rows.read_bytes())}
        payload = json.dumps(info, separators=(",", ":")).encode("utf-8")
        if len(payload) > MAX_INDEX:
            raise ValueError("Module index exceeds deployment limit")
        (index / "modules.json").write_bytes(payload)
    else:
        raise ValueError("Expected pack or bind")


if __name__ == "__main__":
    main(sys.argv[1])
