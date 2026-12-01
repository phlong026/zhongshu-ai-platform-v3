# 02 · 后端权限/系统/授权域逐函数级审查（原始报告）

> 分析基线：backend-main 分支（0262382f），只读。审查日 2026-12-01。

---

## A. 模块清单与职责

| 模块 | 职责 | 备注 |
|---|---|---|
| yudao-module-system（35 Controller / 199 端点） | yudao 基座：账号/角色-菜单-权限点/部门/租户/OAuth2 令牌/字典/公告/通知/短信/邮件/社交登录 | 上游维护线+平台定制 |
| yudao-module-infra | 文件存储、参数配置、Quartz、日志、代码生成 | 上游 |
| yudao-framework | security(TokenAuthenticationFilter/@ss)、biz-tenant、biz-data-permission(DeptDataPermissionRule)、web(XSS/访问日志/SensitiveLogRedactor) | 定制含日志脱敏、游标数据权限 |
| platform/platform-authz（自研授权核） | CurrentPost(X-Post-Id)、OrgScopeRule(SQL 层组织隔离)、PostPermissionEvaluator(@post.has)、Access(对象级)、加盟目录/地图/入驻、员工导入 | 一人多店多岗落点 |
| platform/platform-org | pf_org_unit、pf_staff_post、StaffPostService/YudaoSystemDirectory（权限真源=system_role/menu） | |
| platform/platform-identity | B 端员工登录 → YudaoTokenIssuer 签发 yudao OAuth2 令牌 | 员工与 system_users 共用 |
| platform/platform-operations | 总部运营读模型、公告（AnnouncementAccess 服务层授权） | |
| platform/platform-workflow / command / wallet | 消息中心/待办、命令留痕(pf_command_event 幂等)、公司积分钱包 | |
| domains/franchise-*（10 域） | Controller 层统一 @post.has + 服务层 post 参数 | B 端业务 |
| yudao-module-identity | C 端账号（微信登录、激活码、隐私、自有 user_session） | 与 B 端独立 |
| yudao-module-design/commerce | C 端设计应用、积分/充值/微信支付 `/design/v1/**` | |
| yudao-design-provider | 独立 AI Runtime（HMAC ingress+防重放） | |
| yudao-server | A/C 端部署体（含 dev 控制器） | |
| yudao-platform-server | B 端部署体：system+infra+platform-*+全部 franchise 域 | 当前上线候选 |
| admin-ui | 双门户（admin/staff），staff 按 X-Post-Id 渲染菜单 | |

统计：全仓 Controller 207 个、方法级端点 999 个；**无任何权限注解的 53 个**（逐一定性见 D）。

---

## B. 鉴权机制全景（请求→token→权限→数据权限）

