"""Run only inside a separately provisioned DynamicUser unit, after SDK review."""
import os
from pathlib import Path
import sys


def main():
    if os.geteuid() == 0 or len(sys.argv) != 3:
        raise SystemExit("Refuse privileged or malformed upload")
    key = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "wechat"
    base = Path(__file__).resolve().parent
    # The SDK may create build files; keep them in the anonymous worker's private tmpfs.
    import shutil
    import tempfile
    work = Path(tempfile.mkdtemp(prefix="upload-")).resolve()
    project = work / "project"
    # Preserve symlinks for the uploader to reject without reading their targets.
    shutil.copytree("/run/zs-project", project, symlinks=True)
    env = dict(PATH="/usr/bin:/bin", HOME=str(work), TMPDIR=str(work), LANG="C.UTF-8", WX_APPID="wxe584f6fad7b54487",
               WX_KEY_PATH=str(key), WX_ROBOT="1")
    os.execve("/usr/bin/node", ["node", str(base / "wechat.cjs"), str(project), *sys.argv[1:]], env)


if __name__ == "__main__":
    main()
