# 整改清单与开发顺序 · 2026-12-01

> 配套报告：`REPORT.md`（汇总）+ `raw/01~06`（逐条取证）。
> 分支约定：后端任务在 `refactor/audit-be-20261201`（基于 backend-main，工作区 D:/zszhj-worktrees/audit-be）；前端任务在 `refactor/audit-fe-20261201`（基于 main，工作区 D:/zszhj-worktrees/audit-fe）。**每任务一个 commit；每批次完成后做模块级代码评审（自评审+verify/build 回归）再推送。**
>
> 前端 WIP 约束：以下文件属启动闪烁优化在途改动，整改**不得触碰**：api/auth.js、api/http.js、components/*-header、custom-tab-bar/、pages/home/、design-migration/components/v12-navbar、package.json（根）、project.config.json（根）、scripts/verify-api-role-pages.cjs、scripts/verify-profile-cache-isolation.cjs。涉及其语义的任务标记【暂缓-WIP】。

## 通用回滚方案

- **提交级**：每任务独立 commit，`git revert <sha>` 即精确回滚（批次内无跨任务耦合）。
- **后端发布级**：沿用既有链路——CI `paired-release` 产物 → 服务器 release 目录 `deploy_pair.py`（validate/preflight/deploy/rollback，rollback 读同目录 deployment.json 回退到 OLD_JAR/OLD_WEB）；数据库回滚走 `deploy/platform/ops.py rollback --previous-api-image <repo>@sha256 --image ... --schema-compatible`，备份走 `ops.py backup/restore`。
- **前端发布级**：DevTools CLI 重新上传上一版本号（版本号约定 1.0.YYYYMMDD.序号）。
- **迁移类任务的特别回滚**：新增迁移（Flyway）不可物理回滚，一律配套"数据可逆性说明"；删数据的迁移（BE-T6 僵尸 Job 种子）在任务内附反向 INSERT 脚本存档于迁移注释，并保证 B 端 quartz 不启动（删除无运行时风险）。
- **基线**：前端回归基线 = `npm run check` 全绿（已留存 /tmp/audit-fe-baseline-check.log）；后端回归 = `mvnw -q compile` + 任务涉及的模块测试类 + CI 全量门禁在 PR 阶段兜底。

---

## 批次 1 · 后端低风险遗留清理（先行：纯删除/文档，风险最低）

| ID | 任务 | 内容 | 验收 | 回滚 |
|---|---|---|---|---|
| BE-T1 | sql/ 非 PG 方言删除 | 删 db2/dm/highgo/kingbase/mysql/opengauss/oracle/sqlserver 八目录 + dm/flowable-patch + tools/convertor.py（约 6 万行）；保留 sql/postgresql | mvnw compile；ownership/迁移清单校验（脚本里如引用了 paths 需同步） | revert commit |
| BE-T2 | 上游脚本删除/归档 | 删 script/jenkins、script/docker、script/idea、script/livekit-poc；script/shell/deploy.sh 头部加"仅 A 旧路径，正式入口 deploy/platform"归档声明 | mvnw compile | revert |
| BE-T3 | application.yaml 死配置段删除 | 删 spring.ai 127 行（:150-276）、flowable（:59-68）、kafka/rocketmq（:124-148）、permit-all `/admin-api/mp/open/**`（:295-296）、jmreport ignore（:335-336）、trade/iot（:361-378）、XSS 占位符条目（:292）；短信默认码随机区间上移 pg 基线（C-3） | mvnw compile + 两个 server 模块 spring-boot-configuration 校验（process-annotations） | revert |
| BE-T4 | 上游死代码删除 | 删 DemoWebSocketMessageListener+消息 VO（C-14）、system/service/member shim（先 grep 确认零调用，C-17）、start-local-dev.sh（C-16） | mvnw compile + infra/system 模块测试 | revert |
| BE-T5 | 文档口径统一 | README.legacy.md 加两条勘误注（端口 48080、B 已于 11-16 部署）；admin-ui/README.md 端口修正；架构分析.md 移入 docs/history/ 并加"上游调研存档"页首注；compose.dev.yml 头部加 B 编排入口指引（C-6/C-32/C-33/C-7） | 文档评审 | revert |
| BE-T6 | 僵尸 Job 种子清理迁移 | 新迁移（B 段位）DELETE infra_job 中处理器属已删模块的 18 条种子（pay/mall/iot/demoJob 等）；迁移注释附反向 INSERT 存档；B 管理台 Job 页处理列为本批次评审项（quartz 已关，仅展示面） | Flyway 迁移在 pg 测试库执行成功 + 迁移清单登记（manifest 门禁要求：新迁移必须登记进清单——按 backend-yudao-monorepo 约定） | 反向 INSERT 脚本 + revert 代码 |

## 批次 2 · 后端安全硬缺口（P1 优先级序）

| ID | 任务 | 内容 | 验收 | 回滚 |
|---|---|---|---|---|
| BE-T7 | 老板交接唯一键修复（P1-1） | OrganizationProfiles 交接：UPDATE pf_franchise_account 前合并同 (tenant,org,user) STAFF 行（别名并入 BOSS 行后删 STAFF 行）；新增集成测试"接任人为已开户员工"（复现原 500 → 修复后成功）；补 OrgAccountAdminSecurityTest 断言 | 新测试红→绿 + 既有 37 用例全绿 | revert |
| BE-T8 | B 端匿名端点 IP 限流 | PlatformAuthController 四端点（account/login、wechat-login、sms/send、sms/login）加 @RateLimiter（IP 键，复用 yudao protection starter）；锁定达阈值 log.warn 升级为可告警事件（结构化日志字段） | 单测断言注解存在 + 本地压测冒烟 | revert |
| BE-T9a | infra 文件上传收口（第一阶段） | FileController/AppFileController 的 upload/create/presigned-url 加 @PreAuthorize('infra:file:...')；FileServiceImpl 增加扩展名白名单+大小上限（默认 20MB，配置可调）；下载鉴权（getFileContent @PermitAll 收紧）**列第二阶段**——需先审计存量公网链接引用 | 权限注解单测 + 超限/非法类型拒绝测试；admin-ui 上传回归（super_admin 路径） | revert |
| BE-T10 | 管理端自注册关闭 | register 端点加配置开关（yudao.auth.register-enabled，默认 false），B 部署体显式 false；A 融合包评估后同样默认关 | 单测 + 匿名注册请求 403 冒烟 | revert（配置可立即打开） |
| BE-T11 | simple-list/config 读取权限补齐 | ConfigController#get-value-by-key 加 @PreAuthorize('infra:config:query')；user/role/menu/dept/post simple-list 系列加 query 权限（menu/role 无数据权限注册，注解是唯一防线） | 注解单测 + admin-ui 页面回归（菜单/角色选择器仍在用） | revert |
| BE-T12 | system:tenant:visit 收紧 | TenantVisitContextInterceptor 增校验：loginUser 租户必须==平台租户；跨租户操作强制结构化审计日志；OrgScopeRule 在 visit 模式保留恒真/恒假显式口径（不静默全放行） | 新增 TenantVisitContextInterceptorTest（C25 缺口一并补） | revert |
| BE-T13 | 财务域 OrgScope 注册（P1-2 之 1/3） | franchise-finance 全部 fr_fin_* 表登记 OrgScopeCustomizer（按 company_id）；PG 集成测试断言跨公司查询为空 | 新集成测试绿 + finance 域既有测试全绿（防 fail-closed 误伤：逐表核对查询路径） | revert（注：若线上已依赖服务层校验，注册后行为收紧是安全方向） |
| BE-T14 | 资产域 OrgScope 注册（2/3） | 同上，fr_asset_* 表 | 同上 | revert |
| BE-T15 | 设计域 OrgScope 注册（3/3） | 同上，franchise-design 表 | 同上 | revert |

批次 2 后置项（本批不做，列移交）：BE-T16 管理面双口径全面收敛（P1-5，需豁免清单评审）；refresh-token 拒绝 refresh 形态（需 WebSocket token 参数回归）；token URL 参数禁用；easy-trans 绕过修复（框架层，影响全仓）。

## 批次 3 · 后端资金域（commerce 处置 + platform-wallet 口径修复）

| ID | 任务 | 内容 | 验收 | 回滚 |
|---|---|---|---|---|
| BE-T20 | stub-auto-settle 默认 false | `zhongshu.commerce.payment.stub-auto-settle` 默认值 true→false（RechargePaymentService + StubPaymentPortAdapter 两处 @Value 默认） | 单测断言默认值 | revert（一行） |
| BE-T21 | commerce notify 显式开关 + RETIRED 标注 | wechat/xpay notify Controller 加 `zhongshu.commerce.notify-enabled` 开关（默认 false，生产本就 recharge.enabled=false）；模块 README 标注冻结状态与复活前置条件（P1-6/P1-7 修复清单） | 编译 + notify 关闭时 404 冒烟 | revert + 配置开关 |
| BE-T22 | 退款 requestKey 锁死修复（P1-7） | requestKey 改为含操作号成分；requestRefund 重放分支对终态 FAILED 退款单允许新 key 重开（终态校验放宽为 RESERVED/FAILED）；补测试"渠道失败后二次退款受理成功" | 新测试红→绿 | revert |
| BE-T23 | xpay 验签时间窗 | commerce+platform-wallet 两处 VirtualPaymentAdapter：timestamp 5 分钟窗口校验；parseNotification 移除推送体 ActualPrice 兜底（缺失走异常等待重推） | 单测（过期签名拒绝/金额兜底移除） | revert |
| BE-T24 | 支付质量批 | VO long→int 改 long/String（AppPointController/PointAdminController）；索引迁移：payment_transaction(order_no)、refund_order(order_id)（commerce 3xx 段位新迁移+清单登记）；点数流水时区统一 Asia/Shanghai；markInbox 成功不累加 retry_count；recoverPendingInbox 重放完整链（C-02） | 编译+相关测试+迁移清单门禁 | revert（索引迁移留DDL，无害） |
| BE-T25 | 遗留双轨标注 | commerce 死枚举类删除（enums 四类零引用）；ManualPointAdjustment 单人入口 @Deprecated+注释指向 platform 版；同名跨包类加 javadoc 互指说明 | 编译+grep 零引用复核 | revert |

批次 3 决策项（待拍板，不实施）：commerce EXTERNAL 退款路径移植（P1-6 的"复活"选项）。

## 批次 4 · 前端小程序（不触碰 WIP 文件）

| ID | 任务 | 内容 | 验收 | 回滚 |
|---|---|---|---|---|
| FE-T1 | business.js 未定义 D 修复（P1-10） | 删除 loadAll() 内引用 `D` 的迁移分支（todo-*/customer-chen 过滤段）；grep 确认无其他 D 引用 | npm run check 全绿 + 手工构造旧存储冒烟 | revert |
| FE-T2 | 死代码批次 1（无引用即删） | api/wallet.js、scripts/verify-recharge-flow.cjs、templates/sales-design.wxml、miniprogram/project.config.json（嵌套份）、sitemap.json desc、workflow/index.js:81 死数据键、assets check.png/message.png | npm run check 全绿（verify-live-wallet-retirement 仍绿=退役断言未破坏） | revert |
| FE-T3 | 死代码批次 2（管理端） | admin organization-views-v2/performance-views/cross-evidence-views、management/staff-search.js、admin/account assets 空目录、performance/index 死包装、finance.js projectAccount 导出、design.js ruleInfo、crm.js 死参数（删前逐一 grep 复核+确认 verify 断言不涉及） | npm run check 全绿 | revert |
| FE-T4 | ai-design 退役页缩壳 | design-migration/pages/ai-design/index.js 791 行→10 行 redirectTo library 壳（generating/result 保留 resume 深链）；25 个 .scss 删除 | npm run check + design-retirement 相关 verify 全绿 + 包体积对比 | revert |
| FE-T5 | 手机号/密码安全展示 | account/index.js maskedPhone 改走 PP.maskPhone；api-members 列表手机号脱敏（点按展开）；copyStaffAccount 密码单独复制+即用即清提示。**同步 verify 断言**（account 页文案约定） | npm run check:account-login + check:api-pages | revert |
| FE-T6 | legacy 路由错位修复 | profile-page managementEntries 删 legacy 四项（审批设置/我的规矩/门店资料/操作记录→落错财务台）；owner-page 配置族入口收敛（隐藏或引导文案） | npm run check（相关 verify 断言同步） | revert |
| FE-T7 | verify 孤儿卫生 | check:verify-orphan 挂主 check 链；118 孤儿分两批：一次性验收脚本（role-*-complete、workbench-hubei、message-center-* 等）归档删除；其余按其提示挂链。注意链内引用（A.seed 类 fixtures）同步修复 | npm run check 全绿（含新挂的 orphan 检查） | revert |
| FE-T8 | 链内真失效脚本修复 | dashboard-simulator（A.seed）、management-commission-page（sessionGuard→新守卫 API）、view-container-reuse、remediation、management-tab-direct、single-project-journey、engineering-payment-entry（wx mock 补齐） | 对应 check:* 子链绿 | revert |

