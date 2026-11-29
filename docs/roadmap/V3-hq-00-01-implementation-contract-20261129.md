# HQ-00 / HQ-01 总部管理岗基线与服务事实合同

- 需求源：V3-headquarters-management-plan-20261129.md（V1.0），SHA-256 7e3a64dd3b3def175dc1e7d85d07bef8ba1cd601a637bcfa134e6f62f72f1a7d。
- 前端固定审查提交：5a91fe84099eb7ffb5623b0216427971a221d9bc；后端固定审查提交：a1acb8aee9c99d1c71301b7e231f09dd85313786。
- 同期已有 PR #430（前端财务）及 #431（后端工程）；本专项不得覆盖其变更。以各次 PR 的最新基线重新核验。
- 视觉基准：01-workbench.png 941×1672 SHA-256 edcf3808bc19d0ac221d2e0841e07cc9c037348dbe6c23ae068fc022316eecb0；02-franchises.png 941×1672 SHA-256 93cc817463ab20e65779c62f9e6f5bc560ccaa827fc4bc9bbdad931485e27c9f；03-profile.png 941×1672 SHA-256 c231fc7f2857a7f21dcb8f78c40cecf61a000607f233e84abdb57dc798125031；04-franchise-detail.png 748×2103 SHA-256 acd0b64850f93204d13e6a8c86a6c780a1990518c4ca5630fc373f2399fc7201。
- 图片设备外壳、状态栏时间、胶囊与系统安全区不作为业务绘制内容；必须保留页面卡片结构、字体层级、图标、配色、间距、图表与导航位置。基准截图用相同测试数据比对，生产不能写死示意数字；地区与门店归属不一致、虚构品牌、无依据诊断标签及遗漏既有有效入口按原任务书 §2 修正。最终需要微信开发者工具截图与真机对照，不以代码审查代替视觉验收。

## HQ-00 已核查事实与剩余门禁

| 项 | 审查依据及实现边界 |
|---|---|
| 组织与角色 | HeadquartersReadGuard 现有 hq-admin/finance/finance-lead；新经营统计只授权有效 headquarters/hq-admin。旧财务、账本与受控详情不得改变。 |
| 门店 | pf_org_unit + system_dept 的有效 store 组织为可统计业务主体；pf_franchise_directory 支持 FRANCHISE/COVERAGE 及 org_id 可空，未开户名录与地图覆盖不能假定为同一个门店或将无业务事实当零。有效合作门店分母、历史停用和测试数据识别仍需核验实际目录数据；不凭名称猜测测试门店。 |
| 品牌与地区 | 复用真实公司-品牌关系；RESOLVED/AMBIGUOUS/UNASSIGNED 明示。目录 province_code/city_code/region 关联和组织一对一需在 HQ-02/03 真实 PostgreSQL 夹具验证。 |
| 新客 | fr_customer 按北京时间登记创建时间，不计 fr_lead 或跟进次数；归属 company_id；转交不重算。 |
| 施工签约 | HomeMetricsService 现有有效合同查询依据 fr_sale_contract.status=SIGNED、NOT deleted、signed_date、total_cents 及同公司客户；签约金额整数分。修订/作废遵从当前有效合同集合。 |
| 工程 | FrEngProjectDO.actualStartAt；EngGuard.deriveStatus 根据真实节点 DONE 及开工派生 READY_DELIVER/DELIVERED/ARCHIVED。完工按有效全节点完成事实的最大 completed_at 日期，同一项目一次，不使用归档/交付/最后修改时间替代。缺少完整节点事实不能臆造历史。 |
| 统计窗口 | Asia/Shanghai，自然月半开区间，本月同日截断、历史整月、短月边界；基期 0 或未知则增长率未知。 |
| 组件 | 复用 brand-header、stat-grid（不破坏其他角色）、month-select、search-box、empty-state、workspace-navigation、自定义 tab-bar；单张六点趋势优先 Canvas 2D，无新增大依赖。 |

## HQ-01 服务事实

使用现有权威业务表，不对 AI/预算命令再建立一份可失步的计数器：

- AI_VIDEO：fr_content_task.kind IN (ai_video,digital)，按 task.id、company_id 和 create_time 计一次实际受理；成功结果另按 SUCCEEDED 标识，不能把 provider 请求、回调、个人隐藏或积分流水重复累计。
- AI_COPY：fr_content_task.kind=copy，同一 task.id 一次；link_parse/asr 排除。
- QUICK_BUDGET：fr_design_remote_command 的 FLOW_BUDGET/CREATE_BUDGET_ESTIMATE，需 SUCCEEDED、audited 且正式成功回执，按命令唯一身份计；仅用稳定完成日期。FLOW_BUDGET 路由明确包括独立预算草稿和项目 itemized 估算；不将正式 fr_sale_quote 当免费快速预算。
- INSPIRATION：新表 fr_platform_service_usage_event 仅用于以前没有持久事实的成功详情打开。用户/案例/北京时间自然日为去重粒度，内部收藏列表水合、列表浏览和单独收藏不另计。服务端捕获当前有效 PostSnapshot 的 org、user 和 tenant；不新增客户端任意事件写 API。记录失败不得让原案例读取失败；统计覆盖不足需要明确显示，不能称全量。此前收藏记录不回推浏览次数。

新迁移 20261129.1300 仅创建 B 的新表和索引；不修改已发布迁移、原任务、积分、预算、收藏或业务事实。应用回滚时保留新增表和已产生的真实事件，禁止直接删除有历史使用事实的表。当前仅完成源代码审核与迁移设计，生产目录、真实统计覆盖起始日、测试组织识别、完整构建、PG、CI 和微信视觉验收均未证明。后续 HQ-02/03 必须在真实夹具确定范围；本文件不是上线验收回执。
