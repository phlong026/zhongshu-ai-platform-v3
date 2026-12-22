"""Offline rehearsal on the host. Takes a previously authenticated ZIP and never activates it."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cloud
import github_source as src


def rehearse(record, archive):
    before = cloud.live()
    pkg = record["package"]
    src.need((before["frontend"], before["backend"]) == (pkg["frontend"], pkg["backend"]),
             "rehearsal_source_is_not_current")
    root = cloud.stage(pkg, archive, record["tree"], record["web_tree"], before)
    try:
        validation = cloud.run_executor(root, "validate")
        preflight = cloud.run_executor(root, "preflight")
        src.need(before == cloud.live(), "live_state_changed")
        result = dict(status="preflight_passed", at=datetime.now(timezone.utc).isoformat(), **pkg,
                      validation=validation, health=preflight["health"], pid_unchanged=True,
                      migration_resources=preflight["migration_resources"])
        cloud.save(cloud.STATE / "rehearsal.json", result)
        return result
    finally:
        shutil.rmtree(root)


if __name__ == "__main__":
    os.umask(0o077)
    src.need(sys.flags.isolated and __debug__ and os.geteuid() == 0, "isolated_root_service_required")
    print(json.dumps(rehearse(json.load(sys.stdin), Path(sys.argv[1]))))
