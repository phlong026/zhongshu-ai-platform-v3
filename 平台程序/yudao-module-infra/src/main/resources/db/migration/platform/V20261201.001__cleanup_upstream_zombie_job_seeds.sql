-- [2026-12-01 审计整改 raw/04 C-15] 清理基线种子中的上游僵尸定时任务。
-- 这些 infra_job 行来自上游 ruoyi-vue-pro 基线 dump，handler 所属的 pay/mall/trade/brokerage/
-- iot/demo 模块已从本仓库移除，任务处理器不存在（status=2 暂停态、B 侧 quartz auto-startup=false，
-- 从未实际运行）。保留 id 25/26/27（accessLog/errorLog/jobLog 清理，handler 在 infra 模块内）。
-- 回滚：执行同目录 migration-undo/platform 的同名 undo 迁移可原样恢复全部 15 行。
DELETE FROM infra_job
WHERE handler_name IN (
    'payNotifyJob', 'payOrderSyncJob', 'payOrderExpireJob', 'payRefundSyncJob', 'payTransferSyncJob',
    'tradeOrderAutoCancelJob', 'tradeOrderAutoReceiveJob', 'tradeOrderAutoCommentJob',
    'brokerageRecordUnfreezeJob', 'combinationRecordExpireJob', 'couponExpireJob', 'productStatisticsJob',
    'demoJob', 'iotDeviceOfflineCheckJob', 'iotOtaUpgradeJob'
)
AND id IN (5, 17, 18, 19, 21, 22, 23, 24, 33, 35, 36, 37, 38, 39, 40)
AND status = 2; -- 仅清理从未启用的种子行；如运营手工新建过同名任务（status<>2）不受影响
