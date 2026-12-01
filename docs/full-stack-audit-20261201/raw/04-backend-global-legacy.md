# 04 · 后端全局架构与遗留代码审查（原始报告）

> 分析基线：backend-main 分支（0262382f），只读。路径指 backend-main 分支 `平台程序/`。
> 补充核实（本仓库复核）：`deploy_pair.py` 不在仓库中——它是每轮发布时定制编写、随 release 目录落盘到服务器 `/mnt/datadisk0/zhongshu-platform-b-releases/<release>/deploy_pair.py` 的脚本（validate/preflight/deploy/rollback 四动作，deployment.json 回执，rollback 读回执回退）。CI 侧为 `paired-release.yml` + `script/release-rehearsal/run.py`。当前线上 release：`20261201-boss-name-login-d99127bf-Or7IwwoU`。

---

## A. 全景架构图（文字版）

```
仓库根（backend-main）
├── .github/workflows/  backend-ci.yml（财务/内容全套 + 发布回归 + 迁移清单门禁）
│                       paired-release.yml（前后端配对演练：冻结SHA→不可变包→回滚演练）
├── docs/、项目文档/、README.md（现行）/ README.history.md（2026-11-22 前存档）
└── 平台程序/
    ├── yudao-dependencies（BOM）──┐
    ├── yudao-framework（16 个 starter）──┴──> 被 system/infra/全部业务模块依赖
    ├── yudao-module-system、yudao-module-infra（底座）
    ├── 【活入口 B】yudao-platform-server（赋能平台 API）
    │     依赖 = system + infra + platform/*(command/org/workflow/authz/identity/wallet)
    │            + operations + domains/franchise/*(10 域)；不含 identity/design/commerce/ai-orch
    │     server.port=${PF_SERVER_PORT:48080}；仓内 Compose 映射宿主 48081；库 zhongshu_platform_b
    ├── 【活入口 A】yudao-server（设计小程序融合基线）
    │     依赖 = B 的全部模块 + yudao-module-identity/design/commerce/ai-orchestration
    │     （A 同时装配 platform/* 与 franchise/*，"A 融合兼容基线"，根 pom.xml:15）
    │     端口 48080（本地/生产），生产 systemd zhongshu.service，库 zhongshu_design
    ├── 【能力侧】yudao-design-provider（B 独立设计能力 Provider，48443/mTLS）
    │     + design-capability-api（纯协议+签名）+ ai-runtime-b（Node 24 出图引擎）
    │     B → A 设计能力走 zhongshu.design.remote.*（CapabilitySignature HMAC，密钥仅外部注入）
    ├── platform/（平台能力层 7 子模块）──> domains/franchise/（加盟域 11 子模块）
    │     ⚠ 例外：platform-wallet → franchise-api（层级反向依赖，见 C-20）
    ├── admin-ui/（Vue3 管理台，views/platform=B、views/fr=员工门户、views/zs=A 历史残留）
    └── sql/ script/ deploy/platform/ docs/
```

**结论：活入口两个**——B=`yudao-platform-server`（48080，宿主映射 48081），A=`yudao-server`（48080，融合包）。依赖方向总体 framework→module→platform→domains→server，**Maven 无环**；唯一倒置是 platform-wallet→franchise-api（C-20）。

---

## B. 各模块代码规模

