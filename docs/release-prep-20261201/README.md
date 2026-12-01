# 下一轮生产发布预备（2026-12-01 实测派生）

目的：把发布日才能现场取的两个常量**提前实测锁定**，发布日只填本轮差异（jar_checks/web_markers/app_routes）。

## 已实测派生的常量（2026-12-01 20:30，生产 B 现场）

| 常量 | 值 | 来源 |
|---|---|---|
| `flyway_signature` | `172\|0\|e4af9b0fce6ca17167fd3ad22715209c` | 线上库 `flyway_schema_history` 现场计算（executor 同款 SQL）；V20261201.007 已生效（171→172） |
| `expected_old.jar_sha256` | `a9cf1d0ffe861564d17a158e5c60c18e1117f59199d368a0a54056389ae82932` | `20261201-request-log-e21f4c36-Qq9lHeuc/deployment.json`（当前活动 jar） |
| `expected_old.web_index_sha256` | `a5d1bafcdabff28266d3ad7e494369af83c5bed0ebacaf1ada4ffe3fc84caec1` | 同上（当前活动 web index） |
| `jvm_args` | `["-Dyudao.access-log.response-enable=false"]` | 维持现行响应日志关闭姿态（deployment.json `response_logging_arg`） |

**注意**：若发布前生产库又手工应用了迁移，`flyway_signature` 会变——发布日先用 executor 的 `schema_signature` 同款 SQL 复核一次再定稿。

## 发布日仍需填写的差异

- `release_prefix`：按本轮功能命名（`[0-9a-z-]+`）
- `jar_checks`：钉住本轮必须包含的新类/资源字节（对实际交付 jar 断言）
- `web_markers`：本轮管理台新增 UI 文案（UTF-8 原文 + \u 转义成对；避免选旧包已有文案）
- `app_routes`：本轮新增的 SPA 深链路由

## 首次采用执行器的发布纪律（RELEASE_EXECUTOR.md）

1. 先与上一轮手写脚本（Qq9lHeuc 目录内 deploy_pair.py）的 validate/preflight 输出**对照等价**；
2. 再跑一次「升级 → 回滚 → 再升级」演练确认回滚链路；
3. 之后才正式 deploy。
