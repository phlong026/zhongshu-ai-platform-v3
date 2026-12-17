-- A signed contract can receive its first payment before the project is filed.
-- No conversion of old three-stage rules or existing wage records.
CREATE TABLE fr_perf_contract_rule (
    id bigint PRIMARY KEY,
    company_id bigint NOT NULL,
    contract_id bigint NOT NULL,
    project_id bigint,
    family varchar(16) NOT NULL CHECK (family IN ('BUSINESS','ENGINEERING')),
    assignee_user_id bigint NOT NULL,
    assignee_name varchar(128) NOT NULL,
    rate_bps integer NOT NULL CHECK (rate_bps BETWEEN 1 AND 10000),
    signed_cents bigint NOT NULL CHECK (signed_cents BETWEEN 1 AND 1000000000000),
    plan_version integer NOT NULL CHECK (plan_version>0),
    terms_hash varchar(64) NOT NULL,
    author_user_id bigint NOT NULL,
    author_post_id bigint NOT NULL,
    evidence_id bigint NOT NULL,
    note varchar(500) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    checked_receipts jsonb NOT NULL DEFAULT '[]'::jsonb,
    checked_returns jsonb NOT NULL DEFAULT '[]'::jsonb,
    CHECK (family='BUSINESS' OR project_id IS NOT NULL),
    UNIQUE (company_id,contract_id,family),
    UNIQUE (company_id,id)
);

CREATE TABLE fr_perf_contract_release (
    id bigint PRIMARY KEY,
    company_id bigint NOT NULL,
    rule_id bigint NOT NULL,
    installment integer NOT NULL CHECK (installment>0),
    amount_cents bigint NOT NULL CHECK (amount_cents>0),
    cumulative_cents bigint NOT NULL CHECK (cumulative_cents>=amount_cents),
    receipts jsonb NOT NULL,
    payable_id bigint NOT NULL UNIQUE,
    author_user_id bigint NOT NULL,
    author_post_id bigint NOT NULL,
    released_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (company_id,rule_id) REFERENCES fr_perf_contract_rule(company_id,id),
    UNIQUE (company_id,rule_id,installment),
    UNIQUE (company_id,rule_id,cumulative_cents)
);
