# 05 · 小程序管理端 + 账号/登录/授权域 逐函数级审查（原始报告）

> 分析基线：分支 `perf/launch-flicker-20261201`（基于 main 818f9936），只读分析。
> 标注「含WIP」文件为启动闪烁优化中间态，不把其未完成态当缺陷。

---

## A. 管理端页面清单与职责

**pages/account/**（账号域 · account-workflow 分包）
| 页面 | 行数 | 职责 |
|---|---|---|
| index.js | 513 | 巨型多视图容器：登录（账号/微信/短信策略+强制改密+协议弹窗）、个人资料、身份切换、成员与权限（开通员工账号/撤岗/停用/离职交接/紧急撤权）、消息中心、学习中心旧视图、服务订单/甄选（已收口为展示） |
| store-map/index.js + model.js | 213+261 | 门店/品牌地图（总部全域、门店单品牌），marker/行政区三级筛选 |
| store-profile/index.js | 54 | 加盟商资料维护（boss 专用，PUT /platform/org/store-profile，409 冲突提示） |
| training/index.js | 231 | 学习中心/商学院：课程列表、视频/音频播放+心跳、资料下载、阅读确认 |
| announcements/index.js + detail + model | 95+48+53 | 平台公告列表（防 offset 漂移的前缀重建算法）+详情+登录 return 路径 |
| settings/index.js | 23 | 仅总部 hq-admin 可进的隐私设置壳 |
| sales/index.js | 11 | 旧版业务"我的"入口跳转壳 |
| message-center.js / platform-messages-page.js | 29/90 | API 消息行建模/消息页行为混入 |
| assets/ | 0 | 死目录（index.js 空文件，未在 app.json 注册） |
| header/ procurement.js | 1/2 | 头部组件（含WIP）/本地采购模型兼容转发 |

**pages/admin/**（management-workflow 分包）
| 页面 | 行数 | 职责 |
|---|---|---|
| owner-page.js | 356 | 老板四页共用基座（home/finance/performance/detail）：平台绩效+经营汇总、月度归档快照、飞行守卫、本地账簿链已收口 |
| home/ finance/ detail/ | 各1 | owner-page 实例化壳 |
| finance-desk/index.js + platform-actions + workbench + journey + design-finance + allocation-candidates + payment-recovery + book-source + contract-receipt-correction | 283+421+317+258+220+191+148+69+51 | 财务工作台：收支/台账/对账/月末确认/登记（粘性幂等）/付款挂起恢复/更正链/设计费原单；profile 视图复用 profile-page |
| tasks/index.js + cycle.js + cycle-version.js | 387+179+90 | 绩效任务（派发/改派/手动凭证/归档/修订）+ 绩效周期提交复核 |
| payroll/index.js + model | 241+109 | 薪酬核算（门店读写/总部只读，不确定态粘性重试） |
| accounting/index.js + model | 110+57 | 项目核算确认 + 快照历史 |
| department/index.js | 110 | 老板业务/工程部门概览（指标+成员+重点项目） |
| commission/index.js | 175 | 提成规则/发放/人工核对（凭据上传） |
| brief/index.js | 172 | 月度经营简报 + 快照归档 |
| todos/index.js | 63 | 老板待办板（平台待办过滤） |
| index.js / operations.js | 27/11 | 旧聚合页路由壳（语义分流） |
| performance/index.js | 15 | 历史模式守卫 + owner-page('performance') 双重包装 |
| profile/index.js | 11 | 跳 /pages/profile 壳 |
| organization-views-v2.js / performance-views.js / cross-evidence-views.js | 21/16/9 | **死代码，全仓无引用** |
| header/owner-header/owner-nav | 1/1/10 | 头部与老板底栏（两态图常驻，含WIP） |
| assets/ | 0 | 死目录 |

**pages/headquarters/**（headquarters-workspace 分包）
| 文件 | 行数 | 职责 |
|---|---|---|
| index.js | 182 | 总部总控（概览/账本/六类财务数据列表+筛选+CSV导出+分享） |
| workbench.js | 103 | hq-admin 经营驾驶舱（dashboard+canvas 趋势图） |
| franchises.js | 213 | 加盟商名录（品牌/区域/签约/使用状态筛选+防抖搜索） |
| detail.js / franchise-detail.js | 163/102 | 客户/工程/财务原单详情、附件下载（魔数校验）、加盟商详情 |
| external.js / files.js | 43/138 | 外部委托版本建模 / 文件下载-预览-导出-分享（授权范围二次校验） |
| session.js / api.js / model.js 等 | 51/75/169/7/51/53 | 会话票据守卫（epoch+scope+tenant 三重）/API 层（参数强校验）/视图模型 |

**pages/management/**（原生 Tab）
| 文件 | 行数 | 职责 |
|---|---|---|
| index.js | 42 | 角色路由 Tab：API 岗位优先分流至 admin/home、finance-desk、headquarters、hq-design-admin；其余空态+登录引导 |
| staff-search.js | 6 | **死代码，无引用** |

**pages/profile/**（原生 Tab）
| 文件 | 行数 | 职责 |
|---|---|---|
| index.js + profile-page.js | 1+226 | 我的页工厂：身份卡、未读、公告标题、在学课程、角色入口矩阵（entries/managementEntries）、管理台链接（复制浏览器地址） |

---

## B. 登录/授权前端链路时序（函数级）

**1) 冷启动自动登录**（pages/home/index.js，含WIP）
`App.onLaunch` → `legacy-storage-cleanup.run()`（清 zhongshu-* 残留）→ 首页 `onShow`：`__resumeSeq` 代次 → 有 token 时 `setData({resuming:true})` 渲染骨架 + `Preload.preload(landingPackage(currentApiPost()))` 并行预下载分包 + `armResumeTimer(1200ms)` 慢提示 → `auth.restoreSession()`（api/auth.js:45，restoreFlight 单飞）：`myPosts()`（GET /platform/posts/mine）→ 代次校验 → 空列表 `logout()+notifySessionExpired()+throw`；否则按 `http.currentPostId()` 匹配或取首个，`savePosts()` + `saveSession({postId})`（sessionGen+1）→ `openApiHome()`：`O.navigation(apiContext(post)).tabs[0]` → `switchTab`（native）或 `reLaunch`（专属工作台）。

**2) 账号密码登录**（pages/account/index.js）
`onLoad(view=login)` → `loadLoginPolicy()`（GET /platform/auth/login-policy，loginPolicyPromise 去重、`__policySeq` 防 onShow 竞态）→ `accountLogin()` 校验账号/密码 → `ensureLoginConsent('account')`（版本比对 zs-login-consent-v1，未同意弹协议层）→ `submitAccountLogin` → `cancelLoginFlow()`（loginGeneration/accountLoginSeq 双代次前移+清敏感字段）→ `auth.accountLoginByName`（POST /platform/auth/account/login，携 consent+loginVersion:2）→ `requirePasswordChange` 分支 → `pendingAccountLogin` + `submitNewPassword`（6–64位、UTF-8字节≤72）重登 → `finishAccountLogin` → `loadLoginSession`：`auth.saveLogin`（清旧账号岗位缓存/资料归属，saveSession）→ `postLoadGuard()` 捕获代次 → `myPosts()` → 空任职报错登出 → `savePosts`+`saveSession({postId})` → `goAfterLogin`：**return 白名单**（≤300 字符且命中 services/selection/store-map/training/build projects-record/公告/profile/wallet 白名单才直达，否则 `openApiHome`）。

**3) 微信登录**：`startWechatLogin` → `auth.login`（wx.login 取 code → POST /platform/auth/wechat-login{appid,loginCode,phoneCode,loginVersion:2,consent}）→ `needPhone/needBind` → 渲染手机号授权按钮 → `onWechatPhoneNumber` 校验 generation 携 phoneCode 重试。

**4) 401/过期**：http.js `request` success：HTTP 401 或 body.code===401 → `retryUnauthorized`（sessionGen 相同且可续登 → `refreshSession`（refreshFlight 单飞、同 refreshToken 合并、成功要求 userId 相等）→ 原请求 `resumed:true` 重放一次）→ 仍 401 → `handleUnauthorized`：钱包域（skipSessionGuard）只报错；旧会话（gen 不匹配）静默；当前会话 `clearSession()`（清 4 键+设计图缓存+资料归属）→ `unauthorizedHandler`（auth.js:183 模块级注册）：顶层页面有 `handle401` 则豁免，否则 `wx.reLaunch('/pages/account/index?view=login')`。

**5) 岗位失效**：body.code===1103000002 → `postInvalidRecovering` 去抖 → `auth.recoverPostInvalid(postId)`：捕获 gen → `myPosts()` → `savePosts` → 选与失效岗不同的首个有效岗 `saveSession({postId})` 返回 switched；无替代 `logout()+notifySessionExpired()`；失败路同样登出；两路均 `endPostInvalidRecovery()`。

**6) 身份切换**：identity 视图 → `selectApiPost` → `O.enabled` 校验 → `auth.switchPost`（saveSession{postId}，gen+1 → 所有 requestGuard/sessionGuard 失效）→ `refresh()` + `openApiHome`。页面数据隔离靠三件套：`api-scope.js` 指纹（gen+userId+tenant+postId+orgId+roleCode+permissions）比对、http 层 storageMemo（含WIP）、`utils/account.js` profile 归属校验（platform-profile.belongsTo）。

**verify-profile-cache-isolation.cjs 断言**：①换账号时挂起/失败的 profile 请求不得显示上一账号，null 资料明确清空；②编辑页换账号清旧输入，同用户切岗/续期保留已归属资料；③logout/clearSession/HTTP401/body401 四路都清资料归属且保留业务草稿（drafts/personal）；④旧会话 401 与迟到资料响应不得清理/覆盖新账号；⑤冷启动只展示当前记住账号缓存，不记住会话与旧无归属访客清场；⑥旧令牌缺 userId 不信历史资料；⑦后端资料 ID≠登录 ID 拒绝写缓存且 ID 不经 Number 截断（雪花串）；⑧头像 upload/PUT 两阶段换账号旧操作不写新账号不弹 toast；⑨本地头像 saveFile 迟到跨 login/hide/unload 不落资料；⑩资料保存使旧 GET 失效不回退；⑪加载中离开再返回重新请求。

**verify-api-role-pages.cjs 断言**：①8 角色×6 受保护视图（profile/messages/identity/devices/permissions/binding）API 会话可进且 apiLoggedIn=true；②guest identity → redirectTo login；③API sales 不得进 legacy feedback（转 access）；④非 boss/owner 直接调 addMember/revokeRow/toggleActiveRow 不发任何 org API 请求、不弹管理确认；⑤确认弹窗打开期间切岗后不得撤岗（请求全为 GET）；⑥profile 展示与管理入口来自当前 StaffPost（boss→成员与权限/加盟商资料；sales-lead→客户转交页；project-manager→工程项目页）；⑦finance-lead 不进退役团队别名；⑧12 组 orgType/roleCode 登录与切岗一次导航直达专属工作台；⑨本地身份与 API 身份路由互斥（API engineer 覆盖 stale 本地总部身份）；⑩财务默认态按 orgType（store=receivables，hq=payables），非财务不进 desk。

---

## C. 问题清单

### 登录组
1. **[P1] api/http.js:370-371（含WIP）** `upload()` 仍各读两次 token/postId，与 request() 的单次读取（:284-287）语义不一致；建议对齐为 sent 变量。另 upload 不支持 `opts.base`（request 支持），契约不对称。
2. **[P2] api/http.js:295** timeout 下限被强制抬到 15s，调用方无法快速失败。
3. **[P2] api/http.js:367** upload() timeout 固定 15s 不可放宽 — 弱网大图易失败。
4. **[P2] api/auth.js:189（含WIP）** 全局 401 `wx.reLaunch(login)` 清空页面栈，长表单丢失；豁免依赖每页实现 handle401，新页面易漏。建议带 return 的重登录。
5. **[P2] api/http.js:236-241** refreshSession 对后端 404/400/502 走清会话登出 — 后端滚动发布顺序错误会踢掉全体用户。建议 404/5xx 归类「暂未完成」可重试。
6. **[P3] api/http.js:274** anonymous 白名单硬编码正则，新增公开接口漏配会带旧 token 触发续登抢占。
7. **[P3] api/http.js:60** expiryMillis 隐式依赖后端时间字符串格式（+08:00），格式变更走不同分支。
8. **[P3] pages/account/index.js:52** maskedPhone 与 PP.maskPhone 双实现，首帧用无保护版，短串错位遮罩。
9. **[P3] pages/home/index.js:22（含WIP）** 「暂无有效任职」静默登出无提示，用户无感知。

### 开通（账号开通入口）组
10. **[P2] pages/account/index.wxml（api-members 段）+ index.js:362** 员工手机号明文展示，与本人资料页遮罩口径不一致；建议列表脱敏、点按展开。
11. **[P2] pages/account/index.js:362 copyStaffAccount** 初始密码明文写剪贴板（含账号+密码+门店整段），剪贴板可被其他 App 读取；建议密码单独复制并提示即用即清。
12. **[P3] pages/account/index.js:191** `leavers/apiLeavers` 变量名实际是**在岗成员列表**，语义误导。
13. **[P3] pages/account/index.js:356** 同号候选仅从已加载在岗名单找，历史停用账号不在列表时提示「联系总部」；可让后端在 1101000023 响应中携带候选。

### 权限组
14. **[P1] 双身份体系并行**：`utils/access.js`（本地 demo 身份）与 `utils/organization.js apiContext`（API 岗位）两套角色枚举并存；`utils/workbench-nav.js:7` API 优先、未知 roleCode **回退本地身份**。verify-api-role-pages 只对两页断言互斥。建议收口为 API 岗位缺失即访客态，下线本地身份回退。
15. **[P2] utils/account.js:35 vs organization.js:5** 两份手写角色能力枚举人肉同步，hq-operations/hq-design-admin 口径散落特判。建议角色能力矩阵单源化。
16. **[P3] utils/api-scope.js:8** fingerprint 含 `p.permissions`，需与后端确认契约中是否存在该字段；savePosts 缓存不随权限变更刷新。
17. **[P3] utils/workbench-nav.js:8** 未知岗位 console.warn 无上报，后端新增岗位导致导航回退无人知晓。
18. **[说明]** 页面级守卫是 UX 守卫可绕过，安全边界完全依赖后端 X-Post-Id 校验——架构正确，但每个新 API 必须有服务端鉴权，前端守卫不能当授权实现。

### 请求层组（WIP 方向评估）
19. **[WIP 评估·正向]** storageMemo（http.js:31-54）设计论证充分，verify-launch-experience.cjs 断言完备，方向正确。
20. **[P2] http.js:40-44（含WIP）语义风险**：模块外对 storage 直写在同段同步代码内不可见（memo 命中旧值），全仓依赖「下一段可见」纪律，无工具强制。建议 lint 规则或开发期 no-op 写入检测。
21. **[P2] http.js:290-341** 无请求取消通道（RequestTask 未保存），也无 GET 并发去重（仅 company-points.js 有局部实现）。
22. **[P2] http.js:337-339** 网络层 fail 直接 reject({code:-1})，无重试/退避；弱网首屏一次失败即报错。建议幂等 GET 自动重试 1 次。
23. **[P3] http.js** 无 request-id/trace 头，线上排障只能靠时间戳对齐。
24. **[P3] pages/admin/finance-desk/index.js:84** 运行时替换实例 setData 方法监听 platformTodos — monkey patch 可读性差，建议显式回调。

### 页面质量组
25. **[P1] pages/account/index.js 整体**：513 行 26 个 view 巨型单页，refresh() 约 100 行、单次 setData 60+ 键，onShow 全量计算与当前 view 无关数据。建议按 view 拆分组件或懒计算。
26. **[P2] 死代码（grep 证实零引用）**：`pages/admin/organization-views-v2.js`、`performance-views.js`、`cross-evidence-views.js`、`pages/management/staff-search.js`；`pages/account/assets/index.js`、`pages/admin/assets/`（空文件未注册）；`pages/account/procurement.js`（转发壳）及 account/index.js 中被 showcase 重定向后不可达的本地服务订单/采购链（submitProcure/confirmPurchase/orderAction/perform + utils/account.js:51-66 transition 约 250 行）。建议整批删除。
27. **[P2] pages/admin/owner-page.js:296-311** `form.staff[d.person]` 在 form.staff 未初始化时 TypeError（latent bug）；`goalFieldInput` 同。随死代码清理为 fail 提示壳。
28. **[P3] pages/admin/performance/index.js:10-14** 第二次包装 onShow 的函数体只有注释无逻辑（死包装）。
29. **[P3] pages/admin/department/index.js:43** nickname 拉取失败完全静默无降级；全范围 `catch(() => {})` 共 7 处，多数可接受，用户可见数据建议降级文案。
30. **[P3] pages/headquarters/franchises.js:73 + headquarters/index.js:26** 静态 regions 目录每次 onShow 重拉，建议按租户内存缓存。
31. **[P3] custom-tab-bar/index.js:8-13（含WIP）与各页 `bar.setData({selected})` 双写选中态**，建议统一走 refresh 单入口。

### 安全组
32. **[P2] storage 明文清单**：`zs-api-token-v1`、`zs-api-resume-v1`（**refreshToken 30 天长效凭据**）、`zs-api-posts-v1`、`zs-api-tenant-v1`、`zs-api-user-v1`、`zs-login-default-account-v1`、`zs-login-consent-v1`。密码不落盘（好）；refreshToken 明文落盘属小程序惯例但可提级；rememberDefault 默认 true。建议敏感设备 remember=false 引导、评估 TTL 缩短。
33. **[P3] utils/fr-web-link.js:88 resolveHost** 读 storage `zs-fr-host` 覆写不校验 devtools 平台，与 runtime-base 策略不一致（有主机白名单兜底）。
34. **[P3] 全项目无 onShareAppMessage** — 分享卡片 URL 暴露内部页面拓扑（无 token 泄漏）。建议管理端页面显式禁用转发。
35. **[P3] 财务/经营页面无截图水印** — 合规取舍项，与业务确认。
36. **[正向]** 敏感防护到位：maskPhone 前三后四、headquarters/files.js 附件魔数校验+32MB 上限+授权二次比对、fr-web-link 主机白名单、hq 原单 id 强校验。

### 半成品组
37. **[P2] profile-page.js:64-68 与 admin/index.js 路由表脱节**：legacy 老板 managementEntries 的「审批设置/我的规矩/门店资料/操作记录」落到兜底财务工作台，语义错位。建议删 legacy 四项或补映射。
38. **[P2] owner-page.js 配置族收口为 fail 提示**（save/saveRules/saveConfiguration/assignmentChange）：月度目标/我的规矩/审批设置/门店资料入口仍在但功能不可用，属有意降级；建议入口隐藏或给浏览器管理台引导。
39. **[P2] account/index.js 服务订单/展陈设计/众墅甄选**：下单→订单→方案→交付全链小程序端未上线（showcase 重定向），titles 与 data 保留全套表单逻辑（见26条）；`submitFeedback` API 会话 fail「暂未开通」。
40. **[P3] admin/operations、admin/index、sales/profile 旧入口壳双层跳转链路长**，owner-page go() actions 表写死，建议收敛直达。
41. **[P3] pages/account/index.js:133 lesson()** 旧 learning 视图课程播放是占位弹窗；建议旧视图 onLoad 强转 training 后删除。
42. **[说明]** console.log 无残留、无 TODO/FIXME、假数据仅在 demo 标记过滤逻辑（防护）。

---

## D. 半成品页面清单与完成方案

| 页面/功能 | 缺什么 | 完成方案 |
|---|---|---|
| 服务订单链（account services/request/order/plan/delivery/cancel） | 下单→方案→交付→取消全流程仅本地演示且入口被屏蔽 | 决策：接 /franchise 服务工单域 API，或彻底删除约 300 行本地链 |
| 众墅甄选/采购（selection/product/procure/purchases/purchase） | 商品浏览为静态数组，无商品 API | 接甄选商品目录接口或下线入口 |
| 反馈（help & feedback） | API 会话 submitFeedback 直接 fail | 接消息中心 system 域或建 /platform/feedback 接口 |
| 月度目标设置（admin targets） | owner-page save() 收口为 fail | 引导到 /pages/admin/tasks，入口隐藏 |
| 审批设置/我的规矩/门店资料（admin settings/rules/company/activity） | 本地命令链删除，无平台接口 | 接管理台 Web（复用 ADMIN_LINKS 模式），修 D-37 错位跳转 |
| 旧 learning/course/resource 视图 | 课程播放占位弹窗 | training 分包已承接，删旧视图保留重定向 |
| 总部「加盟商往来/设计款到账进度」（finance-desk partners/statement） | platformNotice '即将上线' | 接 /platform/headquarters 或 /franchise/finance 对应域 |
| admin/performance 双包装 | 死包装无逻辑 | 合并单次包装 |
| 死模块四件套 | organization-views-v2 / performance-views / cross-evidence-views / staff-search 零引用 | 删除 |

---

## E. 前后端契约风险

1. **[高] POST /system/auth/refresh-token**（http.js:217-221）：form-urlencoded body `refreshToken=...`。若后端（芋道系）默认 query/JSON 取参，续登全量失败并清会话（叠加 C-5）。上线前必须联调确认。
2. **[高] GET /platform/posts/mine 返回裸数组且允许 null 元素** — 若后端改 `{list:[...]}` 包装，restoreSession 把全体用户 logout。建议前端「非数组即抛错」防御。
3. **[中] POST /platform/auth/wechat-login** consent 结构、loginVersion 语义、错误码 1104000016 为前端自定义契约，后端策略升级需同步 login-policy。
4. **[中] 错误码硬编码耦合**：1103000002/1101000023/1104000016/1116000001/1099000000/1099000001/1102000003/1102000018 决定粘性重试语义，后端改码会静默改变重试行为。
5. **[中] /platform/profile/mine**：mergeProfile 强校验 remote.id===登录 userId（雪花串）；mobile 字段 null=明确清空；头像 URL ≤512 且 http(s)。
6. **[中] /platform/org/staff-accounts** 响应含 initialPassword（仅本次返回、48h 有效、微信登录后失效）；字段改名前端展示缺块。
7. **[中] /platform/org/handover-preview** status 枚举 SCAN_FAILED/NOT_INTEGRATED/HANDED_OVER/PENDING_UNASSIGNED/ORGANIZATION_SHARED 硬耦合。
8. **[中] /platform/headquarters/context** 前端校验 readOnly+tenantId/headquartersOrgId/postId/roleCode 全等，DTO 改名即全体总部功能 403。
9. **[中] /franchise/performance/operating/reconciliation** period+sourceSignature 快照签名机制前后端强耦合，错误码 1116000001 触发重读。
10. **[低] /training/app/****：域前缀特殊；url(ticket) 拼 ticket.path（须以 / 开头）；ticket?purpose= 把 query 拼在 POST URL 上。
11. **[低] /platform/announcements/app** {list,total} + status==='PUBLISHED' 校验；total 漂移主动抛「公告列表刚有变化」重载（依赖后端排序稳定）。
12. **[低] /franchise/company-points** BIGINT 必须字符串传输（依赖后端序列化纪律）；purchase() reject 403「模拟充值已停用」为前端写死的接口下线占位。
13. **[低] DELETE /franchise/finance/payments/{id}** 后端不读 Idempotency-Key 但前端仍带头（已注释）。

---

## 总体评价

异步治理（会话代次、序号守卫、粘性幂等键、迟到响应丢弃、雪花串防护、附件魔数校验）达到高水准，verify 脚本构成有效回归网。主要债务三处：**account/index.js 巨型多视图容器**（25/26条）、**本地 demo 身份与 API 身份双轨未收口**（14/15/37条）、**收口后的死代码与错位路由**（26/37条）。WIP 方向正确且有 verify 护航，遗留风险点是模块外同段同步写 storage 的可见性纪律（20条）与 upload() 未同步优化（1条）。无 P0 级现行缺陷；最高优先级为 C-1/C-5/C-14/C-25 与 E-1/E-2 上线前联调确认。