| 模块 | 文件数 | 代码行数 | 一句话职责 |
|---|---|---|---|
| domains（franchise 11+api+test-support） | 841 | 85,222 | 加盟协同 10 域：org/crm/sales/commission/engineering/finance/performance/content/asset/design + Port 契约层 |
| platform（7 子模块） | 357 | 37,398 | 租户/组织/岗位、登录授权、幂等命令、审批工作流、组织点数钱包 |
| admin-ui | 715 | 106,816 | Vue3 管理台（B 工作台 + 员工门户 + A 历史视图 zs/） |
| yudao-module-infra | 1,238 | 20,000 | codegen/config/db/file/job/logger/redis + zhongshu Outbox/审计/一次性票据/异步导出 |
| yudao-server（A） | 110 | 26,019 | A 融合启动包 + wiring 守卫 + A/B 停写门（split/）+ dev 控制器 |
| yudao-framework | 439 | 28,741 | 16 个 starter |
| yudao-module-design | 240 | 35,208 | A 设计域 + capability 适配 |
| yudao-module-system | 521 | 40,162 | yudao 底座 |
| docs | 230 | 31,908 | 按日期文件夹版本化的审查/部署/合同文档 |
| sql | 29 | 62,222 | 9 方言 dump + convertor（仅 postgresql 在用） |
| script | 64 | 6,252 | e2e 脚本 + platform 构建/迁移/演练门禁 |
| yudao-platform-operations | 58 | 6,156 | 总部运营/公告/培训（S3 专用桶） |
| yudao-platform-server（B） | 27 | 10,065 | B 启动装配 + 环境守卫 + migrate 子命令 |
| yudao-module-ai-orchestration | 47 | 5,521 | AI 任务编排/租约/结算/取消 + internal HMAC |
| yudao-module-identity/commerce | 146 | 17,983 | （另案审查） |
| yudao-design-provider | 41 | 3,782 | B 设计能力独立进程 |
| ai-runtime-b | 29 | 864 | Node 24 出图引擎（零 npm 依赖、HMAC、租约、Journal） |
| design-capability-api | 13 | 1,068 | 设计能力纯协议 + 签名/防重放 |

---

## C. 问题清单（45 条）

### 【配置】
- **C-1 [P2] yudao-server 基座携带整段上游 AI 死配置**（application.yaml:150-276）：spring.ai azure/midjourney 等 127 行，全仓 spring-ai 依赖引用为 0；`nat300.top`/`holdai.top` 上游演示域名。真实 AI 面已由 zhongshu.ai.provider.* 与 ai-runtime-b 承担。修复：整段删除。
- **C-2 [P2] 基座残留已删模块配置段**：:59-68 flowable、:124-148 kafka/rocketmq、:295-296 permit-all `/admin-api/mp/open/**`、:335-336 jmreport ignore、:361-378 trade/iot。随 C-1 一并清除。
- **C-3 [P3] 短信验证码基座默认 9999**（application.yaml:358-360）；prod 已覆盖随机，local/pg 运行即固定码。修复：随机区间默认上移到 pg 基线。
- **C-4 [P3] XSS 排除列表引用未定义占位符**（:292 `${spring.boot.admin.context-path}/**` 仅 local/dev 定义）。
- **C-5 [P3] Spring Boot Admin / SkyWalking 观测栈为死配置面**：optional 依赖不传递，AdminServerConfiguration 永不装配；admin-ui 的 skywalking/druid/server 页面悬空。删除或独立部署。
- **C-6 [P1] B 端口口径三处矛盾**：代码 48080（application.properties:24）vs README.legacy.md:7「默认端口48081」vs admin-ui/README.md:10。根 README 是对的。修复：统一改两处文档。
- **C-7 [P3] compose.dev.yml 是 A 的本地编排**，文件头无注释指向 B 编排入口（deploy/platform/compose.yaml）。

### 【密钥】
- **C-8 [结论·正面] 未发现任何已提交的真实密钥**：.env.example 全占位；高熵扫描仅命中测试 canary；真实机密一律 /run/secrets、configtree、*_PASSWORD_FILE 带外注入；有 api-key-audit.json（2026-11-15）运行时密钥面审计。
- **C-9 [P3] 上游弱口令样本**（script/docker/docker.env MYSQL_ROOT_PASSWORD=123456，非生产路径），随 C-12 删除。
- **C-10 [P3] zsdev 内部签名占位密钥入库**（application-zsdev.yaml:22，有意设计可保留，建议注释「占位值泄露无影响」）。
- **C-11 [正面确认] 内部通道密钥治理成熟**：InternalSignatureVerifier HMAC+±300s 重放窗+常量时间比较；CapabilityKeyring/ReplayWindow；SensitiveLogRedactor 342 行专用 JSON 解析遮蔽。

