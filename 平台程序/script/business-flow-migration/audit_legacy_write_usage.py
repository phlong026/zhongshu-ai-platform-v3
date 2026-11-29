#!/usr/bin/env python3
"""BIZ-T07/T15: count observed legacy routes in reviewed sanitized Nginx logs.

This tool never modifies a log, gateway, API or database. A zero count is not
proof of complete log coverage, client retirement, or approval to stop writes.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import gzip
import json
import os
import stat
from pathlib import Path
import re
import sys

# Both platform-api and platform-admin candidate log formats use method + $uri.
LINE = re.compile(
    r'^\S+ \[(?P<time>\d{2}/[A-Za-z]{3}/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4})\] '
    r'"(?P<method>[A-Z]+) (?P<uri>[^"]+) HTTP/\d+(?:\.\d+)?" '
    r'(?P<status>\d{3}) \d+ upstream_status=.*? request_time=\S+ upstream_time=.*$'
)
PREFIX = r"/(?:admin-api/|app-api/)?franchise/"
ROUTES = {
    "customer-follow-write": re.compile(PREFIX + r"customers/[1-9]\d*/follows/?$"),
    "customer-budget-confirmation-write": re.compile(PREFIX + r"customers/[1-9]\d*/budget-confirmation/?$"),
    "design-policy-config-write": re.compile(PREFIX + r"design-policies/?$"),
    "design-pricing-policy-config-write": re.compile(PREFIX + r"design-pricing-policies/?$"),
    # Already replay-only. Count separately; a replay is not proof of a new write.
    "customer-scheme-replay": re.compile(PREFIX + r"customers/[1-9]\d*/schemes/?$"),
}
WRITES = tuple(name for name in ROUTES if name not in {"customer-scheme-replay", "design-policy-config-write", "design-pricing-policy-config-write"})
MONTHS = {name: i for i, name in enumerate(
    ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"), 1)}


class AuditError(ValueError):
    pass


def parse_window(value):
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        raise AuditError("Use ISO-8601 timestamps with an explicit offset") from None
    if result.tzinfo is None:
        raise AuditError("Use ISO-8601 timestamps with an explicit offset")
    return result.astimezone(timezone.utc)


def parse_log_time(value):
    # Nginx uses English month names; avoid machine locale differences.
    day, month, rest = value.split("/", 2)
    return datetime.strptime(day + "/" + str(MONTHS[month]) + "/" + rest,
                             "%d/%m/%Y:%H:%M:%S %z").astimezone(timezone.utc)


def empty_counts():
    return {name: Counter() for name in ROUTES}


def parse_line(line):
    match = LINE.fullmatch(line.rstrip("\r\n"))
    if not match:
        return None
    try:
        ts = parse_log_time(match["time"])
    except (ValueError, KeyError):
        return None
    uri = match["uri"]
    # A query string is not part of the reviewed $uri format. Never print it.
    if "?" in uri or "#" in uri or not uri.startswith("/"):
        return None
    route = None
    if match["method"] == "POST":
        route = next((name for name, pattern in ROUTES.items()
                      if pattern.fullmatch(uri)), None)
    return ts, route, match["status"]


def validate_sources(api_logs, admin_logs):
    # Use filesystem identity across BOTH sources; aliases and hard links do
    # not establish independent coverage. Capture identity before reading.
    seen = set()
    sources = {}
    for name, paths in (("api", api_logs), ("admin", admin_logs)):
        if not paths:
            raise AuditError("Both API and admin gateway log sets are required")
        sources[name] = []
        for raw_path in paths:
            path = Path(raw_path)
            try:
                info = path.stat()
            except OSError:
                raise AuditError("A required log file is unavailable") from None
            if not stat.S_ISREG(info.st_mode):
                raise AuditError("A required log input is not a regular file")
            identity = (info.st_dev, info.st_ino)
            if identity in seen:
                raise AuditError("Duplicate log file across or within sources")
            seen.add(identity)
            sources[name].append((path, identity))
    return sources


def scan_source(paths, start, end):
    counts = empty_counts()
    total = unparsed = in_window = 0
    first = last = None
    for path, identity in paths:
        opener = gzip.open if path.suffix == ".gz" else open
        try:
            with opener(path, "rt", encoding="utf-8", errors="replace") as stream:
                opened = os.fstat(stream.fileno())
                if (opened.st_dev, opened.st_ino) != identity:
                    raise AuditError("A log file changed identity during observation")
                for line in stream:
                    total += 1
                    row = parse_line(line)
                    if row is None:
                        unparsed += 1
                        continue
                    ts, route, status = row
                    first = ts if first is None or ts < first else first
                    last = ts if last is None or ts > last else last
                    if not start <= ts < end:
                        continue
                    in_window += 1
                    if route:
                        counts[route][status] += 1
        except (OSError, EOFError, UnicodeError):
            raise AuditError("A required log could not be read completely") from None
    return {
        "files": len(paths), "lines": total, "unparsed": unparsed,
        "requestsInWindow": in_window,
        "firstObservedUtc": first.isoformat() if first else None,
        "lastObservedUtc": last.isoformat() if last else None,
        "routes": {name: {"count": sum(values.values()), "httpStatus": dict(sorted(values.items()))}
                   for name, values in counts.items()},
    }


def audit(start, end, api_logs, admin_logs):
    start, end = parse_window(start), parse_window(end)
    if end <= start:
        raise AuditError("The end must be later than the start")
    inputs = validate_sources(api_logs, admin_logs)
    sources = {name: scan_source(paths, start, end)
               for name, paths in inputs.items()}
    writes = sum(s["routes"][r]["count"] for s in sources.values() for r in WRITES)
    replays = sum(s["routes"]["customer-scheme-replay"]["count"] for s in sources.values())
    policy_config = sum(s["routes"]["design-policy-config-write"]["count"] for s in sources.values())
    pricing_policy_config = sum(s["routes"]["design-pricing-policy-config-write"]["count"] for s in sources.values())
    incomplete = any(s["unparsed"] or not s["requestsInWindow"] for s in sources.values())
    return {
        "windowStartUtc": start.isoformat(), "windowEndUtc": end.isoformat(),
        "sources": sources, "observedLegacyWriteRequests": writes,
        "observedPolicyConfigurationRequests": policy_config,
        "observedPricingPolicyConfigurationRequests": pricing_policy_config,
        "observedSchemeReplayRequests": replays,
        "result": "MATCHES_FOUND" if writes else
                  "INCOMPLETE_OBSERVATION" if incomplete else "NO_OBSERVED_MATCHES",
        "coverageRequiresOperatorEvidence": True,
        "retirementApproved": False,
        "note": "Counts include every HTTP status. design-policies and design-pricing-policies are current standard-fee/HQ pricing configuration and are reported separately, not treated as retirement candidates. Check all active gateways, rotations, gaps, logging configuration and old client support cutoff. No raw IP, URL, payload or user-agent is returned.",
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--api-log", action="append", required=True)
    parser.add_argument("--admin-log", action="append", required=True)
    args = parser.parse_args(argv)
    try:
        result = audit(args.start, args.end, args.api_log, args.admin_log)
    except AuditError as error:
        # Error messages never include raw log lines or path contents.
        print(str(error), file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
