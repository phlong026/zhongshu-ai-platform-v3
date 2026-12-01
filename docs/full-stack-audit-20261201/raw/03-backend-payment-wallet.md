# 03 · 后端支付/钱包/财务域逐函数级审查（原始报告）

> 分析基线：backend-main 分支（0262382f），只读分析。路径相对 `平台程序/`。
> 覆盖：`yudao-module-commerce`（C端设计点，冻结维护）、`platform/platform-wallet`（B端活跃）、`domains/franchise/franchise-finance`（线下登记制）、HEAD 工作树 `server/wallet/`。

---

## A. 模块与表结构清单

### A1. 模块格局（结论：两套钱包并存，一套活跃一套冻结）

| 模块 | 定位 | 状态 |
|---|---|---|
| `yudao-module-commerce` | C端设计点：充值计划/订单/微信支付(v3 JSAPI)+虚拟支付(xpay)/整单退款/积分账本/AI用量计价 | **冻结**：`zhongshu.commerce.recharge.enabled=false`、`provider=stub`+`stub-auto-settle=false`（script/platform-integration/prepare.py:200-202）；小程序钱包页已退役为公司积分池入口（scripts/verify-live-wallet-retirement.cjs 强制断言） |
| `platform/platform-wallet` | B端企业钱包 pf_wallet + 公司积分池 org_point_account，xpay 虚拟支付，EXTERNAL 退款与欠点冻结 | **活跃**：迁移至 V20261125.1100；由 `platform.legacy-design-bridge.enabled=false` 装配（application.properties:80） |
| `domains/franchise/franchise-finance` | 加盟商线下收/付款/退款登记制财务（fr_fin_receipt/payment/refund，Long 分） | 活跃，与钱包解耦 |
| `domains/franchise/franchise-org/wallet` | 钱包会话桥接（旧桥） | **禁用**：`@ConditionalOnProperty(legacy-design-bridge.enabled, havingValue="true", matchIfMissing=true)`，B 环境不装配 |

### A2. commerce 资金表（要点）
- `design_point_account`：UK(user_id)、CHECK 两列>=0、**无 bigint 溢出 CHECK**
- `design_point_ledger`：UK(idempotency_key)、CHECK delta<>0/快照>=0；**声明不可变但无 DB trigger 强制**（platform 有 append-only trigger）
- `recharge_order`：plan_snapshot JSONB/双状态/幂等键/prepay_lease_token+until/恢复队列；UK(order_no)
- `payment_notification_inbox`：UK(channel,event_id)；三态 CHECK
- `payment_transaction`：UK(channel,merchant,txid)；**无 order_no 索引**
- `refund_order`：UK(request_key)、UK(channel_refund_id)；**无 order_id 索引、无 FK**
- `payment_anomaly_audit` / `manual_point_adjustment` / `generation_price_rule` / `service_usage_charge`（待扣快照+reservation_token）

### A3. platform-wallet 资金表（对比 commerce 更严）
- `pf_wallet`：UK(org_id)、spending_frozen 冻结开关
- `pf_point_account`：**CHECK(available+reserved<=Long.MAX) 溢出守卫**；FK→pf_wallet
- `pf_point_ledger`：UK(tenant,idempotency_key)；**append-only trigger（DB 级禁 UPDATE/DELETE）**；request_hash CHAR(64) 防同键异参；全套 FK
- `pf_wallet_charge`：预留/消费/释放单，四组状态一致性 CHECK
- `pf_recharge_order`：固定付款身份六项全列固化+复验；credit_target WALLET/COMPANY 分流
- `pf_payment_attempt`：一次性 attempt_key + 60s 租约
- `pf_payment_notification_inbox`：UK(channel,appid,offer,env,body_hash)；payload BYTEA 全文留痕
- `org_point_account/ledger`：公司积分池三态账本；**部分唯一索引终态互斥**；append-only trigger
- `org_point_hq_adjustment`/`org_point_pool_backfill`：总部直加/建池幂等回执（pg_advisory_xact_lock + request_hash）

---

## B. 支付/退款/充值全流程时序

