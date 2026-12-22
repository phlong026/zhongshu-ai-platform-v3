"""Turn an independently pinned delivery-lite artifact into release_executor input."""
import argparse
import gzip
import hashlib
import json
import os
import stat
import sys
import tarfile
import tempfile
import zipfile
import zlib
from pathlib import Path, PurePosixPath


MIB = 1024 * 1024
MAX_ZIP = 512 * MIB
MAX_TAR = 256 * MIB
MAX_WEB_FILE = 32 * MIB
MAX_MEMBERS = 10000
LIMITS = {
    "platform.jar": 384 * MIB, "admin-web.tgz": 128 * MIB, "manifest.json": 8 * MIB,
    "acceptance.json": 2 * MIB, "release-pair-selection.json": MIB,
    "external-handover-evidence.json": MIB, "SHA256SUMS": 1024,
}
WEB = "web/admin/"


class Rejected(ValueError):
    """Only these fixed messages are safe to include in operational logs."""


def require(condition, message):
    if not condition:
        raise Rejected(message)


def hex_value(value, length=64):
    return isinstance(value, str) and len(value) == length and all(c in "0123456789abcdef" for c in value)


def make_spec(args):
    require(all(hex_value(value, 40) for value in (args.frontend, args.backend, args.tree, args.web_tree)),
            "Invalid Git commit or tree")
    require(all(hex_value(value) for value in (args.digest, args.old_jar, args.old_web)),
            "Invalid artifact or predecessor digest")
    require(0 < len(args.prefix) <= 64 and all(c in "abcdefghijklmnopqrstuvwxyz0123456789-" for c in args.prefix),
            "Invalid release prefix")
    fields = args.flyway.split("|")
    require(len(fields) == 3 and fields[0].isascii() and fields[0].isdigit() and
            fields[1] == "0" and hex_value(fields[2], 32), "Invalid Flyway state")
    return {
        "release_prefix": args.prefix, "flyway_signature": args.flyway,
        "expected_old": {"jar_sha256": args.old_jar, "web_index_sha256": args.old_web},
        "jar_checks": [], "web_markers": [], "app_routes": [],
    }


def copy_digest(source, maximum, destination=None):
    digest = hashlib.sha256()
    total = 0
    for chunk in iter(lambda: source.read(MIB), b""):
        total += len(chunk)
        require(total <= maximum, "Artifact exceeds size limit")
        digest.update(chunk)
        if destination is not None:
            destination.write(chunk)
    return digest.hexdigest()


def unique_fields(pairs):
    values = dict(pairs)
    require(len(values) == len(pairs), "Duplicate JSON field")
    return values


def evidence(bundle, args):
    def read(name):
        obj = json.loads(bundle.read(name), object_pairs_hook=unique_fields)
        require(isinstance(obj, dict), "Invalid CI document")
        return obj

    manifest = read("manifest.json")
    acceptance = read("acceptance.json")
    for record in (manifest, acceptance):
        require((record.get("frontendCommit"), record.get("backendCommit")) == (args.frontend, args.backend),
                "CI commit pair differs from approved commits")
    selection = read("release-pair-selection.json")
    coverage = read("external-handover-evidence.json")
    require(selection == acceptance.get("pairSelection") and hex_value(selection.get("executorCommit"), 40)
            and selection.get("frontendRef") in ("main", args.frontend)
            and selection.get("backendRef") in ("backend-main", args.backend), "Inconsistent pair selection")
    require(coverage == acceptance.get("externalHandover") and coverage.get("status") == "passed",
            "Missing external handover verification")
    require(all(acceptance.get(k) is True for k in ("postUpgradeRollback", "failedMigrationRestartedOriginal",
                                                   "restoredOldDataAndAPI", "incompatibleFinanceRollbackBlocked")),
            "Missing migration or recovery evidence")
    # SHA256SUMS describes the full offline tar, never the lite ZIP or its repacked Web archive.
    full = acceptance.get("packageSha256")
    require(hex_value(full) and bundle.read("SHA256SUMS") == (full + "  zhongshu-paired-release.tar.gz\n").encode(),
            "Inconsistent full-package checksum evidence")
    files = manifest.get("files")
    require(isinstance(files, dict) and all(hex_value(v) for v in files.values()) and "platform.jar" in files,
            "Invalid CI file inventory")
    return files


def unpack(zip_stream, stage, args):
    with zipfile.ZipFile(zip_stream) as bundle:
        entries = bundle.infolist()
        require(len(entries) == len(LIMITS) and set(bundle.namelist()) == set(LIMITS),
                "Unexpected, duplicate or missing ZIP entry")
        for item in entries:
            require(item.orig_filename == item.filename and not item.flag_bits & 1 and
                    stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG) and
                    not item.external_attr & 0x10 and item.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                    and 0 < item.file_size <= LIMITS[item.filename], "Invalid ZIP member type or size")
        files = evidence(bundle, args)
        hashes = {}
        for name in ("platform.jar", "admin-web.tgz"):
            with bundle.open(name) as src, (stage / name).open("xb") as dst:
                hashes[name] = copy_digest(src, LIMITS[name], dst)
            (stage / name).chmod(0o644)
    require(hashes["platform.jar"] == files["platform.jar"], "JAR checksum mismatch")
    require(zipfile.is_zipfile(stage / "platform.jar"), "Invalid JAR format")
    return files, hashes


