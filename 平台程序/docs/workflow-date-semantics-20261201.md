# 八步跟进的日期口径——后端侧（2026-12-01）

> 口径总纲与小程序侧改动见 main 分支 `docs/business-eight-step-20261125/workflow-date-semantics-20261201.md`（PR #499）。本文件只记录后端改动、排序口径与验证结果。

## 改动（[#500](https://github.com/phlong026/zhongshu-ai-platform-v3/pull/500)，合入 backend-main `00ef224d`）

`franchise-crm` 的 `CustomerWorkflowReadService.TIMELINE`（客户跟进时间线，三源合并：八步事件、步骤补充记录、升级前普通跟进）：

- 排序由 `created_at DESC, id DESC`（录入先后）改为 `COALESCE(occurred_on, (created_at AT TIME ZONE 'Asia/Shanghai')::date) DESC, created_at DESC, id DESC`。
- 口径：时间线回答「哪天发生的」——业务发生日优先，补录的历史记录落回对应日期区段；无发生日的补充记录按录入日补位，同日内仍按录入先后稳定排序。
- `created_at` 是 `timestamptz`，用 `AT TIME ZONE 'Asia/Shanghai'` 取北京时间日期，与项目「统一经营月份为北京时间」口径一致。
- 小程序端据此把「发生日期早于录入日」的行标注补录，时间线行首显示业务发生日。

其余时间语义不变：`occurredOn` ≤ 今天、完成必填；`completedAt` 完成时打点、重开即清，第 7/8 步（签约/开工）由业务事实驱动、无完成时间戳；`nextFollowOn` ≥ 今天且只在显式填写时同步客户 `next_visit_date`。

## 兼容

- 无数据库迁移；纯查询排序变化，API 契约不变。
- 旧前端（未发布 #499 的小程序版本）读到的顺序变为发生日序，行内仍显示录入时刻——可用；建议后端先上、小程序后发。

## 验证

- `CustomerWorkflowIntegrationTest` 35 pass（本地 Testcontainers PostgreSQL），含新增 `timelineOrdersByBusinessDateSoBackdatedRowsFallIntoTheirDay`：后录入但发生日更早的记录按发生日落位。既有 `timelineMergesStepsSupplementsConsultsAndLegacyFollows` 数据全同日，新旧口径顺序一致，未改断言。
- CI（Backend CI + Paired verification，含 rehearse）全绿后合并。
