# HQ-03 加盟商列表与单店概况接口

依赖 HQ-01 和 HQ-02。只读、有效总部管理员当前岗位、当前租户有效门店。所有响应仍由 CommonResult 包裹。
- GET /platform/headquarters/franchises：brandId、regionCode（已有行政区划的六位代码）、period（YYYY-MM）、keyword（门店名称字面匹配，最多100字）、usageStatus（ALL/USED/NO_OBSERVED_USAGE）、signedStatus（ALL/SIGNED/UNSIGNED）、sort（NEW_CUSTOMERS/SIGNED_CONTRACTS/SIGNED_AMOUNT）、pageNo（默认1，最大100000）、pageSize（默认20，最大100）。
- list 每行包含 metrics（与 HQ-02 FranchiseRow 完全同型）及 region。summary 统计品牌、地区、名称过滤后的完整门店集合，点击使用/签约筛选不改变其统计分母；total 是再应用使用、签约条件后的记录数。所有排序、过滤及分页均在服务端对完整授权门店聚合结果执行。
- GET /platform/headquarters/franchises/{companyId}：brandId 可选、period 同列表。franchise 与列表同型，scope 记录实际时间窗，newCustomerTrend 最近六个月，engineering 仅在建、开工、完工及可观测值，dataQuality 沿用 HQ-02。ID、整数分金额均为十进制字符串，不返回客户姓名、电话、原始合同或人员账号。不增加写权限。
- 复用 FranchiseRegionCatalog 及已关联的有效 FRANCHISE 目录：标准省市区代码和实际祖先匹配；部分确认父区域不自动推断子区域，品牌/代码冲突返回 CONFLICT，未关联/未解析/多品牌保留状态，不猜地理位置。地区选择复用 /franchise/store-map/regions。
- 使用状态 NO_OBSERVED_USAGE 仅表示未观察到本期事件，并非已证明从未使用；历史覆盖仍 UNVERIFIED。签约口径沿用有效 SIGNED 合同。
- 默认排序与 HQ-02 预览一致：新增客户倒序、签约额倒序、门店ID升序。两个其他排序按对应指标主排序，最后ID稳定排序。地区未选时返回全部符合权限的有效门店，未分品牌不硬填品牌。
- 当前跟进客户数为原计划中的可选辅助指标，本次未新增。线上真实名录、数据完整性及性能需部署后另验。