def verify_web(stage, files):
    expected = {p[len(WEB):]: v for p, v in files.items() if p.startswith(WEB)}
    require({"index.html", "clone-upload.html"} <= expected.keys(), "Missing Web entry points")
    require(len(expected) <= MAX_MEMBERS and all(len(p) <= 1024 and p.count("/") < 32 for p in expected),
            "Excessive Web inventory or path depth")
    directories = {str(parent) for name in expected for parent in PurePosixPath(name).parents}
    require(not directories.intersection(expected), "Conflicting Web directories and files")
    seen = set()
    # Bound all decompressed bytes, including the headers hidden by tarfile, and check the gzip trailer.
    with tempfile.TemporaryFile(dir=stage) as raw:
        with gzip.open(stage / "admin-web.tgz", "rb") as src:
            copy_digest(src, MAX_TAR, raw)
        raw.seek(0)
        with tarfile.open(fileobj=raw, mode="r:") as archive:
            for item in archive:
                name = item.name.removeprefix("./")
                parts = PurePosixPath(name).parts
                require(name and not name.startswith("/") and "\\" not in name and ":" not in name and
                        name.isprintable() and name == str(PurePosixPath(name)) and ".." not in parts and
                        all(not p.startswith("._") and p != ".DS_Store" for p in parts), "Unsafe Web path")
                require(len(seen) < MAX_MEMBERS and name not in seen, "Duplicate or excessive Web members")
                seen.add(name)
                if item.isdir():
                    require(name in directories and item.size == 0, "Invalid Web directory")
                    continue
                require(item.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not item.issparse()
                        and name in expected and 0 <= item.size <= MAX_WEB_FILE, "Invalid Web file type, name or size")
                with archive.extractfile(item) as src:
                    require(copy_digest(src, MAX_WEB_FILE) == expected[name], "Web file checksum mismatch")
            raw.seek(archive.offset)
            require(all(not block.strip(b"\0") for block in iter(lambda: raw.read(MIB), b"")),
                    "Unexpected data following Web tar")
    require(expected.keys() <= seen, "Missing Web files")
    return expected


def prepare(args):
    spec = make_spec(args)
    output = args.output
    require(not os.path.lexists(output), "Output already exists")
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".cloud-prepare-") as private:
        stage = Path(private)
        # Authenticate one private snapshot before parsing ZIP headers. No later reads from the download path.
        with tempfile.TemporaryFile(dir=stage) as snapshot:
            with os.fdopen(os.open(args.zip, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as src:
                info = os.fstat(src.fileno())
                require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= MAX_ZIP, "Invalid delivery ZIP")
                require(copy_digest(src, MAX_ZIP, snapshot) == args.digest, "GitHub artifact checksum mismatch")
            snapshot.seek(0)
            files, hashes = unpack(snapshot, stage, args)
        web = verify_web(stage, files)
        manifest = {
            "commit": args.backend, "main_merge_commit": args.frontend, "tree": args.tree,
            "web_source_tree": args.web_tree, "jar_sha256": hashes["platform.jar"],
            "web_sha256": hashes["admin-web.tgz"], "web_index_sha256": web["index.html"],
            "web_probes": {},  # release_executor validates the assets referenced by both entry points.
        }
        for name, data in (("release-spec.json", spec), ("manifest.json", manifest)):
            path = stage / name
            path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")
            path.chmod(0o600)
        # Reserve a fresh name in the trusted releases directory, even if another run raced us.
        output.mkdir(mode=0o700)
        try:
            stage.chmod(0o755)
            os.replace(stage, output)
        except OSError:
            output.rmdir()
            raise
    return {"frontend": args.frontend, "backend": args.backend, "artifact_sha256": args.digest,
            "jar_sha256": manifest["jar_sha256"], "web_sha256": manifest["web_sha256"],
            "web_index_sha256": manifest["web_index_sha256"], "verified_web_files": len(web)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    for name in ("zip", "output", "digest", "frontend", "backend", "tree", "web-tree", "old-jar", "old-web",
                 "flyway", "prefix"):
        parser.add_argument("--" + name, required=True, type=Path if name in ("zip", "output") else str)
    print(json.dumps(prepare(parser.parse_args(argv)), sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Rejected as exc:
        sys.exit(str(exc))
    except (OSError, EOFError, ValueError, RuntimeError, OverflowError, tarfile.TarError, zipfile.BadZipFile, zlib.error) as exc:
        sys.exit("Could not prepare delivery: " + type(exc).__name__)
