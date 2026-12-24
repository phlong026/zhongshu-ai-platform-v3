# B 端发布执行器（release_executor.py）使用说明

[D11] 本执行器取代「每轮发布在 release 目录手写 deploy_pair.py 定制副本」的做法：
发布动作逻辑全部在本入库文件（随版本评审），每轮差异收进发布目录内的
`release-spec.json`。行为基准是 20261201-request-log-e21f4c36-Qq9lHeuc 轮的手写脚本
（逐函数对齐；差异仅在于常量改为 spec 驱动、前任版本改为运行状态实测派生）。

## 发布目录的构成（上传到 /mnt/datadisk0/zhongshu-platform-b-releases/<release>/）

| 文件 | 说明 |
|---|---|
| `platform.jar` | 后端配对 jar |
| `admin-web.tgz` | 管理台打包（从交付包 web/admin 打 tar.gz） |
| `manifest.json` | CI 派生的 release manifest（commit/tree/web_source_tree/jar_sha256/web_sha256/web_index_sha256/web_probes） |
| `release-spec.json` | **本轮回的差异（见下）**；上传后与 manifest 一致设 0600 |
| `bridge.py` | 从已审核的云端安装复制，需先按[安装说明](cloud/README.md)配置临时服务与 Nginx |
| `release_executor.py` | 从仓库 `deploy/platform/release_executor.py` 复制（与本轮 backend-main 一致的版本） |

目录名必须匹配 `<spec.release_prefix>-<commit前8位>-<随机后缀>`。

配对发布的 manifest.json 同时提供 main_merge_commit（小程序 main 的完整 40 位提交）。执行器校验后写入 deployment.json，供生产源码同步核对。旧版清单未包含该字段时维持原行为。

## release-spec.json 字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `release_prefix` | 是 | release 目录名前缀（如 `20261215-order-tracking`），不含 commit 位与后缀 |
| `flyway_signature` | 是 | 期望的 Flyway 状态签名 `count|failures|md5`，格式 `N|0|32位hex`。发布前在旧库实测取得（迁移发布后需更新） |
| `expected_old` | 否 | 前任版本指纹 `{jar_sha256, web_index_sha256}`。**建议填**：preflight 与运行状态实测交叉核对，防止在意外的生产状态上启动发布。来源：当前生产 release 目录的 `deployment.json` |
| `jar_checks` | 是（可为空数组） | jar 内容断言。每条 `{entry, contains, starter_regex?}`：`starter_regex` 给定时在该嵌套 starter jar 内查找条目，否则在 BOOT-INF 顶层。用于钉住本轮必须包含的类/资源字节 |
| `web_markers` | 是（可为空数组） | 本轮管理台新增 UI 的语义标记，`[UTF-8原文, "\\u转义形式"]` 成对给出（压缩后的 JS 实测两种形态都保留）。注意避免选旧包已有的文案 |
| `app_routes` | 是（可为空数组） | 切换后在公网验证的 SPA 深链路由（应返回 index.html 内容） |
| `jvm_args` | 否 | 需注入 drop-in 的 JVM 参数（插在 `-jar` 之前），如响应日志开关 |

## 执行流程

```bash
cd /mnt/datadisk0/zhongshu-platform-b-releases/<release>
sudo -n python3 release_executor.py validate      # 1. 只读：制品摘要、manifest、jar 内容断言、web 包与语义标记
sudo -n python3 release_executor.py preflight     # 2. 只读：实测前任（活动 jar/web）+ 迁移清单 old==new
                                                  #    + Flyway 签名 + 受保护 systemd 单元 + 健康/鉴权探针
sudo -n python3 release_executor.py deploy        # 3. 发布，主进程启动失败时在临时服务承接请求期间恢复前任
sudo -n python3 release_executor.py rollback      # （如需）依据 deployment.json 回退到前任
```

- `validate` / `preflight` 是只读的，可随时重复执行。
- 首次采用本执行器的发布：**与上一轮手写脚本的 validate/preflight 输出对照**（两者应等价）后再 deploy；
  并先在隔离环境跑一次「A → B1 → 手动退回 A → B2」：核对回滚回执中的上一版 JAR、Web 及健康状态。
  B2 使用与 B1 相同的已校验制品和 manifest、全新的发布目录，仅复制原始输入文件；保留 B1 的发布与回滚回执。
- 回执：`preflight.json` / `deployment.json` / `deployment-failed.json` / `rollback.json`（0600，原子写）。

## 与手写脚本的差异（评审要点）

1. 前任版本不手填 `OLD_*` 常量：从运行中服务与 web 符号链接实测派生；`expected_old` 做交叉核对。
2. jar 内容断言泛化为 `jar_checks`（本轮要钉住的新类/资源字节），不再硬编码请求编号相关类。
3. web 语义标记从 spec `web_markers` 读取，形态仍要求 UTF-8 原文 + 转义双保险。
4. drop-in 的 JVM 参数来自 spec `jvm_args`。
5. 其余动作（健康/鉴权探针、Flyway 签名、迁移清单 old==new、受保护单元核对、资产保留与原子切换、
   启动限速识别、deployment-failed 自动回滚、回执原子写）与手写脚本一致。

## 切流异常与应急回退

正常回退会在尚可服务的当前包上启动临时实例，核对成功才恢复前任。切回主路由的结果不确定时不再重启主进程，应核查实际流量和 `deployment-failed.json`。若临时实例仍承接流量，保持其运行，修复主服务、确认直连就绪和鉴权后再平滑回切。核对 `/run/zhongshu-v3-route/standby.inc`、本机上游标记、Nginx 工作进程及两个 PID，排空后才能停备用。

若当前包已崩溃且无法启动临时实例，常规 rollback 会中止。以下应急处置可能短时中断，须由值班人核准并执行。

1. 停止云端计时器，等执行器退出并保存原始回执与现场。由部署记录、活动 drop-in 顺序、前任 JAR 与 Web 的摘要、实际链接及数据库签名确认没有更新发布或迁移。任一不符立即停止。
2. 在持有发布锁且确认无其他写入的维护窗口，备份本轮 drop-in，仅将本轮回执指定的文件移出服务目录。核对恢复后的启动命令确实指向前任，使用 `systemctl daemon-reload`，清除主服务失败状态，启动或重启主服务。保留所有历史配置和备份。
3. 直连 48081 核对 PID、JAR、就绪、登录策略和匿名权限。原子恢复 `web-current` 到回执指定的前任目录。若仍有临时路由，移出覆盖文件并通过 `nginx -t` 后平滑重载。验证本机代理指向 48081、公网 API 和管理台资源后，再等待所有旧工作进程退出、停止临时服务、归档现场和未决记录。核对定时任务、其他服务和恢复结果后再启用轮询。禁止重放旧申请或自动恢复数据库备份。

## 已知边界

- CI 的 `delivery-lite` 轻量包中 `SHA256SUMS` 引用整包内容（轻量包里没有对应 tar）——
  spec 的 sha256 请以本地对**实际交付物**（jar、admin-web.tgz）计算为准，不要照抄 SHA256SUMS。
- 备份/恢复（`ops.py backup`）仍是独立步骤，不在本执行器范围内。
- 迁移仍按既有 owner 流程执行（`ops.py migrate` / 手工 owner 迁移），执行器只校验签名与清单，不执行迁移。
