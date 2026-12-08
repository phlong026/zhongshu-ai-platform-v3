# 开发事项 43 验收记录

项目组事项 42。小程序基线为 `6f374a67f4aa5dd6a8c8f2c40af19d632370a5f8`。Java 配对核验基线为 `0339dc025908e52cca4f733ab5b2482c0b30e40a`。最终配对的小程序完整提交见 PR。小程序使用独立的微信开发者工具项目副本与本地合成接口。Java 使用该提交的临时归档副本及隔离 PostgreSQL 17.12。

## 四处复现和回归

| 路径 | 根因与验收 | 合成画面 |
| --- | --- | --- |
| 账号密码登录 | 账号行后有独立的常驻说明节点和外边距。移除两处后，输入项、记住账号、忘记账号、微信登录及输入和认证错误反馈仍走原流程。 | [改前](before/login.png) · [改后](after/login.png) |
| 工程项目 → 现场整改与复验 → 待复验原单 | 项目、期限、连续处理说明和操作挤在同一张卡片，三种操作使用同一种浅色按钮。将原单信息、逐条历史和办理区分组，提升文字对比和按钮高度。回归登记、分派、提交复验、退回后重提、通过销项、失败保留说明及只读。 | [历史改前](before/rectification.png) · [历史改后](after/rectification.png) · [办理区改前](before/rectification-actions.png) · [办理区改后](after/rectification-actions.png) |
| 工程项目 → 进度与现场 → 正式开工 | 原页把下一条导航当作阻塞理由，缺少开工条件的来源和状态。查阅岗位仅看到施工计划入口，`0 / 12` 容易被误读为开工门槛。项目主页提供开工要求入口，开工页按项目字段说明准备、计划日期、可核实的合同和开工前款项，并提示只读权限。 | [主页改前](before/overview.png) · [主页改后](after/overview.png) · [原开工页](before/start.png) · [开工要求](after/start.png) · [只读主页](after/overview-readonly.png) · [只读开工要求](after/start-readonly.png) |
| 开工准备 → 施工计划 → 展开正式开工 | 原生日期控件约 31 CSS px 高，标签和值集中在行尾，禁用时仍显示「选择日期」。合成有权岗位的旧控件可打开原生弹层，查阅岗位禁用符合原权限。修复后标签、值与整行使用同一个高至少 44 CSS px 的原生 picker，只读空值显示「未排期」。回归同日写入 START 起止、普通节点分别选起止、取消保留日期、保存后从接口回显、只读禁用。 | [改前](before/picker.png) · [改后](after/picker.png) · [原生日期弹层](after/native-wheel-open.png) · [保存回显](after/picker-saved.png) · [只读节点](after/picker-readonly.png) |

模拟器窗口为 375 × 812 CSS px。通过和退回按钮由约 17 CSS px 增至 44 CSS px。对合成工程实际操作原生日期弹层，在标签和行内空白处打开后移动日期轮并确认，START 起止读回同一日期。再移动日期轮并取消，原日期保留。断言、读取和写入均指向合成数据。附件原图未纳入验收材料。[日期轮确认](after/native-wheel-confirmed.png) · [取消保留日期](after/native-wheel-cancelled.png)

## 实际开工与施工进度

