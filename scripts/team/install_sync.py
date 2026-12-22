#!/usr/bin/env python3
"""为当前用户安装或停用每分钟开发同步。生产副本另由独立任务管理。"""
import argparse
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync


LABEL = "local.zhongshu.v3.dev-sync"
COPY = Path(".local/share/zhongshu-v3-dev-sync/sync.py")


def schedule(home, config, platform):
    args = ["/usr/bin/python3", "-I", "-B", str(home / COPY), "--config", str(config)]
    if platform == "darwin":
        plist = home / "Library/LaunchAgents" / (LABEL + ".plist")
        return {plist: plistlib.dumps(dict(Label=LABEL, ProgramArguments=args, RunAtLoad=True,
                                          StartInterval=60, ProcessType="Background",
                                          StandardErrorPath=str(config.parent / "schedule.err")))}
    if platform != "linux":
        raise ValueError("仅支持 macOS 或使用 systemd 的 Linux")
    base = home / ".config/systemd/user"

    def quote(arg):
        if "\n" in arg or "\r" in arg:
            raise ValueError("不支持含换行的路径")
        return '"' + arg.replace('\\', '\\\\').replace('"', '\\"').replace('%', '%%').replace('$', '$$') + '"'

    service = ("[Unit]\nDescription=Zhongshu V3 developer sync\n"
               "[Service]\nType=oneshot\nSuccessExitStatus=2 3\nStandardOutput=null\n"
               "TimeoutStartSec=infinity\nExecStart=" + " ".join(map(quote, args)) + "\n")
    timer = ("[Unit]\nDescription=Zhongshu V3 developer sync timer\n"
             "[Timer]\nOnStartupSec=5s\nOnUnitActiveSec=60s\nAccuracySec=1s\n"
             "[Install]\nWantedBy=timers.target\n")
    return {base / (LABEL + ".service"): service.encode(), base / (LABEL + ".timer"): timer.encode()}


def save(path, content):
    path.parent.mkdir(mode=0o700, exist_ok=True, parents=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(content)
    os.replace(tmp.name, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=sync.DEFAULT)
    parser.add_argument("action", choices=("install", "disable"))
    args = parser.parse_args()
    os.umask(0o077)
    home, config = Path.home(), args.config.resolve()
    files = schedule(home, config, sys.platform)
    install = args.action == "install"
    if install:
        sync.targets(config)
        save(home / COPY, Path(sync.__file__).read_bytes())
        for path, data in files.items():
            save(path, data)
    if sys.platform == "darwin":
        gui = f"gui/{os.getuid()}"
        job = f"{gui}/{LABEL}"
        if install:
            commands = [["launchctl", "enable", job], ["launchctl", "bootstrap", gui, str(next(iter(files)))]]
        else:
            commands = [["launchctl", "disable", job], ["launchctl", "bootout", job]]
    else:
        service = ["systemctl", "--user"]
        commands = [service + ["daemon-reload"],
                    service + ["enable" if install else "disable", "--now", LABEL + ".timer"]]
    for command in commands:
        subprocess.run(command, check=True, timeout=30)
    print("已启用每分钟开发同步，请查看 " + str(config.parent / "status.json") if install else "已停用开发同步，保留清单和状态。")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, AttributeError, TypeError, subprocess.SubprocessError) as exc:
        sys.exit(str(exc) if type(exc) is ValueError else "安装或停用失败，请检查配置、用户会话与调度服务。")
