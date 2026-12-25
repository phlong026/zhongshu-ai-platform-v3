"""Save the pinned Linux/amd64 registry objects needed by the delivered Compose."""
import hashlib
import json
import logging
from pathlib import Path
import shutil
import subprocess
import time
import urllib.error
import urllib.request

MEDIA = ", ".join(("application/vnd.oci.image.index.v1+json","application/vnd.oci.image.manifest.v1+json",
                   "application/vnd.docker.distribution.manifest.list.v2+json","application/vnd.docker.distribution.manifest.v2+json"))


def write_offline_images(directory, images):
    directory.mkdir()
    catalog = {}
    for name, ref in images.items():
        digest = ref.split("@", 1)[1]
        local = name == "paired"
        base = ("http://127.0.0.1:5000" if local else "https://registry-1.docker.io") + "/v2/" + name + "/"
        headers = {"Accept": MEDIA}
        if not local:
            auth = "https://auth.docker.io/token?service=registry.docker.io&scope=repository:"+name+":pull"
            with urllib.request.urlopen(auth,timeout=60) as response:
                headers["Authorization"]="Bearer "+json.load(response)["token"]
        entries = catalog[name] = {}

        def save(kind, oid):
            if oid in entries:
                return
            req=urllib.request.Request(base+kind+"/"+oid,headers={"Accept":MEDIA})
            if "Authorization" in headers:
                req.add_unredirected_header("Authorization", headers["Authorization"])
            path=directory/oid.split(":")[1]
            for attempt in range(4):
                try:
                    with urllib.request.urlopen(req,timeout=120) as response:
                        mime=response.headers.get_content_type()
                        if not path.exists():
                            partial=path.with_suffix(".part")
                            with partial.open("wb") as f: shutil.copyfileobj(response,f)
                            partial.replace(path)
                    break
                except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
                    code=getattr(error,"code",None)
                    if attempt==3 or code in (401,403,404):
                        raise RuntimeError(f"Unable to fetch {name}/{kind}/{oid} (HTTP {code})") from error
                    time.sleep(2**attempt)
            with path.open("rb") as f:
                if "sha256:"+hashlib.file_digest(f,"sha256").hexdigest()!=oid:
                    raise ValueError("Registry object digest mismatch")
            entries[oid]=[kind,mime]
            if kind=="manifests":
                obj=json.loads(path.read_bytes())
                if "manifests" in obj:
                    arch=[m for m in obj["manifests"] if m.get("platform",{}).get("os")=="linux" and m["platform"].get("architecture")=="amd64"]
                    if len(arch)!=1:raise ValueError("Missing or ambiguous linux/amd64 manifest")
                    save("manifests",arch[0]["digest"])
                else:
                    for m in [obj["config"],*obj["layers"]]:save("blobs",m["digest"])
        save("manifests",digest)
    (directory/"catalog.json").write_text(json.dumps(catalog,sort_keys=True))


def verify_offline(run, sha, lab, unpacked, keys, newenv, offline_refs):
    """Boot only the unpacked release on a disconnected, initially empty engine."""
    started = time.monotonic()
    ref = offline_refs["paired"]
    offline = lab / "offline"
    shutil.copytree(unpacked / "deploy/platform", offline)
    daemon = "paired-empty-engine"
    run("docker", "pull", "docker:28-dind")
    run("docker", "pull", "python:3.12-alpine")
    run("docker", "run", "-d", "--name", daemon, "--privileged", "--network", "none",
        "-e", "DOCKER_TLS_CERTDIR=", "--volume", f"{offline}:{offline}:ro",
        "--volume", f"{keys}:{keys}:ro", "--volume", f"{newenv}:{newenv}:ro",
        "docker:28-dind", "dockerd", "--host=unix:///var/run/docker.sock", "--registry-mirror=http://127.0.0.1:5000")

    def fresh(*args):
        return run("docker", "exec", daemon, "docker", *args)

    for _ in range(60):
        try:
            fresh("info", "--format", "{{.ServerVersion}}")
            break
        except subprocess.CalledProcessError:
            time.sleep(1)
    else:
        raise RuntimeError("Empty Docker engine failed to start")
    assert not fresh("image", "ls", "-aq")
    assert not fresh("ps", "-aq")
    run("docker", "run", "-d", "--name", "paired-offline-mirror", "--network", "container:" + daemon,
        "--volume", f"{unpacked}:/delivery:ro", "python:3.12-alpine", "python3",
        "/delivery/deploy/platform/offline-registry.py", "/delivery/offline-images")
    for _ in range(20):
        if subprocess.run(["docker", "exec", daemon, "wget", "-q", "-O", "/dev/null",
                           "http://127.0.0.1:5000/v2/"], timeout=10).returncode == 0:
            break
        time.sleep(1)
    else:
        raise RuntimeError("Offline registry failed to start")
    for pinned in offline_refs.values():
        fresh("pull", "--platform", "linux/amd64", pinned)
        fresh("image", "inspect", pinned)
    base = ("compose", "--env-file", str(newenv), "-f", str(offline / "compose.yaml"),
            "-f", str(offline / "compose.training.yaml"))
    fresh(*base, "up", "-d", "--pull", "never", "--wait", "postgres-b", "redis-b")
    fresh(*base, "-f", str(offline / "compose.migrate.yaml"), "run", "--rm", "--no-deps", "--pull", "never", "api")
    run("docker", "exec", "-i", daemon, "docker", "exec", "-i", "zhongshu-platform-b-postgres-b-1",
        "sh", "-ec", 'export PGPASSWORD="$(cat /run/secrets/pg_owner_password)"; '
        'exec psql -X -h 127.0.0.1 -U platform_owner -d zhongshu_platform_b -v ON_ERROR_STOP=1',
        data=(offline / "postgres-policy.sql").read_bytes())
    fresh(*base, "up", "-d", "--pull", "never", "--no-deps", "--wait", "--wait-timeout", "180", "api")
    api = "zhongshu-platform-b-api-1"
    assert fresh("inspect", "--format", "{{.Config.Image}} {{.State.Health.Status}}", api) == ref + " healthy"
    assert fresh("exec", api, "sha256sum", "/opt/platform/app.jar").split()[0] == sha(unpacked / "platform.jar")
    run("docker", "stop", "--time", "10", "paired-offline-mirror", daemon)
    logging.info("Isolated offline boot verified in %.1fs", time.monotonic() - started)
    return {"initialImages": 0, "externalNetwork": "none", "digests": offline_refs, "api": "healthy"}
