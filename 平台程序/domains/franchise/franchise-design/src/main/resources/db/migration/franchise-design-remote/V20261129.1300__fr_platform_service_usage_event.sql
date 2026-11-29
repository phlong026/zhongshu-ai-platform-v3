-- B-only headquarters enablement facts. Content and budget keep their existing authoritative task/command rows.
-- Inspiration detail opens have no durable history; each employee/case/business-day is one use.
CREATE TABLE fr_platform_service_usage_event (
    id bigint PRIMARY KEY,
    tenant_id bigint NOT NULL CHECK (tenant_id > 0),
    org_id bigint NOT NULL CHECK (org_id > 0),
    actor_user_id bigint NOT NULL CHECK (actor_user_id > 0),
    service_code varchar(32) NOT NULL CHECK (service_code = 'INSPIRATION'),
    event_type varchar(32) NOT NULL CHECK (event_type = 'CASE_DETAIL'),
    event_key varchar(128) NOT NULL,
    business_id bigint NOT NULL CHECK (business_id > 0),
    occurred_at timestamptz NOT NULL,
    UNIQUE (tenant_id, org_id, service_code, event_key)
);
CREATE INDEX fr_platform_usage_scope_time
    ON fr_platform_service_usage_event (tenant_id, org_id, occurred_at);
COMMENT ON TABLE fr_platform_service_usage_event IS 'B platform enablement facts absent from authoritative business tables';
