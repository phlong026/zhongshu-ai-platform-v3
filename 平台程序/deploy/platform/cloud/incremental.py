"""Reconstruct the approved delivery-lite ZIP without ever patching the live release."""
import hashlib
import io
import json
import os
import stat
import zipfile
from argparse import Namespace
from pathlib import PurePosixPath

import pack_modules
import prepare
import trust
from github_source import need


def inventory(index, pkg):
    limits = {name: prepare.LIMITS[name] for name in pack_modules.EVIDENCE}
    limits["modules.json"] = pack_modules.MAX_INDEX
    with zipfile.ZipFile(index) as bundle:
        need(len(bundle.infolist()) == len(limits) and set(bundle.namelist()) == limits.keys(),
             "invalid_index_members")
        for item in bundle.infolist():
            need(item.orig_filename == item.filename and 0 < item.file_size <= limits[item.filename]
                 and stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG)
                 and not item.flag_bits & 1 and not item.external_attr & 0x10, "invalid_index_entry")
        files = prepare.evidence(bundle, Namespace(**pkg))
        info = json.loads(bundle.read("modules.json"), object_pairs_hook=prepare.unique_fields)
        docs = {name: bundle.read(name) for name in pack_modules.EVIDENCE}
    need(isinstance(info, dict) and type(info.get("schema")) is int and info["schema"] in (1, 2),
         "index_source_mismatch")
    keys = {"schema", "artifact_id", "artifact_digest", "jar_size", "web"}
    if info["schema"] == 2:
        keys.add("jar_records")
    need(set(info) == keys
         and type(info["artifact_id"]) is int and info["artifact_id"] == pkg["id"]
         and info["artifact_digest"] == pkg["digest"]
         and type(info["jar_size"]) is int and 0 < info["jar_size"] <= prepare.LIMITS["platform.jar"],
         "index_source_mismatch")
    if info["schema"] == 2:
        rows = info["jar_records"]
        need(isinstance(rows, list) and 0 < len(rows) <= pack_modules.MAX_RECORDS, "invalid_jar_records")
        total = 0
        for row in rows:
            need(isinstance(row, list) and len(row) == 2 and type(row[0]) is int
                 and row[0] > 0 and prepare.hex_value(row[1]), "invalid_jar_records")
            total += row[0]
        need(total == info["jar_size"], "invalid_jar_records")
    check_web(info["web"], files)
    return info, files, docs


def check_web(rows, files):
    expected = sorted(k[len(prepare.WEB):] for k in files if k.startswith(prepare.WEB))
    need(isinstance(rows, list) and len(rows) == len(expected) <= prepare.MAX_MEMBERS
         and {"index.html", "clone-upload.html"} <= set(expected), "incomplete_web_index")
    total = compressed = 0
    for name, row in zip(expected, rows):
        need(isinstance(row, list) and len(row) == 4 and row[0] == name
             and type(row[1]) is int and 0 <= row[1] <= prepare.MAX_WEB_FILE
             and type(row[2]) is int and row[2] > 0 and prepare.hex_value(row[3]), "invalid_web_member")
        parts = name.split("/")
        need(len(name) <= 1024 and len(parts) <= 32 and name.isprintable() and "\\" not in name
             and ":" not in name and all(p not in ("", ".", "..", ".DS_Store") and not p.startswith("._")
                                         for p in parts), "invalid_web_path")
        total += row[1]
        compressed += row[2]
    need(total <= prepare.MAX_TAR and compressed < prepare.LIMITS["admin-web.tgz"], "oversized_web_index")


def offsets(tail, start):
    # The fixed uploader stores seven ASCII files, without local extra fields. Parse only
    # the tiny suffix in memory. The directory is a hint, never authority for a path or digest.
    with zipfile.ZipFile(io.BytesIO(tail)) as archive:
        entries = sorted(archive.infolist(), key=lambda item: item.header_offset)
        need(len(entries) == len(prepare.LIMITS) and set(archive.namelist()) == prepare.LIMITS.keys(),
             "invalid_module_directory")
        result = {}
        end = 0
        for item in entries:
            name = item.filename
            header = start + item.header_offset
            need(item.orig_filename == name and item.compress_type == zipfile.ZIP_STORED
                 and not item.extra and item.flag_bits in (0, 8, 2048, 2056)
                 and item.compress_size == item.file_size and 0 < item.file_size <= prepare.LIMITS[name]
                 and header >= end, "invalid_module_layout")
            pos = header + 30 + len(name)
            result[name] = (pos, item.file_size)
            end = pos + item.file_size
        need(end <= start + archive.start_dir, "overlapping_module_entries")
        return result


def regular(path, size):
    try:
        info = path.lstat()
    except (FileNotFoundError, NotADirectoryError):
        return False
    return stat.S_ISREG(info.st_mode) and info.st_size == size


def local_web(root, row, digest):
    name, length, size, compressed_digest = row
    path = root / name
    if root.is_symlink() or any((root / parent).is_symlink() for parent in PurePosixPath(name).parents):
        return None
    if not regular(path, length):
        return None
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        data = stream.read(length + 1)
    if len(data) != length or hashlib.sha256(data).hexdigest() != digest:
        return None
    member = pack_modules.web_member(name, data)
    if len(member) == size and hashlib.sha256(member).hexdigest() == compressed_digest:
        return member
    # A different zlib version can produce different bytes for identical source.
    return None


