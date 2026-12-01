-- D1 存量资金盘点（只读）：生产 A 库 zhongshu_design @ 2026-12-01
SET default_transaction_read_only = on;
\pset pager off
\pset null '∅'

\echo '=== D1-0 表行数概览 ==='
SELECT 'recharge_order' t, count(*) FROM recharge_order
UNION ALL SELECT 'payment_transaction', count(*) FROM payment_transaction
UNION ALL SELECT 'recharge_credit', count(*) FROM recharge_credit
UNION ALL SELECT 'refund_order', count(*) FROM refund_order
UNION ALL SELECT 'payment_notification_inbox', count(*) FROM payment_notification_inbox
UNION ALL SELECT 'payment_anomaly_audit', count(*) FROM payment_anomaly_audit
UNION ALL SELECT 'design_point_account', count(*) FROM design_point_account
UNION ALL SELECT 'design_point_ledger', count(*) FROM design_point_ledger
UNION ALL SELECT 'manual_point_adjustment', count(*) FROM manual_point_adjustment;

\echo '=== D1-1 充值单全景（全表） ==='
SELECT id, order_no, user_id, tenant_id,
       amount_cents/100.0 AS amount_yuan,
       base_points, bonus_points,
       payment_state, fulfillment_state,
       payment_channel, payment_merchant,
       channel_transaction_id,
       left(coalesce(payer_openid,''),6)||'***' AS payer_prefix,
       recovery_attempts,
       to_char(create_time,'MM-DD HH24:MI') AS created,
       to_char(prepay_expires_at,'MM-DD HH24:MI') AS prepay_exp,
       to_char(recovery_after,'MM-DD HH24:MI') AS recovery_after
FROM recharge_order WHERE deleted=false ORDER BY id;

\echo '=== D1-2 渠道交易流水（全表） ==='
SELECT id, channel, merchant_id, order_no, channel_transaction_id,
       amount_cents/100.0 AS amount_yuan,
       to_char(paid_at,'MM-DD HH24:MI:SS') AS paid_at,
       to_char(create_time,'MM-DD HH24:MI') AS recorded
FROM payment_transaction WHERE deleted=false ORDER BY id;

\echo '=== D1-3 入账记录（recharge_credit） ==='
SELECT c.id, c.order_id, o.order_no, o.user_id,
       c.base_points, c.bonus_points,
       c.ledger_base_id, c.ledger_bonus_id,
       to_char(c.credited_at,'MM-DD HH24:MI') AS credited_at
FROM recharge_credit c LEFT JOIN recharge_order o ON o.id=c.order_id
WHERE c.deleted=false ORDER BY c.id;

\echo '=== D1-4 退款单（全表） ==='
SELECT id, order_id, amount_cents/100.0 AS amount_yuan, channel_refund_id,
       channel_state, point_reversal_state, reserved_base, reserved_bonus,
       left(coalesce(reason,''),40) AS reason, reconcile_attempts,
       to_char(next_reconcile_at,'MM-DD HH24:MI') AS next_reconcile,
       to_char(create_time,'MM-DD HH24:MI') AS created
FROM refund_order WHERE deleted=false ORDER BY id;

\echo '=== D1-5 回调收件箱（全表） ==='
SELECT id, channel, event_id, verify_status, process_status, retry_count,
       left(coalesce(last_error,''),60) AS last_error,
       to_char(received_at,'MM-DD HH24:MI') AS received
FROM payment_notification_inbox WHERE deleted=false ORDER BY id;

\echo '=== D1-6 支付异常审计（全表） ==='
SELECT id, order_no, event_id, anomaly_type, severity,
       left(coalesce(detail,''),80) AS detail,
       to_char(create_time,'MM-DD HH24:MI') AS created
FROM payment_anomaly_audit WHERE deleted=false ORDER BY id;

\echo '=== D1-7 积分账户全景 ==='
SELECT id, user_id, available_points, reserved_points, version,
       to_char(update_time,'MM-DD HH24:MI') AS updated
FROM design_point_account WHERE deleted=false ORDER BY user_id;

\echo '=== D1-8 积分流水类型词表 ==='
SELECT type, biz_type, count(*) rows, min(delta) min_delta, max(delta) max_delta
FROM design_point_ledger WHERE deleted=false GROUP BY type, biz_type ORDER BY type, biz_type;

\echo '=== D1-9 积分流水快照对齐核对（末条 after ↔ 账户现值） ==='
SELECT a.user_id, a.available_points, a.reserved_points,
       l.available_after AS last_avail_after, l.reserved_after AS last_resv_after,
       l.id AS last_ledger_id,
       CASE WHEN l.id IS NULL THEN '无流水'
            WHEN l.available_after=a.available_points AND l.reserved_after=a.reserved_points THEN '对齐'
            ELSE '不对齐!' END AS verdict,
       count(l2.id) OVER () AS ledger_rows_this_user
FROM design_point_account a
LEFT JOIN LATERAL (
  SELECT * FROM design_point_ledger x WHERE x.user_id=a.user_id AND x.deleted=false
  ORDER BY x.id DESC LIMIT 1
) l ON true
WHERE a.deleted=false ORDER BY a.user_id;

\echo '=== D1-10a 充值单↔渠道交易交叉核对 ==='
SELECT o.id, o.order_no, o.payment_state, o.fulfillment_state,
       o.amount_cents AS order_cents, t.amount_cents AS txn_cents,
       o.channel_transaction_id AS order_chan_id, t.channel_transaction_id AS txn_chan_id,
       CASE WHEN t.id IS NULL THEN '缺渠道交易'
            WHEN o.amount_cents<>t.amount_cents THEN '金额不一致'
            WHEN o.channel_transaction_id IS DISTINCT FROM t.channel_transaction_id THEN '渠道单号不一致'
            ELSE 'OK' END AS verdict
FROM recharge_order o
LEFT JOIN payment_transaction t ON t.order_no=o.order_no AND t.deleted=false
WHERE o.deleted=false ORDER BY o.id;

\echo '=== D1-10b CREDITED 单必须有其入账 ==='
SELECT o.id, o.order_no, c.id AS credit_id, c.ledger_base_id, c.ledger_bonus_id,
       CASE WHEN c.id IS NULL THEN 'CREDITED但无入账!' ELSE 'OK' END AS verdict
FROM recharge_order o LEFT JOIN recharge_credit c ON c.order_id=o.id AND c.deleted=false
WHERE o.deleted=false AND o.fulfillment_state='CREDITED' ORDER BY o.id;

\echo '=== D1-10c 入账↔积分流水核对 ==='
SELECT c.id AS credit_id, c.order_id, c.base_points, c.bonus_points,
       lb.id AS base_ledger, lb.delta AS base_delta,
       lbo.id AS bonus_ledger, lbo.delta AS bonus_delta,
       CASE WHEN (c.base_points>0 AND lb.id IS NULL) OR (c.bonus_points>0 AND lbo.id IS NULL) THEN '流水缺失'
            WHEN lb.delta<>c.base_points OR lbo.delta<>c.bonus_points THEN '分值不一致'
            ELSE 'OK' END AS verdict
FROM recharge_credit c
LEFT JOIN design_point_ledger lb ON lb.id=c.ledger_base_id
LEFT JOIN design_point_ledger lbo ON lbo.id=c.ledger_bonus_id
WHERE c.deleted=false ORDER BY c.id;

\echo '=== D1-10d 手工调账（全表） ==='
SELECT id, user_id, delta, left(coalesce(reason,''),50) AS reason,
       to_char(create_time,'MM-DD HH24:MI') AS created
FROM manual_point_adjustment WHERE deleted=false ORDER BY id;
