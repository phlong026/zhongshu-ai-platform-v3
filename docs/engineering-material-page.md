# 工程材料供货分页

`GET /admin-api/franchise/engineering/materials/page` 需要 `franchise:engineering:query`。查询范围与工程列表一致。工程岗位只查当前组织中本人负责或获指派的项目，财务和负责人岗位按现行组织权限查看。

- `state` 取 `pending`、`confirm` 或 `received`，默认 `pending`。
- `page` 从 1 起，`pageSize` 默认 20，最大 100。可按 `projectStatus` 筛选，并用 `keyword` 搜索工程、客户、城市、材料名称或规格。
- `items` 返回所选状态的供货事项，`counts` 返回同一查询范围内三个状态的数量，`hasMore` 表示本栏还有下一页。行号以 `supplyId` 为准，另返回 `projectId`、`materialPlanId`、`materialId` 以便打开原单。
- 已取消的材料或供货事项可在项目材料历史查阅。活动材料先校验采购缺项，采购齐全后再比较累计合格实收与需用量。列表按关联节点计划开工日升序排，未排期置底，同日按供货事项编号排。
- `termsMissing` 可包含 `SUPPLIER`、`UNIT_PRICE` 或 `BASIS`。列表仅返回缺项、数量和工程排期等材料事实。项目材料汇总同样提供缺项，采购金额、付款金额和原财务应付编号按财务角色隔离。
- `expectedArrivalDate` 可为空，仅供工程安排参考。催到货继续写原材料计划单，使用 `materialPlanId` 和必填联系说明，可选日期沿用 `promiseDate` 字段。到货凭据沿用 `ENG_SITE_PHOTO`。