def cached_jar(cache, length, digest, stream):
    # An earlier pair may have fetched the new JAR before a migration or approval held it.
    # Use only those bytes. Never read the old pair's acceptance or select its executor.
    if cache.is_symlink() or not cache.is_file() or not 0 < cache.stat().st_size <= prepare.MAX_ZIP:
        return False
    with cache.open("rb") as source:
        start = max(0, os.fstat(source.fileno()).st_size - 1024)
        source.seek(start)
        pos, size = offsets(source.read(1024), start)["platform.jar"]
        if size != length:
            return False
        source.seek(pos)
        return pack_modules.record_digest(source, size, stream) == digest


def reuse_records(jar, rows, stream, pos):
    # Offsets can change even for an unchanged class. Match only its exact stored bytes.
    kept = []
    if jar.is_symlink() or not jar.is_file() or not 0 < jar.stat().st_size <= prepare.LIMITS["platform.jar"]:
        return kept
    with os.fdopen(os.open(jar, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        offsets_by_hash = {}
        cursor = 0
        for size, digest in pack_modules.jar_records(source):
            offsets_by_hash[size, digest] = cursor
            cursor += size
        for size, digest in rows:
            offset = offsets_by_hash.get((size, digest))
            if offset is not None:
                source.seek(offset)
                stream.seek(pos)
                need(pack_modules.record_digest(source, size, stream) == digest, "live_record_changed")
                kept.append((pos, pos + size))
            pos += size
    return kept


def reuse(stream, layout, previous, info, files, docs, cache):
    kept = []
    for name, data in docs.items():
        pos, length = layout[name]
        need(len(data) == length, "index_document_size_mismatch")
        stream.seek(pos)
        stream.write(data)
        kept.append((pos, pos + length))
    pos, length = layout["platform.jar"]
    need(info["jar_size"] == length, "index_jar_size_mismatch")
    jar = previous["jar_path"]
    jar_source = "download"
    if previous.get("old_jar", files["platform.jar"]) == files["platform.jar"] and regular(jar, length):
        stream.seek(pos)
        with os.fdopen(os.open(jar, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
            if prepare.copy_digest(source, length, stream) == files["platform.jar"]:
                jar_source = "live"
    if jar_source == "download":
        stream.seek(pos)
        if cached_jar(cache, length, files["platform.jar"], stream):
            jar_source = "cache"
    if jar_source != "download":
        kept.append((pos, pos + length))
    rows = info.get("jar_records", [])
    reused = length if jar_source != "download" else 0
    reused_count = len(rows) if reused else 0
    if not reused and rows:
        matches = reuse_records(jar, rows, stream, pos)
        if matches:
            kept.extend(matches)
            jar_source = "records"
            reused = sum(stop - start for start, stop in matches)
            reused_count = len(matches)
    report = dict(jar_source=jar_source, jar_reused=reused == length,
                  jar_records=len(rows), jar_reused_records=reused_count,
                  jar_reused_bytes=reused, jar_download_bytes=length - reused)

    pos, length = layout["admin-web.tgz"]
    need(0 < length - sum(row[2] for row in info["web"]) <= 1024, "index_web_size_mismatch")
    count = 0
    for row in info["web"]:
        member = local_web(previous["web_root"], row, files[prepare.WEB + row[0]])
        if member is not None:
            stream.seek(pos)
            stream.write(member)
            kept.append((pos, pos + len(member)))
            count += 1
        pos += row[2]
    return kept, report, count


def gaps(kept, end):
    cursor = 0
    for start, stop in sorted(kept):
        if cursor < min(start, end):
            yield cursor, min(start, end)
        cursor = stop
    if cursor < end:
        yield cursor, end


def assemble(api, pkg, archive, previous, cache):
    index = archive.with_name("index.zip")
    api.download(pkg["index"], index)
    trust.verify(api, {**pkg, **pkg["index"]}, index)
    info, files, docs = inventory(index, pkg)
    size = pkg["size"]
    start = max(0, size - 1024)
    with archive.open("x+b") as stream:
        stream.truncate(size)
        received = api.fetch_ranges(pkg, stream, [(start, size)])
        stream.seek(start)
        layout = offsets(stream.read(), start)
        kept, report, count = reuse(stream, layout, previous, info, files, docs, cache)
        received += api.fetch_ranges(pkg, stream, list(gaps(kept, start)))
        stream.seek(layout["platform.jar"][0])
        for length, digest in info.get("jar_records", []):
            need(pack_modules.record_digest(stream, length) == digest, "jar_record_mismatch")
    # cloud.delivery always authenticates the complete reconstructed ZIP before caching.
    return {"transport": "modules", "download_bytes": pkg["index"]["size"] + received,
            "index_bytes": pkg["index"]["size"], "range_bytes": received,
            "web_files": len(info["web"]), "web_reused": count, **report}
