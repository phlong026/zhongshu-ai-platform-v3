CREATE TABLE fr_customer_engineering_handover (
    id bigint PRIMARY KEY,
    tenant_id bigint NOT NULL,
    company_id bigint NOT NULL,
    customer_id bigint NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    revision bigint NOT NULL CHECK (revision > 0),
    status varchar(16) NOT NULL CHECK (status IN ('PENDING','RETURNED','ACCEPTED')),
    manager_user_id bigint NOT NULL,
    manager_name varchar(255) NOT NULL,
    submitted_by bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    note varchar(1000) NOT NULL DEFAULT '',
    decision_note varchar(500),
    decided_by bigint,
    decided_at timestamptz,
    project_id bigint,
    frozen jsonb NOT NULL CHECK (jsonb_typeof(frozen)='object'),
    UNIQUE (tenant_id,company_id,customer_id,version),
    FOREIGN KEY (customer_id,company_id) REFERENCES fr_customer(id,company_id),
    CHECK ((status='PENDING')=(decided_by IS NULL)),
    CHECK ((status='ACCEPTED')=(project_id IS NOT NULL))
);
CREATE UNIQUE INDEX uk_fr_customer_handover_current ON fr_customer_engineering_handover(tenant_id,company_id,customer_id)
    WHERE status IN ('PENDING','ACCEPTED');
CREATE INDEX ix_fr_customer_handover_inbox ON fr_customer_engineering_handover(tenant_id,company_id,manager_user_id,created_at DESC)
    WHERE status='PENDING';
