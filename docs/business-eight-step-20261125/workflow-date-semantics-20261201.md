# 八步跟进的日期口径（2026-12-01）

> 小程序侧改动随 [#499](https://github.com/phlong026/zhongshu-ai-platform-v3/pull/499) 合入 main（`84b7c162`），后端时间线排序随 [#500](https://github.com/phlong026/zhongshu-ai-platform-v3/pull/500) 合入 backend-main（`00ef224d`）。本文件是日期口径的正式记录；后端侧配套说明见 backend-main 分支 `平台程序/docs/workflow-date-semantics-20261201.md`。

设计原则对标行业惯例（Salesforce / HubSpot / 明源云）：**界面与报表上出现的所有"日期"只回答"这件事哪天发生的"；系统什么时候记录的，只出现在时间线流水和审计里**。业务日期与录入时间分离、补录显式标注、计划与实际成对。

## 四个时间字段的分工

| 字段 | 语义 | 规则 |
| --- | --- | --- |
| `occurredOn` | 业务发生日（员工可填） | 不能晚于今天；可补录过去的日期；保存草稿可不填，完成步骤必填 |
| `completedAt` | 系统完成打点 | 点「完成步骤」时服务器写 CURRENT_TIMESTAMP；仅保存不写；重新办理清空 |
| `nextFollowOn` | 下次跟进约定 | 不能早于今天；只在显式填写时同步客户表 `next_visit_date`（客户级投影） |
| `createdAt` | 事件流水时间 | 每次保存/完成/跳过/重开/补充/改状态记一条，只增不改，时间线按它展示录入时刻 |

第 7 步（合同签约）与第 8 步（开工大吉）不人工办理：发生日期取业务事实日期（合同签署日、工程实际开工日），且没有完成时间戳——后端注释原话 "source domains store an actual date, not a fabricated completion timestamp"。

## 已落地的展示约定

- **节点化日期标签**：表单与记录详情的日期标签按步骤命名（邀约日期/讲解日期/选型日期/带看日期/测量日期/报价日期），签约、开工兜底「发生日期」。出口唯一：`model.STEPS[].dateLabel` 与 `model.dateLabel(code)`；字段与 API 未动。
- **补录徽标**：业务日期早于录入日的记录标「补录」，共三处——八步页记录列表、记录详情弹层、客户工作区时间线。判定在前端 `model.records()` 与 `timelineView()`（`occurredOn < createdText 日期`）。
- **时间线按业务发生日排序**：后端 `TIMELINE` SQL 由 `created_at DESC` 改为 `COALESCE(occurred_on, 录入日) DESC, created_at DESC, id DESC`——补录的历史记录落回对应日期区段，不再浮在最新位置；无发生日的补充记录按录入日补位。客户端时间线行首相应显示业务发生日（MM-DD），无业务日期时回退录入时刻。
- **邀约成对核对**：邀约步骤展示「约定到店 × 实际到店」。实际到店取第 2 步店面讲解的发生日期（推导，见下节）；约定时间已过且未讲解时提示确认改期或标记流失。

## P2 决策：实际到店用推导式，不加独立字段

邀约的「实际到店」直接取第 2 步店面讲解的 `occurredOn`（`model.invitationView`）——讲解必然发生在到店之后，第 2 步完成即实际到店成立。

不加 `visitedAt` 之类独立字段的原因：那会造成第二个写入点，产生「actual 已填但讲解未完成」的矛盾态，引入新的数据不一致与理解误会，与本次「消除误会」的目标相悖。

**升级条件**：运营要独立考核「实际到店登记」这个动作本身（而非到店事实）时，再加字段方案。爽约识别口径 = 约定时间已过 && 第 2 步未完成（`invitationView.overdue`）。

## 兼容与发版顺序

后端先上、小程序后发（与 20261126 八步升级先例一致）：

- 新后端 + 旧前端：时间线排序变化对旧前端表现为顺序变化，字段与结构无变化，完全兼容。
- 新前端 + 旧后端：时间线仍按录入序返回，补录记录会显示在顶部但已带补录徽标，可用但体验不完整。

## 验证结果

- 小程序 `npm run check:customer-flow`：89 pass（新增节点命名、补录判定、邀约三态、时间线补录用例；断言按设备时区无关方式编写，UTC 下复核通过）。
- 后端 `CustomerWorkflowIntegrationTest`：35 pass（本地 Testcontainers PostgreSQL），含新增 `timelineOrdersByBusinessDateSoBackdatedRowsFallIntoTheirDay`（后录入但发生日更早的记录落回旧日期区段）。既有 `timelineMerges...` 用例数据全同日，新旧口径顺序一致，无需改动。
- 无数据库迁移。CI（Frontend CI + Paired verification，含 rehearse 演练）全绿后合并。
