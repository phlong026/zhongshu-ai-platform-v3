# 众墅 V3 发布与审批

在 [V3 cloud release request](https://github.com/phlong026/zhongshu-ai-platform-v3/actions/workflows/cloud-release.yml) 选择最新一次运行，先核对摘要中的范围、配对构建编号、两条主线提交号和制品摘要。GitHub 记录申请结果，实际执行结果查看服务器发布回执。

## 哪些情况需要本人确认

| 申请 | GitHub 处理 | 云端处理 |
| --- | --- | --- |
| 仅文档、测试或部署工具等无应用变更 | 跳过发布 | 不获得上线授权 |
| `main` 合入小程序代码、页面、资源或项目配置 | 只读检查后运行 `auto-wechat`，跳过 `approve` | 核实配对、源码、生产后端兼容性及上传条件，仅上传微信开发版 |
| `backend-main` 仅修改已审核的管理台展示文件 | 只读检查后运行 `auto-display`，跳过 `approve` | 独立复核从线上版本到候选版本的累计差异，符合规则才能自动执行 |
| 其他后端应用变更，或自动放行证据不足 | `approve` 等待审批 | 核实仓库所有者的 `production` 审批 |
| 手工发起 `preflight` | 只预检 | 不切换版本 |
| 手工发起 `deploy`、`wechat`、`combined` | 均需本人审批 | 按批准的范围执行 |

自动申请只接受新产生的成功受保护主线配对构建。GitHub 检查对应分支最近一次更新、唯一配对来源和变更前后的完整文件树。只接受单提交推送，或以原主线为第一父提交的常规 PR 合并。文件清单截断、摘要不符、重跑的配对或来源不明时均不自动放行。两个自动任务互斥，均无生产环境权限或微信密钥。PR 自动合并规则保持不变。

- 小程序允许新增、修改、删除和改名。差异中每个文件都必须是至多 16 MiB 的普通非可执行文件。仅修改文档、测试、脚本或工作流时跳过。缺少密钥或独立上传工具时保持待上传。
- 涉及微信的申请在 `check` 中生成 `wechat-source`，保留 1 天。工作流只检出校验脚本、Git 属性、`miniprogram/` 和 `project.config.json`。打包时禁止按需拉取其他 Git 对象，按已核验提交列出的路径生成 `wechat-source.tar.gz`。生成源码包不授予上传权限，手工申请和自动检查转人工的申请仍需审批。GitHub 无需微信上传密钥。
- 管理台自动发布仅允许修改[展示文件清单](policy.py)中的文件，修改前后均为非空、至多 2 MiB 的普通非可执行文件。增加、删除、改名、权限变化或混入业务代码均无法自动放行。

## 核对微信开发版

自动上传、手工 `wechat` 和 `combined` 均由云端核实本次申请的唯一源码包和配对清单。首次或缓存不可用时只取小程序专用包。之后按 SHA-256 复用内容，从目标提交补取缺失的文件，删除和改名以当前清单为准。源码包失效或校验失败时停止，不下载仓库归档。工作流和云端 `trust.py` 中的控制文件指纹要配套更新。

1. 在 GitHub 运行摘要核对 `MODE`、配对提交号和对应的自动任务或审批结果。此时仅表示申请已通过检查。
2. 核对云端回执 `wechat_uploaded`、版本号与前端提交号，再到微信公众平台的「版本管理」查看开发版本。若上传已启动但未确认，先按版本号和提交备注核对微信记录，避免重复上传。
3. 需要体验版时由管理员手动选择。提审和正式发布均由管理员在微信公众平台手动操作。

云端回执中的 `source_transport` 分为首次取专用包 `archive`、只补差异 `incremental` 和全部复用 `cache`。`source_reused` 表示复用的文件数，`source_bytes` 只统计成功取回的源码正文，不含配对验收、元数据请求、失败重试和微信 SDK 上传流量。

## 手动审批与补发

1. 使用 `phlong026` 打开状态为 `Waiting` 的运行。现有 GitHub 会话有效时直接操作即可。会话失效或页面要求身份验证时，按页面要求重新验证。
2. 确认摘要与目标一致，点击 **Review deployments**，勾选 **production**，点击 **Approve and deploy**。这会授权生产操作。需要暂缓时保留待审批状态。
3. 若自动候选被云端的累计差异检查拦下、原申请超过两小时、主线更新或原申请已重跑，先核对实际部署结果和未决操作。确认没有未决切换后，使用 **Run workflow**，分支选 `main`，选择对应模式，填写同一份最新成功配对的运行编号、`main` 和 `backend-main` 完整提交号，再按第 2 步审批。无需重跑旧申请。
4. 以云端 `request-<运行编号>.json` 和实际 API、管理台、微信上传回执为准。已启动但尚未确认结果时，先查明是否已切换，禁止重复提交。

GitHub 规则依据见[部署环境与审批](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)、[仓库活动](https://docs.github.com/en/rest/repos/repos#list-repository-activities)和[文件树完整性](https://docs.github.com/en/rest/git/trees#get-a-tree)。
