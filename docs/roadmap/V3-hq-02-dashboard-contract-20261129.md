# HQ-02 总部经营看板接口契约

依据 V3-headquarters-management-plan-20261129.md §4–7；从 HQ-01 合并提交 `5c81b8a18b50ae33d08f7e384769fff7a45c3cb9` 继承真实使用事实。

## GET /admin-api/platform/headquarters/dashboard
- 参数：可选 brandId（当前租户真实品牌 ID）、period（YYYY-MM，默认北京时间本月，不能选择未来月份，支持 1900 年起）。
- 仅当前有效 headquarters/hq-admin。沿用 HeadquartersReadGuard 的实际登录、租户、任职和组织检查；额外限制岗位。读取完成后重新检查授权门店集合。旧财务、总部查询及写入端点不变。
- 返回 CommonResult.data：readOnly、scope、platform、business、engineering、trends、franchisePreview、dataQuality。字段以 HeadquartersDashboardModel 为准，ID 与合同金额分使用十进制字符串。

## 数据口径
- 分母为当前租户有效 store 组织，非地图名录记录数。已开户但品牌未归属/冲突的有效组织纳入全部品牌、排除于指定品牌；品牌数为所选门店中已明确归属的不同品牌。未开户的 FRANCHISE 或 COVERAGE 名录不计为已接入业务门店。当前未确认生产环境的测试门店标识，不能凭门店名称猜测；dataQuality.testStorePolicy 显示未验证。正式发布前需核对实际范围。
- 新客来自 fr_customer.create_time；签约来自与同公司客户关联的有效 SIGNED、未删除正式施工合同；签署日过滤，按合同计数、按有效合同合计 total_cents。不会将设计费、收款、报价计为签约。历史以当前有效合同和当前有效组织范围回溯，不声称历史快照。
- 同一门店四项服务只算一个使用门店。HQ-01 统计为可观测事实而非全部使用；当前无法确认各服务实际部署及历史覆盖起始日期，coverageStart=null、coverageStatus 明示。观察到的正数是下界；无记录且门店存在时 usedFranchiseCount/value/count=null，observed* 可为 0。前端显示 — 或“暂无记录”，不渲染为确定零；覆盖率如有值须标为已记录覆盖率。灵感库历史不可完整还原。数据源查询失败返回错误，不静默回零。
- 最近六个月包含所选月，本月按各月同一日截断（短月取月末）；历史月份整月；统一 Asia/Shanghai。金额环比使用精确整数，百分比保留一位；分母零则 null。趋势日期与当前、上期经营指标共用同一 Window。
- 工程：当前在建按 IN_PROGRESS 且有有效实际开工日期；本期开工按 actual_start_at；本期完工按 READY_DELIVER/DELIVERED/ARCHIVED 且已开工、存在非 START 施工节点、全节点 DONE 且实际完成日期有效，取最后一个 completed_at。不能用创建、计划、交付或归档日期补数。缺失开工/完工事实分别返回 dataQuality 计数；未知且无已观察值为 null；非零数值是可确认下界。工程无新增写入。
- 首页前三按新增客户降序、签约金额降序、公司 ID 升序，服务端完整范围计算，HQ-03 复用 Store、Window、MonthFacts、FranchiseRow 和排序口径。新 API 不返回客资/员工隐私或合同附件。

## 评审和发布
无新增数据库迁移、外部 API 或第三方依赖；复用 HeadquartersReadService.COMPANIES、HeadquartersReadGuard、HQ-01 HeadquartersUsageFacts。每月固定集合查询，无逐店查询。生产数据对账、真实使用历史完整性及真机验收仍需独立证据。