### B1. C端充值（commerce，当前关闭）
```
POST /design/v1/recharge-orders → AppRechargeOrderController#createOrder [校验 enabled → 会话]
 → RechargePaymentService#createOrder [幂等预查 → 事务: 快照方案 INSERT ON CONFLICT]
 → ensurePrepay [事务: FOR UPDATE 锁单→一致性→60s lease_token]
 →   PaymentPort#createPrepay [事务外]
 →   事务: fenced UPDATE payment_state=PENDING (WHERE lease_token=?)
回调 POST /design/v1/payments/wechat/notify → WechatPayNotifyController [64KB 预检+二次校验 → 4 签名头 → 1000/s/IP 限流]
 → Phase1 事务: INSERT inbox UK 幂等 → DUPLICATE 直接成功应答
 → PaymentFactValidator#validateAndAudit [txid/金额不符 REJECT；缺金额 AUDIT 回退；独立 auto-commit 审计]
 → processPaymentFact [事务: FOR UPDATE → 金额比对 → CAS SUCCEEDED → INSERT payment_transaction UK 幂等]
 → fulfillOrder [独立事务: FOR UPDATE → credit 幂等流水 → INSERT recharge_credit UK → CAS CREDITED → Outbox]
兜底: recoverHangingOrders [SKIP LOCKED 公平租约→reconcile→查单]; recoverPendingInbox [FAILED 重投, retry_count<10]
```

### B2. 整单退款（commerce）
```
POST /design/v1/recharge-orders/{id}/refund-requests (requestKey 固定 "admin-refund-{orderId}")
 → requestRefund: 受理事务 [重放→FOR UPDATE→SUCCEEDED+CREDITED 校验→已扣减即拒→可用点>=全额→reserve→INSERT refund_order RESERVED]
 → 事务外渠道调用 → UNKNOWN → persistPendingRefund → reconcile
 → confirmReversal [CAS RESERVED→REVERSED → 两类冲正流水 → 订单 CLOSED → Outbox]
```

### B3. B端充值（platform-wallet，活跃）
```
POST /platform/wallet/recharge-orders → WalletScope#require [岗位 FOR SHARE 复验 → pf_wallet FOR UPDATE → 权限 FOR SHARE]
 → createOrder [request_hash=SHA256(身份+方案+payer) 重放比对; COMPANY 单: 套餐版本复验→closeUnquotedOrders→在途互斥]
payParams: claimPrepay [六项全等复验 → attempt_key 一次性 → 过期租约回收 → 60s lease] → port.createPrepay[事务外] → completePrepay [fenced]
回调 POST /app-api/platform/wallet/payments/xpay/push → acceptNotification [验签→body_hash UK inbox 独立事务,无资金动作]
 → WalletRecoveryJob#runOnce [claim → 渠道查单 → processPaymentFact(validate 12 项全等)/fulfillOrder(公司池 CompanyRechargeLedger/个人 points.credit)]
退款: RefundPaymentService [占位+预留原子提交 → 事务外渠道 → acknowledgement 只补渠道号不回退终态]
 → EXTERNAL(App Store): 必须查单证实 SUCCEEDED 才建单; 积分不足→DEBT+spending_frozen 冻结+审计
```

---

## C. 问题清单

### （一）回调/通知
- **C-01 [P1] commerce 无「渠道侧发起退款」（EXTERNAL）处理路径** `RechargePaymentService.java:679-691`：用户经微信客服/商户平台直接退款后，通知指向的退款单不存在→REJECT；渠道重试耗尽后放弃，**钱已退、点数永不清减**，无欠点冻结。platform-wallet 已解决（EXTERNAL 查单证实→不足转 DEBT+冻结）。修复：移植 EXTERNAL 路径或关停通道。
- **C-02 [P2] recoverPendingInbox 重投不重验支付事实**（:743-764）：金额不符 REJECT 情形被静默 markInbox PROCESSED 收口。修复：重投重放完整链。
- **C-03 [P2] 未知订单号通知被标 PROCESSED**（:611-616），事件不可重放。
- **C-04 [P2] xpay 验签无时间戳新鲜度**：SHA1(token,timestamp,nonce) 三元组可永久重放（body 不参与签名）。两处实现同。修复：5 分钟窗口校验。
- **C-05 [P2] xpay parseNotification 实付金额兜底取自未签名推送体**（ActualPrice），违反自定红线。
- **C-06 [P3] commerce inbox 不留原始请求头**（只存头数量）。
- **C-07 [P3] markInbox 成功也累加 retry_count**，重试配额口径失真。

