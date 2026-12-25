"""Provision CI media packages using only archives verified against this run's APT plan."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from typing import NamedTuple
from urllib.parse import urlsplit


PACKAGES = ["ffmpeg", "libheif-examples", "libheif-plugin-libde265",
            "libheif-plugin-x265", "libheif-plugin-aomdec"]
APT = ["apt-get", "-o", "Acquire::ForceHash=sha256", "-o", "APT::Get::AllowUnauthenticated=false"]
INSTALL = ["-y", "--no-install-recommends", "install", *PACKAGES]
PLAN = "media-plan.txt"


class Deb(NamedTuple):
    uri: str
    name: str
    size: int
    digest: str


def parse_plan(text):
    # The archive name may contain an encoded epoch absent from the mirror URL.
    packages = {}
    for line in text.splitlines():
        if not line.startswith("'"):
            continue
        # Hosted Ubuntu runners use a mirror list rather than a direct archive URL.
        prefix = "'mirror+file:/etc/apt/apt-mirrors.txt/pool/"
        if line.startswith(prefix):
            line = "'https://archive.ubuntu.com/ubuntu/pool/" + line[len(prefix):]
        match = re.fullmatch(
            r"'(https?://[^'\s]+)' ([a-zA-Z0-9][a-zA-Z0-9._+~%-]*\.deb) "
            r"([1-9][0-9]*) (?i:SHA256):([0-9a-fA-F]{64})", line)
        if not match:
            protocol = line[1:].split(":", 1)[0][:20]
            algorithm = line.split()[-1].split(":", 1)[0][:12]
            raise ValueError(f"Expected a safe archive name and SHA256 from APT ({protocol}, {algorithm})")
        uri, name, size, digest = match.groups()
        if name in packages:
            raise ValueError(f"Duplicate APT archive: {name}")
        packages[name] = Deb(uri, name, int(size), digest.lower())
    summary = re.search(r"^(\d+) upgraded, (\d+) newly installed, ", text, re.MULTILINE)
    if not summary or len(packages) != sum(map(int, summary.groups())):
        raise ValueError("Incomplete APT archive plan")
    return sorted(packages.values(), key=lambda deb: deb.name)


def plan(root, output):
    subprocess.run(["sudo", "apt-get", "-o", "Acquire::Retries=2", "--error-on=any", "update"],
                   check=True, timeout=240)
    # APT omits packages already in its archive directory from --print-uris.
    with tempfile.TemporaryDirectory(dir=root) as empty:
        command = [*APT, "-o", f"Dir::Cache::archives={empty}", "--print-uris", *INSTALL]
        result = subprocess.run(command, check=True, timeout=60, stdout=subprocess.PIPE,
                                text=True, env={**os.environ, "LC_ALL": "C"})
    packages = parse_plan(result.stdout)
    content = [(deb.name, deb.size, deb.digest) for deb in packages]
    key = hashlib.sha256(json.dumps(content).encode()).hexdigest()
    (root / PLAN).write_text(result.stdout, encoding="utf-8")
    with output.open("a", encoding="utf-8") as stream:
        stream.write(f"key={key}\n")


def verified(path, deb):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != deb.size:
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == deb.digest


def download(deb, target):
    urls = [deb.uri]
    path = urlsplit(deb.uri).path
    if path.startswith("/ubuntu/pool/"):
        urls.extend("https://" + host + path for host in ("archive.ubuntu.com", "security.ubuntu.com"))
    for url in dict.fromkeys(urls):
        try:
            subprocess.run(["curl", "--disable", "--fail", "--silent", "--show-error",
                            "--location", "--proto", "=http,https", "--connect-timeout", "5",
                            "--max-time", "30", "--max-filesize", str(deb.size),
                            "--output", str(target), "--", url], check=True, timeout=35)
            if verified(target, deb):
                return
            print(f"Invalid media archive {deb.name} from {urlsplit(url).hostname}", file=sys.stderr)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            print(f"Media download failed for {deb.name} from {urlsplit(url).hostname}: {error}",
                  file=sys.stderr)
        target.unlink(missing_ok=True)
    raise RuntimeError(f"No verified download for {deb.name}")


def install(root):
    packages = parse_plan((root / PLAN).read_text(encoding="utf-8"))
    cache = root / "media-debs"
    if cache.is_symlink():
        raise ValueError("Media cache directory is a symlink")
    cache.mkdir(exist_ok=True)
    # APT owns the private partial/ directory after sudo. Leave cleanup to the runner.
    archives = Path(tempfile.mkdtemp(prefix="media-apt-", dir=root))
    missing = []
    reused = 0
    for deb in packages:
        source = cache / deb.name
        staged = archives / deb.name
        if not source.is_symlink() and source.is_file() and source.stat().st_size == deb.size:
            shutil.copyfile(source, staged)
            if verified(staged, deb):
                reused += deb.size
                continue
            staged.unlink()
        missing.append(deb)
    print(f"Media cache hits={len(packages) - len(missing)}/{len(packages)} "
          f"bytes={reused}/{sum(deb.size for deb in packages)}", flush=True)
    with ThreadPoolExecutor(max_workers=8) as pool:
        tasks = [pool.submit(download, deb, archives / deb.name) for deb in missing]
        for task in tasks:
            task.result()
    for deb in missing:
        # Replace the cache entry itself, never write through a restored link.
        copy = archives / (deb.name + ".cache")
        shutil.copyfile(archives / deb.name, copy)
        copy.replace(cache / deb.name)
    subprocess.run(["sudo", *APT, "-o", f"Dir::Cache::archives={archives}",
                    "--no-download", *INSTALL], check=True, timeout=240)
    result = subprocess.run(["dpkg-query", "-W", "-f=${Status}\\n", *PACKAGES],
                            check=True, timeout=30, stdout=subprocess.PIPE, text=True)
    if result.stdout.splitlines() != ["install ok installed"] * len(PACKAGES):
        raise RuntimeError("Media packages are not fully installed")


if __name__ == "__main__":
    root = Path(os.environ["RUNNER_TEMP"])
    if sys.argv[1:] == ["plan"]:
        plan(root, Path(os.environ["GITHUB_OUTPUT"]))
    elif sys.argv[1:] == ["install"]:
        install(root)
    else:
        raise SystemExit("Usage: media_deps.py plan|install")
