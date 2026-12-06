# 工程节点实际开始与门槛缺项

## 节点日期和写入

有工程写权限的当前工程负责人或指派工程师可对当前施工节点调用
\`POST /franchise/engineering/{projectId}/nodes/{nodeId}/start\`，提交 \`{"date":"YYYY-MM-DD"}\`
和 \`Idempotency-Key\`。同主体、同项目、同节点、同日期、同键重试复用原命令，变更输入须使用新键。
已经写入的日期保留为现场事实。实际开始须在上海业务日今天及以前，且处于项目实际开工、
前序节点完工和已登记现场记录所约束的时间区间。原工程正式开工仍通过 \`/{projectId}/start\`。
归档和交付后沿用节点写入限制。

工程详情与施工计划的节点行增加 \`actualStartedAt\`、\`baselineStartDate\`、\`startDeviationDays\`。
基线开始取首次留存的计划日期，改期只改当前计划。历史普通节点可没有实际开始事实。
完工及更正须尊重已有开始事实，后继节点已有实际开始时禁止撤回前序节点完成。
已完工且延期的节点可补记归因与处理复盘，责任人仍须具有有效项目任职，完工事实保持原值。

## 门槛失败响应

节点完成材料门槛保留 \`1115000007\`。交付先决顺序保留 \`1115000009\`，
材料或资金门槛保留 \`1115000007\`。授权校验通过后，相关失败响应增加 \`data.blockers\`。

| \`kind\` | 定位和业务字段 |
| --- | --- |
| \`start\` | 项目正式开工 |
| \`node\` | \`nodeId\`、\`name\`、\`milestone\` |
| \`material\` | \`nodeId\`、\`materialPlanId\`、\`materialId\`、\`supplyId\`、\`name\`、\`spec\`、\`unit\`、\`requiredQuantity\`、\`qualifiedQuantity\`、\`shortfallQuantity\`、\`qualityPending\` |
| \`installment\` | \`installmentId\`、\`name\`、\`expectedCents\`、\`netReceivedCents\`、\`shortfallCents\` |
| \`legacy-payment\` | 未关联合同的历史项目款项原总账，返回收款缺额 |

编号为不透明字符串。款项金额字段使用工程款项现有可见范围，合同期次按冻结合同原编号单独核对
实际净收款，保留 \`after_delivery\` 为真的期次供交付后办理。材料合格量与质检状态沿用现有门槛。

## 数据迁移和回退

\`V20261206.1510\` 对原节点增两列可空日期。从首份有效日期快照恢复基线开始，
正式开工节点可复用项目实际开工事实，普通节点历史实际开始留空。
应用回滚时可保留新增列。尚无普通节点开始事实时可使用对应 undo 撤销结构。
已有节点开始事实时 undo 拒绝删除列，以便保留此前登记的现场数据。
