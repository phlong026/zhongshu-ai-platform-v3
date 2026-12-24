"""Shared, fail-closed V3 path policy. Supply both sides of any rename."""
import re

ALLOWED = {
    "main": {
        "miniprogram/pages/ai-video/index.wxss",
        "miniprogram/pages/creation/index.wxss",
        "miniprogram/pages/design/index.wxss",
        "miniprogram/pages/growth/index.wxss",
        "miniprogram/pages/home/index.wxss",
        "miniprogram/pages/studio/index.wxss",
        "miniprogram/pages/studio/material-library.wxss",
        "miniprogram/styles/creation.wxss",
        "miniprogram/styles/creation-text-resize.wxss",
        "miniprogram/styles/sales-creation.wxss",
        "miniprogram/styles/sales-design.wxss",
        "miniprogram/assets/creation-ai-cover.jpg",
        "miniprogram/assets/creation-courtyard.jpg",
        "miniprogram/assets/creation-house.jpg",
        "miniprogram/assets/design-support.png",
    },
    "backend-main": {
        "平台程序/admin-ui/src/styles/theme.scss",
        "平台程序/admin-ui/src/styles/admin-layout.scss",
        "平台程序/admin-ui/src/styles/var.css",
        "平台程序/admin-ui/src/styles/variables.scss",
        "平台程序/admin-ui/src/assets/imgs/zs/brand-logo.png",
        "平台程序/admin-ui/src/assets/imgs/zs-logo.png",
        "平台程序/admin-ui/src/assets/imgs/zs-logo-white.png",
    },
}


def classify(branch, paths):
    """Return 'none' for docs only, 'auto' for reviewed display paths, else 'manual'."""
    if branch not in ALLOWED or paths is None or isinstance(paths, (str, bytes)):
        return "manual"
    result = None
    for path in paths:
        if (not isinstance(path, str) or not path.isprintable() or "\\" in path
                or any(not part or part.startswith(".") for part in path.split("/"))):
            return "manual"
        if path in ALLOWED[branch]:
            result = "auto"
        elif (path in {"README.md", "README.history.md", "CHANGELOG.md"}
              or (path.endswith(".md") and (path.startswith("docs/")
                  or (branch == "backend-main" and path.startswith("项目文档/"))))):
            result = result or "none"
        else:
            return "manual"
    return result or "manual"


def application_path(branch, path):
    if path.lower().endswith((".md", ".rst", ".adoc")):
        return False
    if {"docs", ".github", "script", "scripts", "deploy", "test", "tests"} & set(path.split("/")):
        return False
    if branch == "main":
        return path == "project.config.json" or path.startswith("miniprogram/")
    if branch != "backend-main" or not path.startswith("平台程序/"):
        return False
    relative = path.removeprefix("平台程序/")
    if relative.startswith("admin-ui/"):
        ui = relative.removeprefix("admin-ui/")
        return ui.startswith(("src/", "public/", "build/", "vendor/", "types/")) or ui in {
            "index.html", "clone-upload.html", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
            "postcss.config.js", "vite.config.ts", "uno.config.ts", "tsconfig.json",
        }
    return relative == "pom.xml" or (
        relative.startswith(("yudao-", "platform/", "domains/", "design-capability-api/"))
        and ("/src/main/" in relative or relative.endswith("/pom.xml")))


def tree_files(sha, get):
    tree = get("git/trees/" + sha + "?recursive=1")
    if tree["truncated"] is not False:
        raise ValueError("文件清单截断")
    leaves = {}
    for item in tree["tree"]:
        if item["type"] != "tree":
            if item["path"] in leaves:
                raise ValueError("文件清单存在重复路径")
            leaves[item["path"]] = item
    return leaves


def verified_files(before, sha, files, get, branch="backend-main"):
    """Check the entire supplied diff against both Git inventories, including old names."""
    try:
        old, new = tree_files(before, get), tree_files(sha, get)
    except ValueError:
        return False

    # Ignore GitHub's URLs. A different blob, mode or object type is a real change.
    def identity(item):
        return item["sha"], item["mode"], item["type"]

    actual = old.keys() ^ new.keys()
    actual.update(path for path in old.keys() & new.keys() if identity(old[path]) != identity(new[path]))
    # The cloud extractor bounds each mini program file at 16 MiB. Keep the
    # stricter, nonempty 2 MiB limit for production changes.
    minimum, maximum = (0, 16 * 1024**2) if branch == "main" else (1, 2 * 1024**2)
    for path in actual:
        for tree in (old, new):
            if path not in tree:
                continue
            item = tree[path]
            if (item["type"] != "blob" or item["mode"] != "100644"
                    or not re.fullmatch("[0-9a-f]{40}", item["sha"])
                    or type(item["size"]) is not int or not minimum <= item["size"] <= maximum):
                return False
    for change in files:
        path = change["filename"]
        if path not in actual:
            return False
        actual.remove(path)
        expected = "modified" if path in old else "added"
        if path not in new:
            expected = "removed"
        # One rename accounts for the disappearance of the old name and a new leaf.
        if "previous_filename" in change:
            previous = change["previous_filename"]
            if expected != "added" or previous not in actual or previous in new:
                return False
            actual.remove(previous)
            expected = "renamed"
        item = new[path] if path in new else old[path]
        if change.get("status") != expected or change.get("sha") != item["sha"]:
            return False
    return not actual


# PR auto-merge stays deliberately separate from post-merge deployment.
SCHEMA_CHANGE = re.compile(
    r"\b(?:create|alter|drop|truncate|rename)\s+"
    r"(?:or\s+replace\s+|unique\s+|materialized\s+|temp(?:orary)?\s+|unlogged\s+)?"
    r"(?:table|column|schema|index|sequence|constraint|view|type|function|procedure|trigger|extension|database)\b"
    r"|flyway|liquibase|ddl[-_.]?auto|hbm2ddl|initialize[-_.]?schema|sql[-_.]init|generate[-_.]?ddl",
    re.IGNORECASE)


def backend_release(files):
    """Review database changes even if a later PR also ships ordinary business code."""
    application = schema = False
    for change in files:
        for path in (change["filename"], change.get("previous_filename", "")):
            if not path:
                continue
            name = path.lower()
            if (name.endswith((".sql", ".ddl", ".sql.gz", "/application-migration.properties",
                              "/platformenvironmentpolicy.java", "/postgres-init.sh"))
                    or re.search(r"(?:^|/)(?:db/(?:migration|callback|changelog|schema)|migrations?|"
                                 r"flyway|liquibase|databasechangelog|schema)(?:/|$)", name)):
                schema = True
                continue
            if not application_path("backend-main", path):
                continue
            application = True
            if name.endswith((".java", ".kt", ".xml", ".yaml", ".yml", ".properties", ".groovy")):
                patch = change.get("patch")
                if not patch:
                    return "blocked"
                if SCHEMA_CHANGE.search(re.sub(r"(?m)^[+-]", "", patch).replace("\\n", " ")):
                    schema = True
    if schema:
        return "manual"
    return "auto" if application else "none"
