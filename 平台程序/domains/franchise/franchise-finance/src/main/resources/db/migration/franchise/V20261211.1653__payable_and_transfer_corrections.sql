CREATE TABLE fr_fin_payable_terms (
    company_id bigint NOT NULL,
    payable_id bigint NOT NULL REFERENCES fr_fin_payable(id),
    version bigint NOT NULL CHECK (version >= 0),
    effective_date date NOT NULL,
    total_cents bigint NOT NULL CHECK (total_cents >= 0),
    due_date date,
    kind varchar(12) NOT NULL CHECK (kind IN ('ORIGINAL','LEGACY','ADJUST','CORRECT')),
    reason varchar(300),
    evidence_file_id bigint,
    operator_user_id bigint,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (company_id, payable_id, version)
);
CREATE INDEX idx_fr_fin_payable_terms_cutoff ON fr_fin_payable_terms
    (company_id, payable_id, effective_date DESC, version DESC);

-- The old command log did not capture the pre-change amount or due date.
INSERT INTO fr_fin_payable_terms(company_id,payable_id,version,effective_date,total_cents,due_date,kind)
SELECT q.company_id,q.id,0,GREATEST(COALESCE(q.business_date,(q.create_time AT TIME ZONE 'Asia/Shanghai')::date),old.last_change),
       q.total_cents,q.due_date,'LEGACY'
FROM fr_fin_payable q
JOIN (
    SELECT org_id,aggregate_id,max((occurred_at AT TIME ZONE 'Asia/Shanghai')::date) last_change
    FROM pf_command_event
    WHERE domain='franchise' AND aggregate_type='fin-payable' AND command='fin-payable-adjust'
    GROUP BY org_id,aggregate_id
) old ON old.org_id=q.company_id AND old.aggregate_id=q.id
WHERE NOT q.deleted AND q.total_cents>=0;

ALTER TABLE fr_fin_fund_movement
    ADD COLUMN return_of_id bigint REFERENCES fr_fin_fund_movement(id),
    ADD CONSTRAINT ck_fr_fin_transfer_return CHECK (return_of_id IS NULL OR (kind='TRANSFER' AND id<>return_of_id));
CREATE INDEX idx_fr_fin_transfer_return ON fr_fin_fund_movement(company_id,return_of_id)
    WHERE return_of_id IS NOT NULL AND voided_at IS NULL;

CREATE TABLE fr_fin_transfer_correction (
    id bigint PRIMARY KEY,
    company_id bigint NOT NULL,
    movement_id bigint NOT NULL REFERENCES fr_fin_fund_movement(id),
    original jsonb NOT NULL,
    proposed jsonb NOT NULL,
    reason varchar(300) NOT NULL,
    evidence_file_id bigint NOT NULL,
    requested_by bigint NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    state varchar(10) NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','APPROVED','REJECTED')),
    reviewed_by bigint,
    reviewed_at timestamptz,
    review_reason varchar(300)
);
CREATE UNIQUE INDEX uk_fr_fin_transfer_pending ON fr_fin_transfer_correction(company_id,movement_id)
    WHERE state='PENDING';
CREATE INDEX idx_fr_fin_transfer_history ON fr_fin_transfer_correction(company_id,movement_id,id DESC);
