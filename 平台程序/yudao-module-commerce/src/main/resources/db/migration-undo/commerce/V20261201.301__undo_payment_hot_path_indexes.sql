-- 回滚 V20261201.301：删除资金表热点查询索引（索引重建成本可接受，无数据变更）。
DROP INDEX IF EXISTS idx_refund_order_order;
DROP INDEX IF EXISTS idx_payment_transaction_order;
