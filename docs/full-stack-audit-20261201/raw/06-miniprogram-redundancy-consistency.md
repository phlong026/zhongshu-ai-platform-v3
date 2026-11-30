# 06 · 小程序全局冗余/废弃/一致性审查（原始报告）

> 分析基线：当前工作树（含 WIP）。WIP 文件中的中间态不计为问题。

---

## A. 页面组质量总表

| 组名 | 注册页数 | 文件数/总行数 | 抽查主要问题摘要 |
|---|---|---|---|
| pages/business | 1 | 4/202 | 健康；硬编码演示头像/封面（E-18） |
| pages/customers | 1 | 4/10 | 薄壳，实现在 utils/sales-customers-page.js，模式统一 |
| pages/customer-flow | 1(+3) | 18/1,558 | 分层好；model.js:67 本地 today() 重复 |
| pages/contract-documents | 1 | 7/290 | alive()/revoked()/errorText() 与 4 个组逐字同构 |
| pages/design | 1 | 8/1,083 | 薄壳；wxml 硬编码 active-index={{6}} |
| pages/engineering | 1 | 18/335 | 角色分流清晰，健康 |
| pages/build | 7(+3) | 99/5,714 | workspace-page 工厂复用好；vendor/xlsx.mini.min.js 279KB |
| pages/creation | 1 | 4/30 | 薄壳；wxml 硬编码 active-index={{5}} |
| pages/studio | 3 | 59/4,469 | studio/index.js 1,201 行（全仓最大页面 JS，拆分候选） |
| pages/wallet | 4 | 16/869 | 3/4 页面是退役跳转页；api/wallet.js 全死（B-1） |
| pages/workflow | 5 | 85/8,079 | index.js 738 行多视图容器，白名单拦截设计良好；views.js 标题表 12 个已退役视图（拦截需要）；index.js:81 死数据键 |
| pages/growth | 1 | 4/263 | 健康 |
| pages/ai-video | 1 | 5/514 | 自带第三套云草稿引擎（D-4） |
| pages/external-entrust | 1 | 9/655 | upload.js/files.js 与 external-handover 几乎逐字复制（D-3） |
| pages/external-handover | 1 | 9/478 | 同上 |
| pages/home-metrics | 2 | 9/157 | 健康 |
| pages/home | 1 | 4/125 | 含 WIP，不评中间态 |
| design-migration | 18 | 147/19,136 | 最大子包；1,800+ 行已退役 AI 设计编辑器、25 个无编译器的 .scss、平行工具栈（B-4/B-5） |

## B. 冗余/废弃清单

