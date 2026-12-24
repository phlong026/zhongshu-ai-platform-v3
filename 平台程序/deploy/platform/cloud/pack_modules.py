"""Produce a standard tar.gz with independently reproducible members and a bound CI index."""
import gzip
import hashlib
import io
import json
import os
import shutil
import sys
import tarfile
from pathlib import Path

EVIDENCE = ("manifest.json", "acceptance.json", "release-pair-selection.json",
            "external-handover-evidence.json", "SHA256SUMS")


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
        info = {"schema": 1, "artifact_id": int(number), "artifact_digest": digest,
                "jar_size": (lite / "platform.jar").stat().st_size, "web": json.loads(rows.read_bytes())}
        (index / "modules.json").write_text(json.dumps(info, separators=(",", ":")), encoding="utf-8")
    else:
        raise ValueError("Expected pack or bind")


if __name__ == "__main__":
    main(sys.argv[1])