### （二）资金安全
- **C-08 [P2] stub 通道自动结算默认开启**（`stub-auto-settle:true` 默认反了）：provider=stub 且漏配的 env，@PermitAll notify 收约定 JSON 即验签直通到账。现被三层缓解，但默认值应改 false。
- **C-09 [P2] VO 层 long→int 强转**（AppPointController/PointAdminController），积分超 21 亿显示为负。修复：VO 改 long/String。
- **C-10 [P3] commerce credit 无 bigint 溢出守卫**（platform 有）。
- **C-11 [P2] commerce 资金表缺关键索引**：payment_transaction 无 order_no 索引、refund_order 无 order_id 索引（全表扫）。
- **C-12 [P3] commerce 资金表无 FK、流水表无 DB 级 append-only**（platform 有 trigger）。
- **C-13 [正面确认]** 金额全程 long 分、无 double/float；余额变更全部条件 UPDATE+RETURNING+CHECK>=0 原子操作。

### （三）退款
- **C-14 [P1] commerce 渠道退款失败后永久无法重试**：requestKey 固定 `admin-refund-{orderId}`，FAILED 后重放分支直接返回旧单，退款受理入口焊死，只能改库。修复：key 加随机成分+终态 FAILED 允许新 key 重开。
- **C-15 [P2] 微信 queryRefund NOT_FOUND 判定依赖错误文案正则**（"退款.*不存在"），文案变更→退款单停留 UNKNOWN。
- **C-16 [P2] 退款收口 Job 默认关闭**（`refund-recovery-enabled:false`），漏配则 UNKNOWN 退款静默悬挂。建议启动时 provider=real 且开关关闭即告警。
- **C-17 [P2] 退款成功改写支付事实 SUCCEEDED→CLOSED**，payment_state 失去不可变事实语义，对账漏已退款订单。platform 版不动 payment_state。
- **C-18 [P3] 退款受理与并发扣点竞态窗口**（count(*) 无锁检查），有守卫不至资损。

### （四）积分
- **C-19 [P2] commerce 人工调点单人直接生效**（maker=checker 运营决策），platform 版强制双人 SoD——同仓两种标准。建议大额分级双人或复用 platform 流程。
- **C-20 [P3] 状态机枚举类全部死代码**（enums/ 包外零引用），状态真源为字符串+DB CHECK 双源漂移无防护。
- **C-21 [P3] org_point_ledger 终态月份快照仅靠代码约定**，建议 DB 约束兜底。
- **C-22 [正面确认] platform 积分域设计为全仓最佳**：WalletScope 三重复验、request_hash、溢出守卫、advisory lock、Math.addExact，未发现透支/重放/溢出路径。
- **C-23 [P3] 模拟充值残留**（purchaseSimulated 403 停用但迁移与 inventory.sql 仍在，易误启用）。

### （五）事务与并发
- **C-24 [P3] processPaymentFact CAS UPDATE 返回值未检查**（现依赖 FOR UPDATE 隐含前提，防御缺失）。
- **C-25 [P3] WalletSessionService 事务内微信外呼**（当前禁用不可达，重启桥接前需先修）。
- **C-26 [正面确认] 外呼一律在事务外**（三段式+attempt_key 一次性）。
- **C-27 [正面确认] 分布式锁为 DB 锁+advisory lock，无锁泄漏风险**。