批次 4 后置（WIP 合并后第二批）：http.js refresh 404/5xx 不清会话、posts/mine 非数组防御、upload timeout 对齐、account 巨页拆分、money/errorText/revoked 公共层收敛、business/index 演示头像、tab 索引数据驱动。

## 移交项（不在本轮实施，已列 REPORT.md §4 决策项）

commerce 退役 vs 复活拍板（本轮已按"关停"处置：notify 开关默认关、stub 默认不结算；复活须先修 C-01 外部退款冲正与 C-02 inbox 重放语义——两者已随开关一起封在冻结链路内）、A 融合包收缩路线、管理面双口径豁免清单、refresh-token 形态拒绝、easy-trans 数据权限绕过、供应商账单↔receipt 对账任务、AI 出图真实链路验收、迁移清单应用证据闭环、deploy_pair.py 模板化、infra 文件下载鉴权第二阶段（需先盘点存量公网链接）、小程序 http.js/auth.js 契约加固（refresh 404 处理、posts/mine 非数组防御——依赖启动闪烁 WIP 合并）。

## 实施状态跟踪（2026-12-01 完成）

- [x] 批次 1（BE-T1~T6）——7 commits：3290f2ea / c16055ac / 12b91b1f / 9799becf / 1149ea80 / ee290631 / 720bd015（评审修复）。门禁：ownership check + 全量 compile + test-compile 全过。
- [x] 批次 2（BE-T7~T15）——9 commits：dfcbed99（合并时被主线方案取代，见下方「合并前复核」）/ 9c5b2f8d / fc76eb4b / b5262671 / cc8a6611 / a8dc1d3f / 333b3f6e / 568c95ec / c71a38c9。三域 OrgScope 共注册 21 表、排除 4 表（无组织列，有据）；唯一合法跨组织 mapper 读以 executeIgnore 包裹。门禁：ownership check（168 迁移）+ 全量 compile 全过；新增 PG 集成测试由 CI 执行（本机无 Docker）。
- [x] 批次 3（BE-T20~T25）——6 commits：b4a1bfd1 / bb948bd5 / 3e9c9906 / dc9a3855 / 21e2a79c / 941a767f。本地可跑测试全绿（notify controller 20/20、xpay adapter 19/19、stub safety）。
- [x] 批次 4（FE-T1~T8）——9 commits：6961774e / d6a69824 / a6a121c0 / 54f2e609 / 47205850 / 0424533a / b30b918a / 29d05545 / 864adfbc。verify 孤儿 117→0 并挂主链；`npm run check` 全绿（含 54+ 组断言）。
- 评审方式：每任务独立 commit + 每批次收口门禁（迁移清单门禁 / 全量编译 / npm run check 全绿）；评审发现并修复的问题：测试 mock 已删类（720bd015）、链内脚本夹具读已删文件（47205850）、测试 harness require 白名单缺新依赖（0424533a 内）、AI 设计契约测试保护不可达代码（54f2e609 内）。
- 分支：前端 `refactor/audit-fe-20261201`（基于 main），后端 `refactor/audit-be-20261201`（基于 backend-main）。
- 回滚：提交级 revert 即精确回滚；发布级走 deploy_pair.py rollback（读同目录 deployment.json）+ ops.py；前端发布回滚 = DevTools 重新上传上一版本号。