1. **[API] api/wallet.js（211 行）全文件死代码**——无任何页面 require（唯一引用是断言"不得导入"的 verify-live-wallet-retirement 与已失效的 verify-recharge-flow）。钱包 4 页全是退役跳转页，实际账本走 api/company-points.js。处置：删。
2. **[API] api/finance.js:99 projectAccount 导出无调用方**。删导出。
3. **[API] api/franchise/design.js:39 ruleInfo 无调用方**。删。
4. **[页面] design-migration/pages/ai-design/index.js（≈1,827 行）已退役整页在包**——access.js:6-9 无条件 redirectTo library；design-retirement.js 已封禁相关 POST。处置：index 改 10 行跳转页；generating/result 保留（resume 深链依赖）。
5. **[资源] design-migration 全部 25 个 .scss 无效源文件**——useCompilerPlugins:false，微信工具不编译 scss，每页 scss 与 wxss 双份。处置：删 scss。
6. **[模板] templates/sales-design.wxml（32 行）死模板**——全仓无 import/include，内容是退役的 AI 设计销售着陆页。删。
7. **[资源] assets 未引用文件 19 个**——多数已 packOptions.ignore，但 check.png、message.png、两个 LICENSE.txt 未 ignore 且无引用。处置：直接删 check.png/message.png。
8. **[工具] utils/performance-tasks.js 应用层零引用**——只被 verify 链 require 且被 packOptions.ignore 排除出包，"只被测试用却在应用目录"。移到 scripts/fixtures。
9. **[P1][工具] utils/business.js:11 引用未定义符号 D**——loadAll() 内 5 处 D.projects.chen.id，全文件无 const D（演示数据模块删除时漏删迁移分支）。命中旧存储即 ReferenceError，demo 数据层全链不可用。修复：删迁移分支。
10. **[脚本] 118 个 verify 孤儿**（check-verify-orphan.cjs 实测，npm run check:verify-orphan 恒红且不在主链）。处置：挂主链 + 批量归档一次性验收脚本。
11. **[配置] miniprogram/project.config.json（嵌套份）双源配置**——微信工具读根份，嵌套份空壳且漂移。删。
12. **[配置] sitemap.json desc 仍为"工作台演示页面"**，过时。改文案。
13. **[文档] docs/ 2026-11-07 前批次描述演示态流程已过时**。目录头加 README 索引，不删（审计留痕）。
14. **[组件] 单用途组件驻留全局**：customer-address（仅 workflow 用）、list-row（仅 admin/operations）、todo-row（仅 engineering）。迁回页面目录。
15. **[API] api/franchise/crm.js:26 stablePrefix/previousPrefix 死参数**。
16. **[页面数据] workflow/views.js titles 表 12 个已退役视图**（拦截需要，保留但加注释区分活视图/拦截视图）。
17. **[脚本] verify-recharge-flow.cjs 对已退役钱包 API 联调永远失败**。与 B-1 一并删。
18. **[工具] design-migration/utils 平行工具栈 6 件**（第三套 SHA-256、navigation/config/request/access/api 转发层）。低优先随设计域收敛。

## C. 失效脚本实测全景

