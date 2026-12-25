# 众墅之家 V3 云端发布

开发人员提交分支和 PR。两条受保护主线各自运行普通检查和配对演练。云主机按分钟主动读取 GitHub，无需从个人电脑传包，不开放部署端口，也不在生产机运行 GitHub PR 任务。

## 合并后怎样发布

1. 在 [Actions](https://github.com/phlong026/zhongshu-ai-platform-v3/actions) 查看对应主线的检查与配对结果。服务器只接受两条主线当前完整提交号、同一次成功 push 的唯一有效 `delivery-lite`，并核对包内配对、验收记录、审核过的工作流与工具版本。单独一个绿色 PR 不能作为生产依据。
2. [V3 cloud release request](https://github.com/phlong026/zhongshu-ai-platform-v3/actions/workflows/cloud-release.yml) 接受任一主线的 PR 合并。普通变更无需生产审批，数据库结构或迁移变更保留确认。两条主线都合入变更时，共用当前配对。文档、工具和测试也会触发检查，没有待发布的应用差异就返回 `unchanged`。
3. 需要审批的生产变更由所有者在有效登录会话中打开 Waiting 的运行，核对范围、两条主线、配对运行和摘要，点击 **Review deployments**，选中 **production**，再点 **Approve and deploy**。手动 `preflight` 仅预检，无需审批。`deploy` 切换服务与管理台，`wechat` 只上传开发版，`combined` 先验证后端部署，再尝试上传。缺密钥或未经审核的上传工具会停在待上传。受保护主线的自动申请按下述规则复核。
4. 云端在当前 `main` 提交最近 50 个运行中，核对最近一批自动申请。按原配对构建编号选择当前成功配对，避免较早构建延迟结束时覆盖新配对。同一配对的后端数据库审批只对该配对有效。手动申请隔开前后批次，不回退使用旧的手动审批。凭据录入前、超过两小时、重跑、制品替换、来源不明或主线前进的申请均不能执行。备份后和上传前再次核对。
5. 查看服务器回执。Actions 的审批任务成功只能证明申请已完成。生产机下载、预检、备份和执行各有自己的结果。人工申请获批前服务器最多预检。数据库迁移资源必须与线上相同，涉及迁移的版本需独立演练及人工安排。

服务器检查累计差异时，仅对与已审核指纹完全一致、原路径修改的恢复工具和恢复权限脚本单独核对。自动部署不会执行恢复脚本。脚本再次改动必须重新审核，业务库结构或迁移变更仍需人工确认。

## 双主线自动发布

过期自动申请的 `check` 成功且 `auto-release`、`approve` 均跳过时，控制器继续查找同批有效配对，不使用更早的手动审批。任务缺失、失败或身份不符时不能按跳过处理。若在切换或上传前复核发现受保护主线已更新，本轮记录 `skipped`，下轮检查最新申请。校验错误与实际执行失败仍按异常处理。

GitHub 首次运行的 `check` 和 `auto-release` 必须成功，`approve` 跳过。控制器固定工作流、门禁和策略指纹，分别对比实际运行的后端提交、`wechat-last-upload.json` 中最近一次成功上传的小程序提交。后端清单里的前端提交只表示配对版本。两端积压的应用变更按下表处理。

| 待发布 | 执行范围 |
| --- | --- |
| 只有小程序 | `wechat` 先预检后端兼容性，仅上传微信开发版 |
| 只有 API 或管理台 | `deploy` 增量部署后端与管理台 |
| 两端 | `combined` 先准备微信源码，后端部署并通过健康检查后再上传 |
| 两端都没有 | `unchanged` 记录回执，不重复切换或上传 |

涉及数据库结构的后端申请须经所有者确认，`approve` 成功且 `auto-release` 跳过。审核范围为同一配对的待发布变更。显式手动申请仍按所选模式执行。任何申请都不会代替数据库迁移操作。

自动上传、手动补传和联合发布共用[小程序增量取包流程](WECHAT.md#增量准备小程序源码)。首次只下载小程序专用包，此后复用已核实的内容。后端健康后先持久化 `request-<编号>.backend.json`。上传尚未开始时，下一轮按实际版本补传。若同一申请恢复，已部署回执还须与运行版本和目录匹配。若已开始且结果未确认，保留 `inflight.json` 并停止重试。按记录的版本和机器人核对公众平台。

## 生产切换与数据库确认

控制器独立核对从生产版本到候选版本连续的 PR 合并记录（最近 100 条内）、完整文件树和累计差异。直接推送、比较达到 300 项、特殊文件、证据不足均不能自动部署。业务 JAR 可以更新。必须先验证增量包摘要、候选清单、前任摘要、迁移资源、Flyway 历史及健康状态，并只读复核应用角色的建表权限、角色继承和对象所有权，再备份数据库并验证备份目录，重新核对主线、授权和线上前任，最后切换并验证健康。切换失败走原有恢复流程。

涉及 SQL、迁移目录、数据库回调、结构初始化配置或检测到的内嵌 DDL 时保留人工确认。若制品内迁移资源与生产不一致，人工批准 GitHub 申请也不会自动执行迁移。须先独立演练，人工安排数据库变更和匹配的发布基线。核实 `request-<运行编号>.json` 中 `authorization=auto-release` 或 `schema-approved`，以及 `backend_status` 和 `wechat_status`，并比对实际运行版本。

`manual_release_required` 表示没有切换。先核对原因及未决状态，再在上述工作流选 **Run workflow**，以 `main` 新建申请，填写最新配对编号、两个完整 SHA 和相应模式。不要重跑旧申请。微信还须核对后台版本，缺密钥或未启用隔离 SDK 时只记录待上传。任何流程都不会自动提审或正式发布微信版本。

## 分模块传输和复核

配对演练保留完整离线包和原有七项 `delivery-lite`。同一运行额外生成 `delivery-index`，内含五份原始验收资料和 `modules.json`。索引绑定 GitHub 返回的完整制品编号和 SHA-256。第 2 版索引在管理台文件清单和 JAR 大小之外，按存储顺序记录每段 JAR 原始字节的长度和 SHA-256。记录最多 32,768 条，长度之和必须与 JAR 大小一致，索引文件上限 4 MiB。两条主线都使用固定的[打包程序](pack_modules.py)。GitHub 申请端仍独立验证完整包，增量仅用于 GitHub 向生产主机传输。

1. 自动预检、人工预检和发布共用[增量传输](incremental.py)。云端先核实运行、摘要、工具指纹、配对版本、交接及迁移回退证据。双主线申请缺少索引时停止。手工模式仍兼容无索引的旧包，必须满足当前固定的信任指纹。新旧控制器和工作流的指纹不能混用。索引重复、失效、与原包不符或校验失败时停止。
2. 在私有临时文件重建原 ZIP。优先复用与候选摘要完全一致的线上或缓存 JAR。否则按长度和摘要复用线上 JAR 中的原始记录，仅从本次制品读取缺失区间与必要的 ZIP 元数据。对 `BOOT-INF/lib/` 下以 yudao 或 zhongshu 开头、未压缩且不超过 12 MiB 的模块再细分一层，支持单个 class 和资源文件复用。其他依赖按整个条目处理。旧版索引或缺少可用基线时可能下载整个 JAR。管理台按清单逐文件核实，重建确定性的 gzip 成员。管理台旧散列资源按现有执行器规则保留，不在原目录覆盖或清理文件。
3. 重建后仍核验 GitHub 完整 ZIP 摘要，随后从独立快照验证七个条目、JAR、管理台全部文件和小程序清单。备份、审批复核、数据库迁移检查、切流与回滚流程保持不变。仅微信上传及预检均不切换线上服务。
4. 回执 `transfer.transport` 取值 `modules`、`cache` 或 `full`。用 `full_bytes` 与 `download_bytes` 对比完整包和成功下载的制品正文。模块模式另记 `index_bytes`、`range_bytes`、`jar_reused`、`web_reused` 和 `web_files`。`elapsed_ms` 包括取包、重组及来源校验，不含后面的执行器预检。微信源码另记 `source_transport`、`source_reused` 和 `source_bytes`。计数不含元数据请求、协议头或失败重试流量。


GitHub 元数据优先使用 gzip，对解压后的响应设上限。服务器最多并行读取 8 个 512 KiB 的分段，逐段检查 HTTP 206、字节区间和长度。下载地址只在内存短暂使用，过期时由服务器凭只读令牌重新申请。临时中断只重试受影响的请求，单段最多 3 次。超时、来源变化、范围异常或整包 SHA-256 不符都停止。实际时长取决于线路、制品大小和配对验收时长，计时器间隔不等于部署完成时间。

最近一次新索引传输的摘要、构建身份、流量与耗时保存在 `last-transfer.json`，同包缓存命中不会覆盖首次记录。`jar_source` 分为线上文件 `live`、旧包内字节 `cache`、按记录复用 `records` 和整份拉取 `download`。`jar_records` 与 `jar_reused_records` 统计总记录和复用记录数，包含目录及头部。`jar_reused_bytes` 与 `jar_download_bytes` 分别是可复用与缺失的 JAR 字节数。计算实际制品下载量用 `download_bytes`，其中还包括索引、尾部探测及其余区间。该记录仅用于缓存核验，不会授权发布。若因 `migration_change_requires_manual_release` 拦截，须另行安排迁移演练与审批。相同版本下次轮询仍会校验原包和重复预检，不需要再下载候选 JAR。

状态目录最多缓存一个经过验证的 delivery.zip，审批后可复用同一摘要的制品，仍然重新核对来源、版本、验收记录和文件摘要。若缓存损坏，先停用定时器并等待服务结束，将损坏的缓存移出状态目录后再重新申请。请保留所有执行回执与未决记录。

## 主机维护

- 前置环境沿用 [B 发布执行器](../RELEASE_EXECUTOR.md)，要求 systemd、Docker、Python 3.12 以上和独立的 B 发布目录。服务器环境、仓库 ID、所有者、审批环境 ID 和 Git 对象固定在已审核的程序中。主线 workflow、配对工具或环境重建时，先对照 [trust.py](trust.py) 和 [github_source.py](github_source.py) 复审更新。程序不会从构建包更新自己。
- 从已审核的提交取本目录中的 `bridge.py`、`cloud.py`、`enroll.py`、`github_source.py`、`incremental.py`、`pack_modules.py`、`mini_source.py`、`prepare.py`、`rehearse.py`、`trust.py`、`wx_worker.py`、`wechat.cjs`，另取上级的 `release_executor.py` 和小程序主线的 `scripts/team/policy.py`。核对文件清单与独立计算的 SHA-256 后，放到 `/opt/zhongshu-v3-cloud`。目录及父目录由 root 管理，权限 0755，文件 root 所有、单链接普通文件、0644，禁止符号链接或其他用户写入。每次升级停计时器、等待服务退出、保留原版本、重新校验再切换。
- 在主机创建仅 root 可访问的空目录，使用已审核的 `python3 -I -B install_bridge.py <目录>` 从当前服务和站点生成临时单元及路由。主单元和生成内容均可能含敏感参数，禁止输出或带离主机。保存原配置，确认端口 48082 未用、无未决路由、补充组和上传目录权限一致。临时服务不设开机启动，安装到 `/etc/systemd/system/zhongshu-v3-standby.service`。站点仍默认指向 48081，临时覆盖仅存在于 `/run/zhongshu-v3-route/`。执行 `systemd-analyze verify` 和 `nginx -t` 后平滑重载，检查本机 HTTPS 上游标记和公网无此标记。失败则恢复备份并复核旧服务。
- 将本目录的 service 和 timer 安装到 `/etc/systemd/system/`。预先核对可写路径、状态目录权限和真实服务名。状态保存在 `/var/lib/zhongshu-v3-cloud`，仅 root 可读写。按[凭据说明](ENROLL.md)单独录入单仓只读凭据。服务端不接收 GitHub 管理员凭据、SSH 私钥或来自请求的 shell 命令。
- 微信上传以独立动态用户运行。先完成[微信工具审查](WECHAT.md)、固定出口与白名单验证，才允许在安装目录部署锁定 SDK 并由 root 创建 `allow-wechat`。不得在生产服务中在线安装依赖。未配置时不影响后端申请。上传开发版不包含选体验版、提交审核或正式发布。

```sh
sudo systemd-analyze verify /etc/systemd/system/zhongshu-v3-cloud.{service,timer}
sudo systemctl daemon-reload
sudo systemctl enable --now zhongshu-v3-cloud.timer
sudo systemctl start zhongshu-v3-cloud.service
sudo cat /var/lib/zhongshu-v3-cloud/status.json
```

## 无中断切换与限制

后端候选先在本机 48082 启动，停用定时器、Quartz、WebSocket 和 Flyway。验证就绪、登录策略、匿名鉴权及本次启动的调度隔离日志后，Nginx 平滑切入。等原工作进程退出再重启 48081，直连验证主进程，原子切换管理台并保留旧散列资源。回切 48081 后再次等待旧连接结束才停临时进程，并复核主进程身份和代理接口。回执 `handover` 记录临时 PID 及两次排空时间。

这条路径覆盖单机发布期间兼容的 HTTP 请求。定时任务短暂停顿，进程内分片上传和长连接可能需要重试，不覆盖整机故障。超过 135 秒的工作进程排空、进程标识异常或入口不健康都会中止切换或保留服务供核对，禁止强杀仍在服务的进程。数据库迁移独立安排。

## 核验与恢复

- `github_credentials_pending` 等待只读凭据，`unchanged` 没有需要预检的变更，`preflight_passed` 表示预检通过，`deployed` 表示后端和管理台已完成切换，`wechat_pending` 与 `wechat_uploaded` 分别表示待上传与上传成功。联合申请分别记录 `backend_status` 和 `wechat_status`。详细记录为 `pair-*.json` 和 `request-*.json`。
- `waiting_ci` 表示正在等待主线 CI 或配对构建。可在 `status.json` 查看 `reason`、GitHub 运行编号 `ci_run` 和运行状态 `ci_status`。本轮正常退出，保留申请，定时器下轮重新检查。多项检查并行时，已发现的失败优先报告。
- `blocked` 时先核对原因。检查结束但未通过、来源证据缺失或冲突、磁盘不足等异常均会阻止切换。以当前生产包演练时，先从受信 GitHub 会话验证构建和摘要，按 [prepare.py](PREPARE.md) 核对输入。使用 `sudo python3 -I -B /opt/zhongshu-v3-cloud/rehearse.py "$CURRENT_ZIP" < candidate.json`，输入只含已核实的 package、tree 和 web_tree。演练校验当前进程、Web、API、迁移和受保护服务，不备份、切换或上传。
- 实际切换前用 pg_dump 建立私有备份并检查目录。切换由原执行器上锁、检查、切换和故障恢复。保留前任版本、发布目录、数据库备份和执行器回执。例行核对容量，程序不自行清理历史版本。
- 停止新任务用 `sudo systemctl disable --now zhongshu-v3-cloud.timer`，等待正在执行的服务自然结束。若出现 `manual_reconciliation_required`，先核对 `inflight.json`、请求号、实际进程、Web 指向、发布目录中的 deployment 或 deployment-failed 回执以及微信记录。切换中断或上传结果不明时禁止盲目重试。确认实际状态并归档未决记录后，使用新的审批请求。若需回退已切换的应用，先确认没有后续部署，按[执行器回退步骤](../RELEASE_EXECUTOR.md)操作。数据库和微信版本需分别处置。

## 离线测试

在 `平台程序/deploy/platform` 目录执行。测试使用临时目录与模拟接口，真实下载、生产切换与微信上传需分别验证。

```sh
python3 -I -B -m unittest discover -s cloud
python3 -B -m unittest test_release_executor
node --test cloud/test_wechat.cjs
```
