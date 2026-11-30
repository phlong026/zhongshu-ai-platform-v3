-- [审计 raw/03 C-11 整改] 资金表热点查询索引。
-- payment_transaction 无 order_no 索引：订单详情每次 LEFT JOIN、requirePayerOpenid/
-- declaredAmount 均按 order_no 查（顺序扫描）；refund_order 无 order_id 索引：
-- requestRefund 的 priorRefunds count、订单详情 LATERAL、管理端关联查询全表扫。
-- 平台钱包（platform-wallet）同层表均有页面级索引，此处补齐 commerce 冻结链路的同等级别。
CREATE INDEX IF NOT EXISTS idx_payment_transaction_order ON payment_transaction (order_no);
CREATE INDEX IF NOT EXISTS idx_refund_order_order ON refund_order (order_id);
