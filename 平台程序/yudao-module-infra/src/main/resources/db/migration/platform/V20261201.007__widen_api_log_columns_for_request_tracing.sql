-- V20261201.007：API 访问日志 / 异常日志表字段放宽为 TEXT，并为请求编号建索引
-- 背景：定长 VARCHAR 一旦超长，整条日志写入失败（生产 journal 中 `value too long for type character
--        varying(50)` + `INSERT INTO infra_api_access_log`，2026-11-15 至 11-29 共失败 179 次，多为接口摘要
--        operate_name 超过 50 字符）。响应结果入库、请求编号贯通后字段长度不再可控，统一放宽。
-- 说明：生产库已于 2026-12-01 手工执行同等字段变更（运维记录 /mnt/datadisk0/zhongshu-ops-records/20261201-server-logging），
--       本迁移可重复执行，已放宽的列再次 ALTER 为无副作用的元数据操作。
ALTER TABLE infra_api_access_log
    ALTER COLUMN application_name TYPE TEXT,
    ALTER COLUMN request_method   TYPE TEXT,
    ALTER COLUMN request_url      TYPE TEXT,
    ALTER COLUMN user_ip          TYPE TEXT,
    ALTER COLUMN user_agent       TYPE TEXT,
    ALTER COLUMN operate_module   TYPE TEXT,
    ALTER COLUMN operate_name     TYPE TEXT,
    ALTER COLUMN result_msg       TYPE TEXT;

ALTER TABLE infra_api_error_log
    ALTER COLUMN application_name      TYPE TEXT,
    ALTER COLUMN request_method        TYPE TEXT,
    ALTER COLUMN request_url           TYPE TEXT,
    ALTER COLUMN request_params        TYPE TEXT,
    ALTER COLUMN user_ip               TYPE TEXT,
    ALTER COLUMN user_agent            TYPE TEXT,
    ALTER COLUMN exception_name        TYPE TEXT,
    ALTER COLUMN exception_class_name  TYPE TEXT,
    ALTER COLUMN exception_file_name   TYPE TEXT,
    ALTER COLUMN exception_method_name TYPE TEXT;

-- 按请求编号检索日志（text_pattern_ops：前缀匹配也能走索引，用户报障通常只报短编号）
CREATE INDEX IF NOT EXISTS idx_infra_api_access_log_trace_id
    ON infra_api_access_log (trace_id text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_infra_api_error_log_trace_id
    ON infra_api_error_log (trace_id text_pattern_ops);