### 【遗留】
- **C-12 [P2] sql/ 八个非 PG 方言为纯死资产**（db2/dm/highgo/kingbase/mysql/opengauss/oracle/sqlserver + dm/flowable-patch + tools/convertor.py），约 6 万行。唯一方言是 PostgreSQL。处置：全部删除，保留 sql/postgresql（manifest 已绑 SHA）。
- **C-13 [P2] 上游脚本遗留**：script/jenkins（demo 凭据）、script/docker、script/idea、script/livekit-poc（IM 已删）、script/shell/deploy.sh（A 旧部署路径与 deploy/platform 双轨）。处置：删四个，deploy.sh 归档或头部声明。
- **C-14 [P2] 上游 Demo WebSocket 监听器在产线路径上**（DemoWebSocketMessageListener @Component，已登录 admin 可向**全员**广播任意文本）。删除或 @Profile("zsdev")。
- **C-15 [P3] 基线种子含 18 条僵尸 Job**（ruoyi-vue-pro.sql:563-580 payNotifyJob/demoJob 等，处理器属已删模块；B 侧 quartz auto-startup=false 永不运行但管理台 Job 页展示）。新迁移清理 + B 隐藏 Job 页。
- **C-16 [P3] start-local-dev.sh 自称不入仓库却已入库**（硬编码 macOS 路径）。删除。
- **C-17 [P3] member 适配 shim 孤儿**（MemberService(Impl)，member 模块已删无消费方）。确认零调用后删除。
- **C-18 [P3] infra 文件子系统双轨**（上游五 FileClient+FileConfig 页 vs 业务真实走 franchise-asset 与 TrainingCloudStorage）。冻结，中期收编。
- **C-19 [P3] admin-ui 残留 A 视图**（views/zs/）——README 已声明复用边界+测试约束，保留但加构建期断言注释。

