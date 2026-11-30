# 01 · 后端身份/账号域逐函数级审查（原始报告）

> 分析基线：backend-main 分支（0262382f），只读分析。路径为 `git show backend-main:"平台程序/<path>"` 可取的分支内路径。
> 身份/账号域分布在四个模块：① yudao-module-identity（C端设计小程序）② platform/platform-identity（B端登录）③ platform/platform-authz + platform-org（账号开通/多身份鉴权）④ yudao-platform-operations/OrganizationProfiles（老板交接）。

---

## A. 模块清单与职责

**yudao-module-identity（C 端设计平台身份域）**
| 包/类 | 职责 |
|---|---|
| account/AccountLoginService | 微信 code2session 登录、账号 find-or-create（NESTED 保存点幂等）、兼"我的"页资料读写 |
| account/AccountProfileService | 昵称/头像更新 |
| account/AccountProvisionAdapter | external_key 幂等开通服务账号+技术型 grant |
| account/JdbcAccountStateAdapter | 写操作前 FOR SHARE 校验账号 ACTIVE |
| session/UserSessionService | user_session 签发/校验/刷新/吊销（SHA-256 落库，2h/30d） |
| session/IdentitySessionPortAdapter 等 | 会话解析/铸造端口适配 |
| wechat/RealWechatIdentityAdapter | 直连微信 jscode2session；session_key 唯一出口是支付签名 |
| wechat/StubWechatIdentityAdapter | 联调替身（生产由启动守卫阻断） |
| wechat/WechatIdentityException / WechatLoginFailure | 失败四分类 |
| accesscode/AccessCodeCipher | 授权码 HMAC-SHA256(pepper) + AES-256-GCM 批次制品 |
| accesscode/AccessCodeService / RedemptionService / AccessGrantService | 批次生成/兑换事务链/授权撤销 |
| activation/ActivationRequestService | 开通申请（PENDING + 人工审批） |
| privacy/PrivacyService | 协议同意事实与数据主体请求 |
| controller/admin/*、controller/app/* | 运营面与小程序面入口 |

**platform/platform-identity（B 端登录域）**
- FranchiseAccountAuthService：pf_franchise_account.login_name 密码登录 + 首次强制改密 + Redis 失败锁定（5次/15min）
- LoginPolicy / AccountPasswordRules：协议同意与输入归一化
- TokenIssuer/YudaoTokenIssuer：底座 OAuth2 令牌签发/吊销
- StaffAccountDirectory：员工账号按手机号解析
- StaffSmsLoginServiceImpl + SmsCaptchaService（Lua 限流）+ sms/{Tencent,Stub,Disabled}SmsClient
- StaffWechatLoginServiceImpl + wechat/{Real,Stub}WechatStaffClient（手机号自动绑定）
- StaffWechatBindingServiceImpl / CommitService / ExplicitBindingServiceImpl：绑定生命周期、换码短事务复核
- controller/admin/PlatformAuthController、StaffWechatBindingController

**platform/platform-authz**
- FranchiseOnboardService/Controller：加盟商开通（组织+老板+账号+别名，同一事务，三把 advisory 锁）
- StaffAccountOnboardService/Controller：门店 boss/owner 为员工开户
- OrgOnboardService：通用组织开通
- OrgAccountAdminService/Controller：总部重置加盟商密码（request_key 幂等+审计+令牌吊销）
- OrgDirectoryService：组织目录与老板账号展示
- RequestCurrentPost/PostPermissionEvaluator/Access/OrgScopeRule：多身份（X-Post-Id）实时鉴权
- MyPostController：任职列表与工作区能力清单

**platform/platform-org**
- FranchiseAccountNaming：登录名/别名拼音生成
- InitialAccountPassword / StaffInitialPasswordPolicy：初始密码 48h 状态机、微信登录退役
- SystemDirectory/YudaoSystemDirectory：底座 system_users/dept/role 桥接
- StaffPostServiceImpl：岗位分配/撤销（advisory→posts→org 锁序）；OrgServiceImpl
- StaffImportService：员工批量导入

**关联**：yudao-platform-operations/OrganizationProfiles（总部资料修正/老板交接/手机号修正）；yudao-server/dev/SmsDevController（local 出码）；ZhongshuWiringEnvironmentPostProcessor + RealServiceWiringPolicy（生产禁 stub 守卫）。

---

## B. 核心流程梳理

**B1 加盟商开通全流程**
1. `POST /platform/org/franchise-preview`（@ss.hasPermission('platform:org:onboard')）→ FranchiseOnboardService#preview → FranchiseAccountNaming#describe（orgName=`brand-省市区-老板`、baseLogin=`品牌缩写-regionCode-areaPinyin`）→ #availableLogin 试探
2. `POST /platform/org/franchise-onboard` → @Transactional #onboard（FranchiseOnboardService.java:79-138）：
   - 输入校验（手机号 1\d{10}、备注≤500、拼音 override 小写）
   - 三把事务级 advisory 锁：franchise-mobile:{tenant}:{mobile}、franchise-login:{tenant}:{baseLogin}、org-onboard:{tenant}:store:{orgName}
   - 手机号幂等：userIdByMobile（多在岗→STAFF_MOBILE_AMBIGUOUS 拒绝）；停用用户拒绝
   - (tenant,org,BOSS) 命中同用户 → requireActiveOrg + assignPostInOrg 幂等复岗（重开不重发密码）
   - 新开：createOrg → InitialAccountPassword#generate → createUserWithPassword（username=手机号；bcrypt cost10 二次覆盖）→ assignPostInOrg(boss) → INSERT pf_franchise_account（UNIQUE(tenant,login_name)/(tenant,org,user)）→ 别名批量插入 → pf_staff_password_policy(require_change=TRUE)
3. 初始密码仅本次响应返回一次；@ApiAccessLog(requestEnable=false,responseEnable=false) 防日志泄漏
4. onboardWithDistrict 追加区县归属校验（pf_map_matches_city 不匹配回滚）

**B2 员工账号开通**：StaffAccountOnboardController#open（@post.has('platform:org:manage')）→ operator 实时岗位校验（本门店 boss/owner）→ requireEmployeeRole → advisory 锁×2（franchise-mobile + 全租户 franchise-staff-login）→ userIdByMobile 复用或新建 → availableLogin（拼音+序号，唯一键兜底）→ INSERT STAFF 账号行+别名 → 指派岗位 → 一次性初始密码

**B3 微信登录（B端）**：POST /platform/auth/wechat-login（PermitAll + 同意校验）→ appid 白名单 → code2session（事务外）→ bindingMapper.selectActive(appid,openid) → 命中且 valid → issue()（先 retireAfterWechatLogin 退役初始密码）；失效 → revoke（MOBILE_CHANGED/USER_DISABLED 额外 revokeAll）+ 审计；未绑定 → needPhoneNumber → phoneNumber（仅大陆 11 位）→ findByMobile 在岗过滤（多候选 STAFF_PHONE_AMBIGUOUS）→ CommitService#commit 短事务（FOR UPDATE system_users → 复核 → revalidateActivePost → bind），DuplicateKey 后复核并发赢家

**B4 密码登录（B端）**：POST /platform/auth/account/login → #authenticate：ensureNotLocked（Redis 5次/15min）→ #lockPasswordPolicy（FOR UPDATE 串行化首改）→ isPasswordMatch（不存在账号用 DUMMY_PASSWORD_HASH 等时序防枚举）→ require_change 分支（48h+新密码校验+cost10 落库）→ clearFailures → YudaoTokenIssuer#issue

**B5 短信登录**：/sms/send → SmsCaptchaService#sendLoginCaptcha（Lua：60s 间隔、日 10 条）→ TencentSmsClient；/sms/login → verifyLoginCaptcha（Lua：一次性、错 5 次作废）→ findByMobile → issue

**B6 C端微信登录/会话**：POST /design/v1/auth/wechat-login（@RateLimiter 30/min/IP）→ AccountLoginService#login → codeToSession（四分类译码）→ resolveAccount（NESTED 保存点 + 部分唯一索引冲突重查）→ hasActiveGrant → UserSessionService#issue（SHA-256；2h/30d）。刷新 /token-refresh → refresh（account FOR SHARE → session FOR UPDATE → 旧对吊销 → 新对签发 + grant 重判）。兑换 /design/v1/access-code-redemptions（会话+10/min）→ redeem（码行 FOR UPDATE → 幂等裁决 → grant ON CONFLICT）

**B7 多身份切换**：登录后 GET /platform/posts/mine 列全部任职；每请求 X-Post-Id → RequestCurrentPost#resolve（findActivePost 实时校验，请求级缓存）→ PostPermissionEvaluator#@post.has 只按当前岗位判权限（避免 @ss.hasPermission 角色并集越权）；无头时唯一任职自动选定、多任职抛 POST_SELECTION_REQUIRED

---

## C. 问题清单

### 开通维度
- **C1. [P1] 老板交接对"经标准开户的在岗员工"必然触发唯一约束冲突，交接功能实际不可用** OrganizationProfiles.java:125：接任人必须是本组织在职成员（必然已有 (tenant,org,user) 的 STAFF 行），V20261115.710 的 UNIQUE(tenant_id,org_id,user_id) → UPDATE pf_franchise_account SET user_id=target 后 BOSS 行与 STAFF 行同键冲突 → DuplicateKeyException 500。测试 fixture 只插 pf_staff_post 不插 STAFF 行，恰好绕开。修复：交接时先合并/删除同键 STAFF 行（别名迁到 BOSS 行），或唯一键改 (tenant_id,org_id,account_type,user_id)。
- **C2. [P2] 登录名探测 check-then-act 冲突无业务化转译** FranchiseOnboardService.java:149-160：UNIQUE 冲突抛裸 DuplicateKeyException → 前端 500 而非"账号已存在请重试"。StaffAccountOnboardService#availableLogin 同理。
- **C3. [P2] 员工登录名分配用全租户全局锁** StaffAccountOnboardService.java:62：franchise-staff-login:{tenant} 串行所有门店；可收窄为 franchise-staff-login:{tenant}:{base}。
- **C4. [P2] 员工 parent 资料回退分支硬编码品牌与伪造登录名**（:111-114 "hjmz-store"+orgId、"合家美宅"）写入 STAFF 行，属半成品数据回填。
- **C5. [P3] 后缀跳号与 O(n) 探测**：suffix=1 无 "-1" 序号断档；最坏 10000 次 COUNT。
- **C6. [P3] 初始密码哈希两段写入**（先底座默认 cost 再覆盖 cost10）。
- **C7. [P3] 开通申请 submit 无事务无锁**（ActivationRequestService.java:62-77），并发双击可产生两条 PENDING。
- **C8. [P3] 手机号幂等跨租户口径**：userIdByMobile 限本租户，多租户下同一老板手机号会开两个账号（当前单租户，风险暂不成立）。

### 登录维度
- **C9. [P2] B端全部匿名登录端点无 IP 级限流**（PlatformAuthController.java:66-118 四个 @PermitAll 端点均无 @RateLimiter；对照 C 端有 30/min/IP）。锁定是 per-user 的，攻击者可每 15 分钟无限重锁任意老板账号，或低速密码喷洒。修复：IP/租户级 @RateLimiter + 锁定事件告警。
- **C10. [P3] 两条登录入口对"锁定"的暴露口径不一致**（loginByName 伪装为凭据无效 vs login 直接抛 ACCOUNT_LOGIN_LOCKED）。
- **C11. [P3] 密码强度三处口径不一致**（首改 ≥6 无种类要求 vs 重置 ≥8 字母数字 vs 初始 16 位）。
- **C12. [P3] 协议版本硬编码**（LoginPolicy.java:13）；require() 对 consent==null && loginVersion==null 直接放行＝旧客户端旁路协议校验（接受的兼容债，需设下限时间）。
- **C13. [P3] 出码能力挂在生产服务类上**（SmsCaptchaService#peekRecentCaptcha 无 profile 守卫，仅靠调用方 @Profile("local") 保护）。
- **C14. [P2] pf_wechat_binding 跨租户解析可误吊销有效绑定**（WechatBindingDO @TenantIgnore + StaffWechatLoginServiceImpl.java:53-60 用当前请求租户判定 → 非归属租户登录会 revoke + revokeAll）。单租户部署下不成立；开第二租户即成自伤路径。
- **C15. [P3] 手机号哈希无盐**（sha256Hex(mobile)），"不存明文"注释有误导。
- **C16. [P3] 设备指纹半成品**：deviceDigest 唯一入口传 null，device_digest 全链路 NULL 无读取方。
- **C17. [P3] 会话策略**：2h/30d 固定；无互踢/无上限；用户侧无"下线所有设备"。

### 安全维度（越权核验结论）
- **C18.（核验通过）水平越权防护到位**：员工开户强制 operator.orgId==orgId；PostSnapshot 每请求实时校验；绑定审计按 org_id 过滤；总部重置密码双权限+自操作拦截+request_key 幂等。
- **C19.（核验通过）匿名防枚举设计良好**：DUMMY hash 等时序、恒空候选、锁定伪装、密码端点全部关访问日志。
- **C20. [P3] 初始密码格式可预测前缀**（恒 "Zs"+[2-9]，减熵约 11 bit，余量仍足）。
- **C21.（核验通过）密钥与凭据卫生优秀**：适配器全链路净化异常、生产禁 stub 启动强校验、AccessCodeCipher pepper≥32。
- **C22. [P3] 日志脱敏重复实现**（mask() 在 5 个类手写），建议抽 MobileMasker。

### 并发维度
- **C23.（核验通过，含正面评价）并发首登/兑换**：NESTED 保存点 find-or-create 教科书级；兑换码行 FOR UPDATE+幂等；refresh 锁序一致；岗位链路统一 advisory 锁序+部分唯一索引兜底。
- **C24. [P3] advisory 锁键空间无统一段管理**（hashtext 32bit 与 hashtextextended 64bit 混用，理论可碰撞→误串行化）。
- **C25. [P3] user_session 行无生命周期清理**，过期行仍携带 openid，表膨胀。

### 代码质量维度
- **C26. [P2] 手写 JSON 序列化可产出非法 jsonb**（AccountLoginService.java:169-190 偏好值不校验，换行/控制字符→CAST 报错 500）。
- **C27. [P2] AccountLoginService 职责过载**（登录+资料+偏好 270+ 行；两条写 account 路径）。建议拆分。
- **C28. [P3] 同一响应里两个 "permissions" 语义**（mapPermissions 实际只返回地图读权限；PostContext.permissions=Web 能力清单）。
- **C29. [P3] 压缩风格文件**（OrgAccountAdminService/OrganizationProfiles/FranchiseDirectoryService 多语句单行）。
- **C30. [P3] 类注释与实现矛盾**（ActivationRequestService 注释写"取消审批"又写"恢复审批制"）。
- **C31. [P3] onboard 公开可见性过宽**（应只走 onboardWithDistrict）。

---

## D. 冗余与废弃代码清单

- **D1. 匿名账号候选端点双实现恒空**：FranchiseAccountAuthService#matches 返回 List.of()（兼容旧客户端），建议迁移期后删除端点与 VO。
- **D2. 别名检索索引无消费方**：idx_pf_franchise_account_alias_search 全仓无 ILIKE 消费；登录解析只查 login_name；"别名查号"只剩目录展示。死索引。
- **D3. user_session.device_digest 全链路死列**（写入恒 null、无读取方）。
- **D4. StubWechatIdentityAdapter 无构造期 profile 守卫**（StubSmsClient/StubWechatStaffClient 有，口径不一致）。
- **D5. ActivationRequestService 人工审批链路为存量过渡**（注释自证自动开通曾上线又回退），可设下线计划。
- **D6. LoginPolicy.Consent 双通道兼容分支**（定时兼容债，需配下线时间）。
- **D7. MyPostController#mapPermissions** 实为单值包装，建议内联。

---

## E. 未完工功能与完成建议

- **E1. 设备指纹/多端会话治理**（C16/C17）：小程序采集设备摘要 → issue 记录 → "活跃会话列表+踢出会话+下线所有设备"接口（原语已有）。
- **E2. 别名查号能力**（D2）：恢复受控候选接口（不回显存在性）或以"登录名或别名"作为 loginByName 查询键。
- **E3. 老板交接修复**（C1，最优先）：合并同键 STAFF 行或改唯一键；补"接任人为已开户员工"集成测试。
- **E4. 多租户下的微信绑定隔离**（C14）：binding.userId 的 tenant_id 必须等于当前租户才允许 resolve/revoke，或表加 tenant_id 列。
- **E5. 密码策略统一**（C11）：以 8+字母数字为基准统一三处。
- **E6. B端登录限流与锁定告警**（C9）：四端点补 @RateLimiter(ClientIpRateLimiterKeyResolver)；锁定达阈值发告警。
- **E7. user_session 清理任务**（C25）：定时清理 refresh_expires_at 超期行。
- **E8. 开通申请并发去重**（C7）：(account_id) WHERE status='PENDING' 部分唯一索引 + submit 包事务。

---

## 测试覆盖评估

**已覆盖（质量较高）**：FranchiseAccountAuthServiceIntegrationTest（1350+ 行 37 用例）、AccountResolutionConcurrencyContractTest、WechatLoginFailureClassificationTest、SmsCaptchaServiceRedisIntegrationTest、StaffIdentityWorkflowIntegrationTest、OrgAccountAdminSecurityTest、PostPermissionEvaluatorTest、RequestCurrentPostTest。

**缺口**：① 老板交接目标为"已开户 STAFF 行员工"场景（C1 正因缺此用例漏网）；② B端匿名端点 IP 限流无回归保护；③ pf_wechat_binding 跨租户行为无用例；④ updatePreferences 非法值 jsonb 失败路径无用例；⑤ availableLogin 后缀耗尽路径无用例；⑥ 并发 refresh+revokeAllForAccount 交错无合同测试。

---

## 总体评价

身份域**安全基本面显著高于平均**——防枚举（DUMMY hash、恒空候选、锁定伪装）、凭据不落日志、密码学选型（bcrypt cost10、HMAC pepper、AES-GCM）、并发合同（保存点 find-or-create、advisory 锁序、部分唯一索引）都有合同注释和配套测试。**最需立即整改：E3 老板交接撞唯一键（P1，功能不可用级）**，其次 C9 B端匿名端点限流缺失、C14 跨租户绑定误吊销隐患。