### （六）代码质量
- **C-28 [P3] 流水接口 SQL 字符串拼接**（有正则护栏，应参数化）。
- **C-29 [P3] 时区不一致：流水 UTC、订单 Asia/Shanghai**，小程序点数流水展示差 8 小时。
- **C-30 [P3] 参数解析无守卫**：Long.parseLong 裸抛→500（platform 版有 parseId/requirePositive 全覆盖）。
- **C-31 [P3] abnormalOnly 两个定义不一致**，服务方法成为无调用死代码。
- **C-32 [P3] Controller 结构噪音**：类中部声明字段、每请求 new JdbcTemplate、Controller 拼 SQL。
- **C-33 [P3] UsagePointPriceService 超压缩单行风格**。

### （七）冗余/死代码
- **C-34 [P2] commerce 支付链路整体「冻结维持」**：回调端点（@PermitAll）、RefundRecoveryJob、admin-ui recharge 页面仍随进程装配。建议标记 RETIRED 或 notify 挂显式开关。
- **C-35 [P3] commerce 人工调点双轨 API 并存**（submit+review 四眼 vs submitAndExecute 单人，后者无生产入口却保留）。
- **C-36 [P3] PriceRuleService 重载双轨**（4K 过渡期产物）。
- **C-37 [P3] 同名异义类跨包重复**：PaymentFactValidator/PointAccountService/RechargePaymentService/ManualPointAdjustmentService 两包同名（迁移刻意），grep/排障易混淆。建议 platform 版更名或 commerce 版 @Deprecated。
- **C-38 [P3] 旧桥 WalletSessionService 代码保留但 matchIfMissing=true**——配置漂移即复活旧接口。

---

## D. server/wallet（HEAD 工作树）定性

**定性：本地开发/联动测试替身（mock server），非生产代码。** 证据：server.cjs 自述「开发/联动测试用」；仅 scripts/verify-recharge-flow.cjs require；qa 文档明确「保留测试服务」；已知风险（P0 硬编码 token `wallet-demo-session-1`、固定 USER_ID=8601）已被内部评审记录为「严禁部署生产」的已知接受测试债。它镜像的 commerce /design/v1/* 契约本身也已退役。处置：维持现状；若删 verify-recharge-flow.cjs 应连同删除本目录。

---

## E. 未完工功能与开发方案

1. **C端充值通道（commerce）待裁决**：全链路已实现但双开关封死、小程序入口已撤。方案 (a) 正式退役——移除 notify/退款 Job 装配+admin-ui 页面下线；(b) 复活——先修 C-01/C-08/C-14 再开开关。
2. **部分退款未实现**：REFUND_POLICY_NOT_ENABLED 已定义、注释「P0 仅整单全额退款」。方案：refund_order 金额拆分+ledger 按比例冲正。
3. **管理端对账动作不完整**：reconciliationAction 仅 QUERY_CHANNEL，P8C 未排期。方案：补偿到账复用 recoverPendingInbox 重放链；死信处置需扩 inbox CHECK 增 DEAD 状态。
4. **xpay 商户侧退款提交被禁用**（VirtualPaymentAdapter#refundSubmissionUnavailable），当前仅 EXTERNAL。方案：微信侧元数据验证后按 pf_refund_order origin=MERCHANT 放开（代码已就绪）。
5. **company-points 历史分支未合并**（origin/codex/company-points-no-recharge）：能力已被 platform-wallet 覆盖。方案：确认 superseded 后删分支。
6. **sale-stage-refund 公司隔离修复已在主线**（FinRefundService#register 的 receipt.companyId 守卫），无遗留动作。
7. **4K 计价未启用**：resolution 列已建无规则数据，等运营配置。
8. **状态枚举与字符串双轨**（C-20）：统一收敛或删除死枚举。

---

**统计**：P1×2（C-01 外部退款无冲正、C-14 退款失败永久锁死）、P2×14、P3×22、正面确认×6，合计 44 条。

**整体评价**：支付域工程纪律显著高于平均——两阶段 inbox、租约围栏、条件 UPDATE+RETURNING、audit 不落库即拒绝被系统性执行且配有合同测试。风险集中在 commerce（C端）冻结链路的两个 P1 与 platform-wallet 活跃链路的个别校验口径（推送体金额兜底、验签无时间窗）。
