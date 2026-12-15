-- F08: append-only confirmation for a physical return. No ledger/terms writes or automatic historical closure.
CREATE TABLE fr_fin_material_return_resolution (
    company_id bigint NOT NULL,
    movement_id bigint NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    supply_id bigint NOT NULL,
    payable_id bigint NOT NULL,
    outcome varchar(16) NOT NULL CHECK (outcome IN ('NONE','ADJUSTMENT','REFUND','REOPEN')),
    settled_cents bigint NOT NULL CHECK (settled_cents>=0),
    terms_version bigint,
    terms_total_cents bigint,
    refund_id bigint,
    basis_snapshot varchar(64) NOT NULL,
    reason varchar(300) NOT NULL CHECK (length(trim(reason))>0),
    actor_user_id bigint NOT NULL,
    actor_post_id bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (company_id, movement_id, version),
    CHECK ((outcome IN ('NONE','REOPEN') AND settled_cents=0 AND terms_version IS NULL
              AND terms_total_cents IS NULL AND refund_id IS NULL)
        OR (outcome IN ('ADJUSTMENT','REFUND') AND settled_cents>0 AND terms_version IS NOT NULL AND terms_version>0
              AND terms_total_cents IS NOT NULL AND terms_total_cents>=0
              AND ((outcome='ADJUSTMENT' AND refund_id IS NULL) OR (outcome='REFUND' AND refund_id IS NOT NULL))))
);

-- A cited fact can only belong to one physical return. The original owner can cite its own
-- unchanged terms again when a refund is legitimately corrected. No automatic claim release.
CREATE TABLE fr_fin_material_return_claim (
    company_id bigint NOT NULL,
    evidence_kind varchar(6) NOT NULL,
    source_id bigint NOT NULL,
    source_version bigint NOT NULL,
    movement_id bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (company_id, evidence_kind, source_id, source_version),
    CHECK ((evidence_kind='TERM' AND source_version>0) OR (evidence_kind='REFUND' AND source_version=0))
);
CREATE INDEX idx_fr_fin_material_return_claim_movement
    ON fr_fin_material_return_claim(company_id, movement_id);