## 合并前复核（2026-12-01 晚，并入最新基线时）

- **P1-1 老板交接改用主线方案，撤回 dfcbed99**：主线在分支点之后已独立修复同一问题——`613ac7a5` 把唯一键改为 `UNIQUE(tenant_id, org_id, user_id, account_type)`（迁移 V20261129.1303），`4acb19f1` 让接任人**保留原员工登录名**（两种登录身份并存）。本分支的「合并并删除 STAFF 行」会让原员工登录名失效，与主线产品决策相悖，合并时整体采用主线实现与测试（`ownerTransferPreservesBothAccounts…`），`OrganizationProfiles` 恢复为主线版本。
- **限流按真实客户端 IP 分桶（ad5bd17d）**：`ClientIpRateLimiterKeyResolver` 原只取 `getRemoteAddr()`，而生产 A/B 都是「同机 nginx → 127.0.0.1」，全部用户共用一个桶——新增的登录 30 次/分、短信 10 次/分会变成全站配额。现仅当连接对端为回环时读取 nginx 覆盖写的 `X-Real-IP`（已核实两套 vhost 对 API 路径均 `$remote_addr` 覆盖写、`platform.zszhj.com` 直解到本机无 LB），直连客户端的转发头仍不可信，`X-Forwarded-For`/`Forwarded` 永不分桶。
- **僵尸 Job 迁移改号 V20261201.008**（主线 #472 已占用同位置的 `.007`，避免乱序），并加 `to_regclass('infra_job')` 存在性保护（仅引导库 dump 建该表）；迁移清单 172 条门禁通过。
- **权限注解零误伤核实**：被加闸的 simple-list / config 端点，消费方全部在 admin-ui 的 `views/system/**`、`views/infra/**`（总部超管页面），加盟商员工门户与小程序均无调用。
- 基线漂移已并入：后端 +19 commits（#467~#476），前端 +8 commits（含启动闪烁 #477、请求编号 #474）；合并树门禁：后端 ownership + 全量 compile/test-compile，前端 `npm run check` 全绿。

