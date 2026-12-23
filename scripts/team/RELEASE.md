# 众墅 V3 发布与审批

在 [V3 cloud release request](https://github.com/phlong026/zhongshu-ai-platform-v3/actions/workflows/cloud-release.yml) 选择最新一次运行，先核对摘要中的范围、配对构建编号、两条主线提交号和制品摘要。GitHub 记录申请结果，实际执行结果查看服务器发布回执。

## 哪些情况需要本人确认

| 申请 | GitHub 处理 | 云端处理 |
| --- | --- | --- |
| 仅文档、测试或部署工具等无应用变更 | 跳过发布 | 不获得上线授权 |
| 主线提交仅修改已审核的展示文件 | 只读检查后运行 `auto-display`，跳过 `approve` | 独立复核从线上版本到候选版本的累计差异，符合规则才能自动执行 |
| 其他应用变更，或自动放行证据不足 | `approve` 等待审批 | 核实仓库所有者的 `production` 审批 |
| 手工发起 `preflight` | 只预检 | 不切换版本 |
| 手工发起 `deploy`、`wechat`、`combined` | 均需本人审批 | 按批准的范围执行 |

自动申请只接受新产生的成功受保护主线配对构建。GitHub 检查对应分支最近一次更新、唯一配对来源和两端完整文件树。只接受单提交推送，或以原主线为第一父提交的常规 PR 合并。每个文件都须属于[展示文件清单](policy.py)，修改前后均为非空、至多 2 MiB 的普通非可执行文件。增加、删除、改名、权限变化、混入业务代码、链接或文件清单截断均无法自动放行。生产发布不沿用 PR 自动合并的授权。

后端主线对应 API 与管理台，小程序主线只申请上传微信开发版。缺少密钥或独立上传工具时保持待上传，不会自动提审、选择体验版或发布正式版。

## 手动审批与补发

1. 使用 `phlong026` 打开状态为 `Waiting` 的运行。现有 GitHub 会话有效时直接操作即可。会话失效或页面要求身份验证时，按页面要求重新验证。
2. 确认摘要与目标一致，点击 **Review deployments**，勾选 **production**，点击 **Approve and deploy**。这会授权生产操作。需要暂缓时保留待审批状态。
3. 若自动候选被云端的累计差异检查拦下、原申请超过两小时、主线更新或原申请已重跑，先核对实际部署结果和未决操作。确认没有未决切换后，使用 **Run workflow**，分支选 `main`，选择对应模式，填写同一份最新成功配对的运行编号、`main` 和 `backend-main` 完整提交号，再按第 2 步审批。无需重跑旧申请。
4. 以云端 `request-<运行编号>.json` 和实际 API、管理台、微信上传回执为准。已启动但尚未确认结果时，先查明是否已切换，禁止重复提交。

GitHub 规则依据见[部署环境与审批](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)、[仓库活动](https://docs.github.com/en/rest/repos/repos#list-repository-activities)和[文件树完整性](https://docs.github.com/en/rest/git/trees#get-a-tree)。