### 【质量】
- **C-20 [P2] platform→domains 层级反向依赖**：platform-wallet→franchise-api，同时 franchise-org→platform-wallet。Maven 无环但分层语义倒置。修复：契约下沉 platform-api 或 wallet 归入 domains；短期父 pom 注释登记例外。
- **C-21 [P2] franchise-asset 成为"胶水域"**（依赖 7 个兄弟域+platform-authz）。建议显式 read-model 包并记录依赖理由。
- **C-22 [P3] infra_api_access_log 单索引**（仅 PK+create_time），在途分支已计划补；建议同一迁移补 (user_id,create_time) 与 request_url 前缀索引。
- **C-23 [P3] @ApiAccessLog 语义确认**：请求体默认全量记录、响应体默认不记录；凭据/PII 键一律 ***；ai-jobs call-traces 整体省略（有意设计）。在途分支把响应默认改为记录，合并时需重评响应侧 PII。
- **C-24 [P3] 访问日志清理参数偏保守**（14 天、单批 100 行），建议批量提到 1000+ 并观察死元组。
- **C-25 [P3] B 的 Job 管理是"幻觉面"**（quartz 不启动但 JobController/页面可用+18 条种子导入）。
- **C-26 [P2] ai-orchestration 的 Provider 配置面无消费者**（AiProviderConfiguration javadoc 自认）。标 @Deprecated 或移出 .env.example。
- **C-27 [正面确认] AI 运行时工程化程度高**（零依赖、HMAC 领任务、租约、付费 UNKNOWN 防重、Journal fsync fail-closed）；建议补供应商账单↔receipt 对账任务。
- **C-28 [正面确认] franchise-content 外呼治理到位**（每 provider 独立 timeout/quota/审计，供应商与计费事实不可变）。
- **C-29 [P2] A 融合包装载 B 全部业务**（yudao-server pom 含 platform/*(6)+franchise/*(10)，A 生产实例同时暴露 B Controller，安全边界=双份）。有记录的过渡态；修复方向：A 收缩为 identity/design/commerce/ai-orch，franchise 走 B/provider 桥（legacy-design-bridge 机制已备）。
- **C-30 [P3] deploy 仓库文件与生产挂载同名易混淆**（runtime.properties）。建议改 runtime.defaults.properties。
- **C-31 [正面确认] dev 后门全部收口**（@Profile("local")；B 无 dev 包；生产拒 stub 缺密钥快速失败）。

### 【文档漂移】
- **C-32 [P1] 架构分析.md 描述的是上游而非本仓库**（全文讲 ruoyi-vue-pro 上游 JDK8/MySQL/19 模块/48080 单体，与本仓库 JDK17/PG/双 server 现实完全脱节，放在仓库根部对新人直接误导）。处置：归档 docs/history 或重写。
- **C-33 [P2] README.legacy.md 两处结论级陈述已过时**（:7 端口 48081；:9「当前暂不部署」但 deployment-receipts.json 记录 11-16 已部署）。补勘误注。
- **C-34 [P3] admin-ui/README.md:10 端口漂移**（同 C-6）。
- **C-35 [P3] docs 三处关系缺现行索引**：无任何一处回答"哪些文件夹是现行合同、哪些是历史快照"。建 `平台程序/docs/INDEX.md` 两列标注。
- **C-36 [P3] README.history.md 内部旧陈述**，建议 history 头部补免责句。

### 【CI/发布】
- **C-37 [正面确认] CI 门禁体系完整且防御性强**：backend-ci 全套集成测试+release-regression（ownership.py 迁移清单核对等 90 个指定测试类）；paired-release 可复用工作流（executor SHA 校验→冻结 SHA→构建→真实握手→**不可变包+失败迁移恢复+健康回滚**→SHA256SUMS+acceptance.json）。全步骤只读权限。
- **C-38 [P2] "deploy_pair.py" 在仓库中不存在**：实际链路 paired-release.yml → script/release-rehearsal/run.py。演练产物→生产部署最后一公里无仓库内自动化脚本（部署回执靠人工 JSON 登记）。[复核] deploy_pair.py 为每轮发布定制编写、随 release 目录落盘服务器的脚本——仓库中无模板目录，建议入库一份模板。
- **C-39 [P2] 迁移清单门禁是"静态级"，应用证据未闭环**：manifest.json 覆盖 B 范围 167/167 SQL（0 遗漏，逐一 diff 验证）但全部 flyway_checksum:null、applied_in_source:NOT_VERIFIED、production_verified:false；writer-coverage.json freeze_ready:false 与 note 文本"FROZEN 可签"不一致。修复：migrate 执行后导出 flyway_schema_history 回写清单（半自动）。
- **C-40 [P3] CI 测试白名单是人工清单**（90 个类无自动同步）。建议按命名扫描或漂移检查。
- **C-41 [P3] paired-release 固定旧版样本**（PREVIOUS_REV 长期不滚动），建议加陈旧告警。
- **C-42 [正面确认] A 侧上线加固有据可查**（prod 全环境变量无默认密钥、swagger 关闭、CORS 空、stub-auto-settle=false、recharge false）。
- **C-43 [正面确认] B 引导治理超常规**（bootstrap manifest sha256+行数双绑定；flyway 运行/迁移分离；owner/app 账号分离；fail-on-missing-locations）。
- **C-44 [正面确认] 迁移目录分段制清晰**（0xx/1xx/2xx/3xx/4xx/7xx/8xx-9xx；B 8 个 location 与 manifest 完全一致）。
- **C-45 [P3] A 侧迁移不在清单门禁范围**（A 库 24 个 SQL 无同等级清单）。短期可接受，中期出只读清单或声明 A 冻结。

---

## D. 遗留/废弃模块清单与处置建议

| # | 对象 | 处置建议 |
|---|---|---|
| 1 | sql/ 非 pg 八方言 + dm/flowable-patch + tools（约 6 万行） | **删除**（保留 sql/postgresql） |
| 2 | script/jenkins、docker、idea、livekit-poc | **删除** |
| 3 | script/shell/deploy.sh | **归档**（头部声明正式入口 deploy/platform） |
| 4 | application.yaml 的 spring.ai/flowable/kafka/mp/jmreport/iot/trade 段 | **删除**（一次性清理+启动回归） |
| 5 | DemoWebSocketMessageListener + Demo 消息 VO | **删除**或 @Profile("zsdev") |
| 6 | infra_job 18 条上游种子 | **新迁移清理** + B 隐藏 Job 页 |
| 7 | start-local-dev.sh | **删除入库副本** |
| 8 | system/service/member MemberService shim | 确认零调用后**删除** |
| 9 | Spring Boot Admin / SkyWalking 配置面与 admin-ui 死页面 | **删除**（观测需求出现时独立部署） |
| 10 | admin-ui views/zs/ A 历史视图 | **保留**（README 声明+测试约束） |
| 11 | yudao-module-identity/design/commerce/ai-orchestration | **保留**（A 生产在用+能力侧依赖） |
| 12 | yudao-server A 融合包（装载 B 全模块） | **保留但制定收缩计划** |
| 13 | 架构分析.md | **归档 docs/history 或重写** |
| 14 | README.legacy.md | **保留**（有意冻结），补两条勘误注 |
| 15 | LegacyAssetAccessAdapter 等 legacy 命名代码 | **保留**——是 A/B 拆分词汇，非死代码 |

---

## E. 未完工功能与开发方案

1. **A 充值/真实支付通道收口**：ZS_RECHARGE_ENABLED 默认 false，xpay 配置骨架已齐（:66-83 五键）。按 T-XPAY 流程完成道具配置→真实验签→灰度打开；补对账 job。
2. **AI 出图真实链路验收（ai-runtime-b）**：README 自述「真实调用尚未验收」。按前置清单走 2K/4K+note-polish 真实链路，落地供应商账单↔receipt 对账任务。
3. **API 日志列扩展+响应记录+请求编号贯通（三分支在途）**：feat/api-log-columns-migration-20261201 + feat/server-log-response-trace-20261201 + feat/miniapp-request-id-20261201。按配对流程联动合入；重点复核响应体默认记录的 PII 面。
4. **小程序组织分组/门店地图/绩效派发**：后端端点已存在、前端在途，直接接线。
5. **观测栈**：SBA/SkyWalking 空架子（C-5），独立部署或删除。
6. **内容五 provider 部分开通态显性化**：总部运营台加"各 provider 配置状态"只读卡片。

---

## F. 数据库迁移与发布门禁现状评估

- **组织方式：优**。迁移随模块自带+Flyway location 注册+fail-on-missing-locations；段位命名防冲突；独立 bootstrap（manifest 绑定 dump SHA）；「运行 API 永不改 schema」落地为 migrate 独立子命令；已发布迁移不改内容原则自洽。
- **清单门禁：静态级**（C-39）。167/167 覆盖完整，CI 强制；缺口是应用证据全 NOT_VERIFIED，A 侧不在清单（C-45）。
- **发布门禁：强**（C-37/C-38）。配对演练产物不可变含验收 JSON；最后一公里（演练→生产）靠每轮定制 deploy_pair.py + 人工执行 ops.py；部署回执人工 JSON 登记。缺的是把第三步工具化/模板化。
- **总体评级**：门禁骨架同类项目少见的严谨。改进三处：清单应用证据闭环（F1）、演练→部署工具模板化（F2）、A 侧清单覆盖或冻结声明（F3）。

---

## 要点回顾（决策层）

无 P0 密钥泄露。最需行动的 P1/P2：C-6 端口口径统一、C-32 架构分析.md 归档（P1 文档项）、C-20 分层倒置治理计划、C-29 A 融合包收缩计划、C-12 遗留清理（一次提交可减约 6.5 万行死资产：sql 方言+上游脚本+死配置段）。