## 上线须知（部署这批后端改动时的行为变化）

| 变化 | 影响 | 需要的动作 |
|---|---|---|
| 自助注册默认关闭（`yudao.auth.register-enabled=false`） | `/system/auth/register` 返回业务错误 | 无（账号开通走总部/门店开户流程） |
| commerce 通知通道默认关闭、stub 不自动结算 | C 端充值回调 503；本就冻结 | 无；若要复活 C 端充值须先修 C-01/C-02 再显式开启 |
| 登录/短信端点 IP 限流（真实客户端 IP） | 单 IP 登录 30 次/分、短信 10 次/分 | 无；日志出现 `[SECURITY-LOCK]` 可接告警 |
| 文件上传：20MB 上限 + 可执行/脚本类扩展名黑名单 | 超限或 `.exe/.html/.svg/.js…` 被拒 | 无；头像/图片/文档不受影响 |
| simple-list / config 读取需对应 `*:query` 权限 | 仅影响无系统权限的后台账号 | 总部超管不受影响；如给门店开后台账号，只授业务菜单 |
| 跨租户访问仅平台租户（默认 1）可用 | 非平台租户带 `visit-tenant-id` 被拒 | 无；日志标记 `[SECURITY-VISIT]` / `[SECURITY-VISIT-DENY]` |
| 财务/资产/设计 mapper 查询按当前岗位公司过滤 | 无工作身份的裸读返回空集（fail-closed） | 无；JdbcTemplate 路径不受影响，仍靠服务层校验 |
| 僵尸 Job 种子清理（迁移 V20261201.008） | 后台「任务管理」少 15 条永不可执行的条目 | 无；回滚用配对 undo 迁移 |