1. **租户上下文**：TenantContextWebFilter 读 tenant-id header → TenantContextHolder（TTL ThreadLocal）
2. **Token 校验**：TokenAuthenticationFilter → OAuth2TokenServiceImpl#checkAccessToken:142（Redis 优先回退 DB）→ LoginUser；token 无效不中断（匿名放行给 @PermitAll）；mock 登录仅 local 开启
3. **租户越权防护**：TenantSecurityWebFilter — user.tenantId 必须 == header 租户否则 403（仅 admin-api/app-api 前缀）
4. **Security 链**：@PermitAll 自动收集 + permit-all-urls + AuthorizeRequestsCustomizer + 兜底 authenticated；CSRF off、无状态
5. **跨租户访问**：TenantVisitContextInterceptor（visit-tenant-id header）→ 校验 system:tenant:visit → 切换租户；此后 SecurityFrameworkUtils#skipPermissionCheck:148 让**功能权限与数据权限全部跳过**
6. **功能权限（两条并行口径）**：基座 @ss.hasPermission（USER_ROLE_ID_LIST 角色缓存，变更 allEntries 失效）vs 自研 @post.has → RequestCurrentPost#resolve（**每请求实时查库**校验任职归属/有效/组织 ACTIVE）→ roleHasPermission
7. **数据权限（MyBatis 拦截器三重）**：TenantLineInnerInterceptor（fr_* 表 @TenantIgnore 显式 company_id）；DeptDataPermissionRule（仅 system_users/system_dept）；自研 OrgScopeRule（46 张 fr_*/pf_* 表拼 company_id=当前岗位 orgId；无工作身份→NULL=NULL 恒假；CursorQueryOrgScope 补 selectOne 游标绕过）
8. **C 端 /design/v1/**：@PermitAll + identity 自有 UserSessionService#validateAccessToken（方法内 Bearer 校验）
9. **内部 API /internal-api/**：类级 @PermitAll + 每方法 requireSignature（HMAC-SHA256(timestamp+method+path+sha256(body))，缺密钥快速失败）；provider 有 Redis 防重放围栏
10. **admin-ui**：service.ts 注入 Authorization/X-Post-Id/tenant-id；permission.ts 双门户守卫；platformIdentity.ts generation 防身份切换串号

---

## C. 问题清单

### （一）越权
- **C1. [P1] 跨租户访问开关整体关闭功能权限与数据权限** SecurityFrameworkUtils.java:148：带 visit-tenant-id 且持 system:tenant:visit 者，目标租户内所有 @ss/@post 直接通过、所有 DataPermissionRule 失效。该权限点是普通权限码，误配给加盟商角色即全租户越权，无审计要求。建议：仅平台租户超管可持有+强制审计+数据权限不整体跳过。
- **C2. [P1] infra 文件上传三接口无权限注解 + 文件下载公网可读** FileController.java:46,57,69（upload/presigned-url/create 无 @PreAuthorize）；:101 getFileContent @PermitAll；AppFileController 同。任何登录账号可传任意类型任意大小文件（无 MIME/扩展名/大小白名单），内容匿名可读——恶意文件分发/图床滥用通道。修复：权限注解+白名单+大小上限+下载鉴权或签名 URL（franchise-asset 票据链是样板）。
- **C3. [P2] 按参数键读配置无权限注解** ConfigController.java:82-90 get-value-by-key：任何登录用户可枚举 visible=true 全部配置值。
- **C4. [P2] system/infra "simple-list" 系列登录即可调用**（user/role/menu/dept/post 等无注解）：menu/role 无数据权限注册——任意门店员工可枚举全租户菜单树与角色清单。
- **C5. [P2] 管理端短信验证码发送无 IP 限流**（SmsCodeServiceImpl.java:65 上游 TODO 未完成；/system/auth/send-sms-code @PermitAll）。短信轰炸面。
- **C6. [P2] refresh token 可直接当 access token 使用** OAuth2TokenServiceImpl.java:115-131：access miss → refresh 记录 convertToAccessToken 返回并通过 checkAccessToken。30d 长效 refresh 等效 Bearer；配合 tokenParameter URL 传参泄露面大。
- **C7. [P3] token 可经 URL 参数传递**（tokenParameter="token"，URL 日志不受控）。

### （二）数据隔离
- **C8. [P1] 财务/资产/设计三域未接入 SQL 层组织过滤**：OrgScopeRule.register 清单（46 表）覆盖 sales/crm/eng/content/perf/commission，但 franchise-finance/asset/design **无任何 OrgScopeCustomizer 注册**。FinProjectAccountingService.java:77 自述「调用方必须先验证公司范围」——资金流水仅靠每个 Service 方法记得传 post 自检，与其它域 DB 级强制不同级。修复：三域补 OrgScopeCustomizer + PG 集成测试断言跨公司查询为空。
- **C9. [P2] easy-trans 数据翻译调用整体绕过数据权限** DataPermissionRuleFactoryImpl.java:49,74：isTranslateCall() 跳过全部规则（含 OrgScopeRule）。任何域用 @Trans 翻译他组织主数据即泄露。
- **C10. [P2] yudao 部门数据权限对业务表不生效**（仅注册 AdminUserDO/DeptDO；fr_* 不继承 TenantBaseDO）——角色管理界面配 dataScope 对业务数据完全无作用，运营按上游习惯配置得假安全感。
- **C11. [P2] 租户安全过滤器只覆盖 admin-api/app-api 前缀**：/design/v1、/internal-api 不在租户校验内。
- **C12. [正面确认] OrgScopeRule fail-closed 设计良好**：无工作身份恒假；CursorQueryOrgScope 封堵游标绕过；后台任务须显式 executeIgnore+自审计。

### （三）角色模型
- **C13. [P1] 双权限口径并存：管理面用"角色并集"，业务面用"当前岗位"** PostPermissionEvaluator 类注释明言业务域一律 @post.has；但 system/infra/design 管理面仍按用户全部任职角色并集——多岗用户在管理面板可越过"仅当前岗位办事"约束操作 system 资源（如用财务岗权限在店长上下文重置员工密码，两权限可来自不同任职）。建议：管理面敏感接口改 @post.has 或校验同一 postId。
- **C14. [正面确认] 身份切换无陈旧缓存问题**：每请求实时 findActivePost，撤销/停用即时生效；admin-ui generation 防串号闭环；权限缓存有 @CacheEvict；菜单授予限制根路径。
- **C15. [P2] 岗位模板(pf_post_template)与 system_role 双写 role_code**：两套表靠 code 字符串耦合无一致性校验（fail-closed 但排障难）。建议入驻/建岗事务内同步校验+一致性巡检。
- **C16. [P3] WEB 能力白名单硬编码在 MyPostController**（有意收敛），与菜单配置漂移时无告警。

### （四）质量
- **C17. [P2] 管理端自注册对外可用**：POST /system/auth/register @PermitAll + admin-ui 路由含 /register。任何公网访客可创建无角色账号。B 端部署体应关闭。
- **C18. [P2] 公告管理接口无注解、全靠服务层授权**（AnnouncementAccess 实现完善无洞，但权限点不体现在接口签名，审计不可见）。建议补 @PreAuthorize 双保险。
- **C19. [P3] permit-all_urls 属性名连字符+下划线混用**。
- **C20. [P3] Swagger 示例默认 token**（Bearer test1/tenant 1；prod 未显式关闭 swagger 声明）。
- **C21. [P3] 上游遗留 TODO**（justauth 1.4.1 等）。

### （五）冗余/两套体系
- **C22. [P2] 三套会话机制并存**（yudao OAuth2 B 端员工 / identity user_session C 端 / wallet session 桥），吊销审计各自实现。结论：不存在两套 B 端用户体系冲突；冗余点在 token 校验路径与吊销审计。
- **C23. [P2] B 端部署体携带大量未用上游能力**（sms 四渠道回调 @PermitAll、mail、social、OAuth2 Open 全装配）。建议按 profile 关闭未用入口。
- **C24. [正面] 测试覆盖好**：495 测试文件；platform-authz 22 个含安全专项；franchise 各域跨公司拒绝/并发租户/幂等重放断言。
- **C25. [P2 缺口] 跨租户访问/文件上传/双规则叠加无专项安全测试**。

---

## D. 敏感接口清单（53 个无注解端点定性）

**高危/应修（写操作+无注解+无等价服务层强制）**
1. FileController#uploadFile/createFile/presigned-url — /admin-api/infra/file/*（C2）
2. AppFileController#upload/createFile/presigned-url — /app-api/infra/file/*
3. ConfigController#getConfigKey — 读配置值（C3）

**合理（本人/自有资源，建议补"self"注解）**：UserProfile update/password、getPermissionInfo、StaffProfileController mine/updateMine、bindWechat、messages read/readAll（服务层强制归属）、MyPostController（登录即看本人任职）、FranchiseMapController（服务层 requireReader）

**服务层有强制（建议注解显性化）**：AnnouncementAdminController 四动作（AnnouncementAccess 强制 hq-admin）、DesignPricingController#save（requireAdmin+幂等锁）、CommissionController#simulatePay（**恒抛 SIMULATION_FORBIDDEN，死端点**）、simulatedReceipt/context/receivers

**设计豁免（有注释依据）**：AssetAccess/AssetContent/CommissionFileAccess 6 个票据端点（一次性短期票据）、ContentFakeDevController（@Profile("zsdev")）、BankFlowDevController（@Profile("local")）、Provider 探针、DesignCapabilityController（HMAC）、AiJob 内部 API（requireSignature）

**上游遗留（配合 C4 处理）**：user/role/menu/dept/post/dict/sms/mail/notify simple-list 系列、OAuth2OpenController authorize/approve、AreaController

---

## E. 冗余/废弃清单

- **E1. 结论：一套员工账号（system_users）、两套顾客会话（identity user_session / wallet 桥）**——不存在两套 B 端用户体系冲突；冗余在三套 token 校验路径与吊销审计各自实现。
- **E2. [P2] wallet 桥接双轨靠 Spring 装配裁剪**，缺 Bean 静默无行为，排障成本高。
- **E3. [P2] 上游遗留模块 B 端全量装配**（C23）。
- **E4. [P3] StaffImportController legacy-design-bridge 条件装配**，部署清单需显式关闭。
- **E5. [P3] 死端点 CommissionService#simulatePay 恒抛禁用**。
- **E6. [P3] admin-ui 双门户共存**（staff 新门户 vs admin 旧门户全角色并集，与 C13 同源）。
- **E7/E8. [P3] 配置拼写双轨、dev 控制器族**（全部 @Profile("local")，保留但建议生产构建加包扫描断言）。

---

## F. 未完工功能与完成方案

- **F1. [P2] B 端部署仍处"候选/暂不部署"状态**（README.legacy.md：2026-11-15 改造"本次为未部署代码"）。上线前先落地 C1/C2/C8/C13 四项。
- **F2. [P2] system 短信 IP 限流 TODO 未做**（C5）：sendSmsCode 加 @RateLimiter（IP+mobile 双键）。
- **F3. [P2] 模拟支付通道已禁用但链路保留**（F3/E5）：真实支付接入后移除模拟端点，过渡期收敛 dev profile。
- **F4. [P3] 财务域 OrgScope 接入未完成**（C8）：三域按 _template 规范补 OrgScopeCustomizer + PG 集成测试。
- **F5. [P3] justauth 升级等待**：不启用社交登录可从 B 部署体剔除。
- **F6. [P3] 补跨租户访问与文件上传安全测试**（C25）。

---

## 重点结论（Top 5 行动项）
1. **C8** 财务/资产/设计三域补 OrgScope 注册（数据隔离硬缺口）
2. **C2** infra 文件上传加权限注解+类型/大小校验+下载鉴权
3. **C1** system:tenant:visit 收紧为平台租户超管专属+强制审计
4. **C13** 管理面敏感接口从"角色并集"收敛到"当前岗位"口径
5. **C15/C25** 补跨租户访问与双数据权限规则的安全测试

整体评价：授权核（X-Post-Id 实时校验+OrgScopeRule fail-closed+HMAC 内部 API+日志脱敏）高于 yudao 上游水准；主要风险集中在**财务/资产三域未入 SQL 隔离、管理面双口径、infra 文件面**三处，均为可定位可修复的结构性问题，未见可被普通加盟商直接利用的 P0 越权。