- scripts/*.cjs 共 518 个（verify-* 400、check-* 4、其他 114）+ 40 个 .py
- package.json 146 条 scripts；主 npm run check 链全部通过（"链内 33 秒"成立）
- verify 孤儿 118 个（无 npm 入口无脚本内 require）
- 实测 404 个：PASS 289 / FAIL 或超时 115（链内 50、链外 65）

**真失效（代码/契约漂移，与模拟器无关，22 个）**：
| 脚本 | 链属 | 失效原因 |
|---|---|---|
| verify-home-owner-ledger.cjs | 链外 | require 不存在的 home-native-20261118.cjs |
| verify-platform-todos-native.cjs | 链外 | 把源码文件当模块 require |
| verify-role-handoffs / business-four-flows-native / dashboard-simulator（链内 check:simulator） | 混合 | A.seed is not a function |
| verify-management-commission-page.cjs | 链内 check:management:complete | http.sessionGuard is not a function（契约已变） |
| verify-commission-version-chain / m02t05-m11t04-lifecycle | 链外 | Presentation.build / Account.loginDemo API 已重写 |
| verify-view-container-reuse / remediation / management-tab-direct / single-project-journey | 链内 | wx.* is not defined（mock 缺口） |
| verify-franchise-showcase | npm | fixture 形状漂移 |
| verify-recharge-flow | 链外 | 钱包已退役 |
| verify-full-flow-native | npm | 硬编码 macOS cli 路径，Windows 必挂 |
| verify-customer-registration-native | 链外 | 硬编码不存在的外部仓库路径 |
| verify-franchise-services-http | 链外 | Invalid URL（无默认环境变量） |
| verify-engineering-voucher-chain / operating-brief-payment-void / login-nav-takeover / engineering-pages / engineering-payment-entry | 链外/链内 | 状态机/文案断言过期 |
| verify-control-styles / design-tokens / shared-components / legacy-visible-copy | 链内 | 样式令牌断言失败（brand-header 未引用统一字阶——WIP header 改造可能正是为修它） |
| verify-creation / six-role-flow / business-completion-simulator / business-supplement / commission-person-attribution | 混合 | strictEqual/fixture 断言失败 |

环境/产物依赖失败约 40 个（qa/ 在 .gitignore 证据不入库，新机器必红）；需微信开发者工具约 45 个（*-native automator）。

## D. 重复模式清单

1. **Header 8 套实现**：brand-header（34 页）/business-header（12 页）/creation-header（5 页）+ 5 套页面级 header（JS 逐字相同）。方案：收敛到 brand-header（三态已覆盖差异），v12-navbar 留给 design-migration。
2. **金额格式化 11 处**：utils/money.js 已单源，但 build/payment-plan、workflow/quote-export/sheet、finance-workbench-view、admin/accounting/model 等 11 文件自定义（三种口径）。方案：统一改引 money()。
3. **external-entrust vs external-handover 上传层逐字平行**：与 contract-documents、customer-flow/upload、build/external-handover 同为"ticket 上传+会话失效复活"五段式。方案：抽 utils/file-slot-page.js mixin。
4. **云草稿引擎 3 套**：ai-video/video-draft、studio/characters/profile-draft、design-migration/budget-draft。共同 owner/cache/revision/flight 机制。方案：抽 utils/cloud-draft.js。
5. **页面三件套逐字复制**：errorText ×11、revoked ×11、alive ×10。方案：utils/api-error.js。
6. **SHA-256 三套**：utils/sha256-stream（单源）、design-migration/utils/sha256、api/finance 内部。改引单源。
7. **"今天"日期 4 套**：统一 finance-date.day。
8. **多视图容器 makeFormHandlers 仅 3 页接入**（自述 6 份逐字复制），按原计划继续接入。
9. **DESIGN_ROLES 双源**：workflow/index.js:6 与 platform-design.js:6。改 require。
10. **Tab 硬编码索引**：creation {{5}}、design {{6}} 与导航表顺序强耦合。改数据驱动。

## E. 问题清单（含 P1）

- **[P1] utils/business.js:11 未定义符号 D**（见 B-9）——崩溃级。
- **[P1] verify-home-owner-ledger.cjs / verify-full-flow-native.cjs**——链断裂与平台硬编码（见 C 表）。
- **[P2] api/wallet.js + verify-recharge-flow 双死代码**（B-1/B-17）。
- **[P2] ai-design 退役整页 1.8k 行在包**（B-4）。
- **[P2] 25 个 .scss 双份维护隐患**（B-5）。
- **[P2] 118 孤儿 + 65 链外失败**；check:verify-orphan 不在主链（B-10）。
- **[P2] verify-management-commission-page 契约漂移**（check:management:complete 长期无人跑）。
- **[P2] templates/sales-design.wxml 死模板**（B-6）。
- **[P2] build/payment-plan 金额双口径**（D-2）。
- **[P2] utils/performance-tasks.js 错位**（B-8）。
- **[P3] workflow/index.js:81 死数据键；:6 DESIGN_ROLES 双源**。
- **[P3] business/index.js:70 演示头像硬编码**（API 态数据诚实性）。
- **[P3] creation/design tab 索引硬编码**。
- **[P3] 嵌套 project.config.json 双源**；sitemap desc 过时。
- **[P3] api/franchise/design.js ruleInfo 死导出；wallet/packages 空方法无注释**。
- **[P3] 3 个单用途组件驻留全局**；docs 旧批次无索引；qa 证据不入库致 verify 新机必红。

## F. app.json 分包/注册 vs 磁盘差异

- **幽灵注册：0 个**（app.json 83 页全在盘）。磁盘 133 个 wxml 中 50 个未注册，逐一核验全部为合法部件（include/import 部件、页面级组件、纯 JS 模块）；唯一真废弃是 templates/sales-design.wxml。
- **components/ 16 个组件全部有引用**（无死组件）；custom-tab-bar 以 workspace-nav 组件名在 15+ 页复用。
- 动态路径可达性：wallet/{packages,recharge,records}、admin/{performance,profile}、design-migration budget/body-detail、exterior-detail 表面零字符串引用，实为退役深链或动态拼接，均可达。
- 分包：16 subPackages + 主包 6 页；design-migration 被主包 5 个方向引用（非死包），但内部含退役页。

---

**统计备注**：verify/check 失败数据为逐个实测（404 个，15s 超时）；真因代码契约漂移的 22 个，链外失败总数 65。
