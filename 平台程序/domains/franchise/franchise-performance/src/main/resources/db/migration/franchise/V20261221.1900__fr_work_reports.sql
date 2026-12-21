-- V20261221.1900：业务 / 工程 / 财务工作报告（日 / 周 / 月）两表（Phase 1：纯现有字段 + 确定性规则模板摘要）
-- snapshot = 三线报告快照（source_signature SHA-256 幂等，变更递增 version + supersedes_id，旧行 is_latest=false）
-- delivery = 推送与已读回执（batch_key + receiver_user_id + channel 幂等防重；read_at 供老板已阅回执）
-- 租户与组织口径：沿用 fr_perf_* 惯例，显式 tenant_id + company_id（已在 PerformanceOrgScope 注册）。

CREATE TABLE fr_work_report_snapshot (
    id                BIGINT        NOT NULL,
    tenant_id         BIGINT        NOT NULL,
    company_id        BIGINT        NOT NULL,
    line              VARCHAR(16)   NOT NULL,
    report_type       VARCHAR(16)   NOT NULL,
    period_key        VARCHAR(16)   NOT NULL,
    start_date        DATE          NOT NULL,
    end_date_excl     DATE          NOT NULL,
    as_of             DATE          NOT NULL,
    scope_type        VARCHAR(16)   NOT NULL DEFAULT 'ORG',
    scope_user_id     BIGINT        NULL,
    health_status     VARCHAR(16)   NOT NULL,
    summary_source    VARCHAR(16)   NOT NULL DEFAULT 'TEMPLATE',
    summary_text      VARCHAR(1024) NOT NULL,
    metrics_json      JSONB         NOT NULL,
    alerts_json       JSONB         NOT NULL,
    sections_json     JSONB         NOT NULL,
    delta_json        JSONB         NULL,
    source_signature  VARCHAR(64)   NOT NULL,
    version           INT           NOT NULL DEFAULT 1,
    supersedes_id     BIGINT        NULL,
    is_latest         BOOLEAN       NOT NULL DEFAULT TRUE,
    status            VARCHAR(16)   NOT NULL DEFAULT 'GENERATED',
    owner_user_id     BIGINT        NULL,
    owner_name        VARCHAR(64)   NULL,
    generated_at      TIMESTAMPTZ   NOT NULL,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
    CONSTRAINT pk_fr_work_report_snapshot PRIMARY KEY (id),
    CONSTRAINT ck_fr_wrs_line CHECK (line IN ('BIZ', 'ENG', 'FIN')),
    CONSTRAINT ck_fr_wrs_type CHECK (report_type IN ('DAILY', 'WEEKLY', 'MONTHLY')),
    CONSTRAINT ck_fr_wrs_scope CHECK (scope_type IN ('ORG', 'SELF')),
    CONSTRAINT ck_fr_wrs_health CHECK (health_status IN ('GREEN', 'AMBER', 'RED', 'UNKNOWN')),
    CONSTRAINT ck_fr_wrs_summary_source CHECK (summary_source IN ('TEMPLATE', 'AI')),
    CONSTRAINT ck_fr_wrs_status CHECK (status IN ('GENERATED', 'ARCHIVED')),
    CONSTRAINT ck_fr_wrs_version CHECK (version >= 1)
);

CREATE INDEX idx_fr_wrs_lookup
    ON fr_work_report_snapshot (tenant_id, company_id, line, report_type, period_key, is_latest);

CREATE UNIQUE INDEX uk_fr_wrs_version
    ON fr_work_report_snapshot (tenant_id, company_id, line, report_type, period_key, scope_type, COALESCE(scope_user_id, 0), version);

CREATE UNIQUE INDEX uk_fr_wrs_latest
    ON fr_work_report_snapshot (tenant_id, company_id, line, report_type, period_key, scope_type, COALESCE(scope_user_id, 0))
    WHERE is_latest = TRUE;

CREATE TABLE fr_work_report_delivery (
    id                BIGINT       NOT NULL,
    tenant_id         BIGINT       NOT NULL,
    company_id        BIGINT       NOT NULL,
    report_id         BIGINT       NULL REFERENCES fr_work_report_snapshot (id),
    batch_key         VARCHAR(96)  NOT NULL,
    report_type       VARCHAR(16)  NOT NULL,
    period_key        VARCHAR(16)  NOT NULL,
    receiver_user_id  BIGINT       NOT NULL,
    receiver_role     VARCHAR(32)  NOT NULL,
    channel           VARCHAR(24)  NOT NULL,
    delivery_status   VARCHAR(16)  NOT NULL,
    fail_reason       VARCHAR(255) NULL,
    delivered_at      TIMESTAMPTZ  NULL,
    read_at           TIMESTAMPTZ  NULL,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT pk_fr_work_report_delivery PRIMARY KEY (id),
    CONSTRAINT uk_fr_wrd_batch_receiver_channel UNIQUE (batch_key, receiver_user_id, channel),
    CONSTRAINT ck_fr_wrd_type CHECK (report_type IN ('DAILY', 'WEEKLY', 'MONTHLY')),
    CONSTRAINT ck_fr_wrd_channel CHECK (channel IN ('WORKBENCH', 'SUBSCRIBE_MSG')),
    CONSTRAINT ck_fr_wrd_status CHECK (delivery_status IN ('PENDING', 'SENT', 'FAILED', 'SKIPPED'))
);

CREATE INDEX idx_fr_wrd_receiver
    ON fr_work_report_delivery (tenant_id, company_id, receiver_user_id, report_type, period_key);

CREATE INDEX idx_fr_wrd_report
    ON fr_work_report_delivery (company_id, report_id)
    WHERE report_id IS NOT NULL;