- 工程项目和进度与现场使用项目详情与施工节点。计数为已完成节点数 / 节点总数，包含正式开工 START，表示施工进度。远期节点可后补，与开工校验独立。
- 「开工准备」页为 `pages/build/record/index?view=prepare`。读取项目的 `preparedAt`、`preparedNote`、`preparedWorkers`、原施工计划与正式付款计划。正式合同分支提交 `paymentPlanVersion`、`workers`、`note`、`nodes`，旧手工分支按原合同提交 `total`、`signAfter`、`baseDone`、`capDone`、`contractAssetId` 等字段。准备说明必填，班组选填。准备可以先保存，随后用「项目与施工计划」保存计划日期。
- 写操作要求 `franchise:engineering:write`、同组织、项目经理或指派的工程人员本人，且未交付、未归档。小程序沿用门店工程人员或项目经理的写入口判断。详情与付款查询另需 `franchise:engineering:query`。同组织可读不等于可办理，付款读取及字段由后端按岗位与工程归属授权。
- `POST /franchise/engineering/{id}/start` 要求已保存准备、没有实际开工记录、唯一 START 节点使用同一个计划起止日。实际开工日期不晚于上海时区当天，说明可空且最多 1000 字符，提交一份本组织已验收的 `ENG_SITE_PHOTO` 或 `ENG_DRAWING`。四通一平、业主确认、项目经理确认是现场记录的可选说明。
- 后端核对关联正式合同有效、确认版本一致，并逐期核对签约时和开工前应收的净到账。没有统一阶段余额时走历史 `SIGN_AFTER`。正式开工成功保存原单并将项目转为在建。款项字段脱敏、缺失或版本不能对应时，页面只显示暂无法核实。开工 POST 引用的通用资金或材料门禁错误在此路径指资金，材料门禁用于其他施工节点操作。

规则见后端 `EngPlanController`、`EngProjectService`、`EngPlanService.start`、`EngPlanService.requireStartGate`、`EngPaymentDates.beforeStart`、`EngCollectionService.summary`。历史依据见 [计划和节点 #349](https://github.com/phlong026/zhongshu-ai-platform-v3/pull/349)、[小程序计划日期 #350](https://github.com/phlong026/zhongshu-ai-platform-v3/pull/350)、[现场说明 #263](https://github.com/phlong026/zhongshu-ai-platform-v3/pull/263)、[合同补关联 #351](https://github.com/phlong026/zhongshu-ai-platform-v3/pull/351)、[历史收款 #429](https://github.com/phlong026/zhongshu-ai-platform-v3/pull/429)、[工程收款汇总 #431](https://github.com/phlong026/zhongshu-ai-platform-v3/pull/431)。

## Java 隔离对照

在真实 Spring 控制器和隔离 PostgreSQL 运行，同一案例的 GET 和 POST 使用同一合成工程、经办人及前置状态。以下均为 HTTP 200，差异见业务 code。表中为合成金额，单位为分。

| 合成案例 | GET `/{id}/collections` | POST `/{id}/start` |
| --- | --- | --- |
| 从未关联合同，旧账登记已足额 | code 0，`SIGN_AFTER` 应收 / 已核实 / 剩余为 4300 / 4300 / 0 | 1115000007，门禁未满足（资金或材料条件未收齐） |
| 曾有已签关联合同，之后作废 | code 0，`stages=[]` | 1115000001，统一建房合同已失效，请核对合同后再开工 |
| 有效合同，尚未保存准备 | code 0，开工前阶段 40000 / 0 / 40000 | 1115000001，请先完成开工准备并填写计划开工日期 |
| 有效合同，已准备，开工前阶段未足额 | code 0，开工前阶段 40000 / 0 / 40000 | 1115000007，门禁未满足（资金或材料条件未收齐） |
| 有效合同已足额，老板查阅岗位 | code 0，开工前阶段 40000 / 40000 / 0 | 1115000000，当前岗位无权操作该工程 |
| 同一足额工程，项目工程经办人 | code 0，开工前阶段 40000 / 40000 / 0 | code 0，`IN_PROGRESS` |

现有 Java 门禁、凭据、共同负责人可见性及有效合同开工共 5 例通过。隔离对照与收款期次权限 2 例通过。历史汇总会纳入符合条件的旧账，缺少关联合同时写侧将已确认额视为零。仍需负责人用实际原合同、财务原单确认从未关联合同的历史政策。若确认此类工程应使用旧账，后端配套范围为该分支的核算来源和授权后的权威结果，沿用作废合同拒绝和实际提交复核。此 PR 沿用现有写侧及发布配置。

## 本地回归

- `npm run check`、`npm run check:role-homes`、`npm run check:packages`。
- `npm run check:mini-readiness:native -- after <输出目录>`。在独立微信开发者工具副本中将 `miniprogram/config/env.js` 的 `API_BASE` 设为 `http://127.0.0.1:19443`，使用 19444 自动化端口。合成服务监听回环地址。
