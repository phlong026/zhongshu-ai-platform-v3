"""Shared, fail-closed V3 path policy. Supply both sides of any rename."""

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
