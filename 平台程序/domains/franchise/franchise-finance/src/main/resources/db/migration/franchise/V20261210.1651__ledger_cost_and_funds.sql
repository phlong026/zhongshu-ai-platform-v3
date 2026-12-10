CREATE TABLE fr_fin_cost_allocation (
    id bigint PRIMARY KEY,
    company_id bigint NOT NULL,
    payable_id bigint NOT NULL REFERENCES fr_fin_payable(id),
    version bigint NOT NULL CHECK (version > 0),
    shares jsonb NOT NULL CHECK (jsonb_typeof(shares) = 'array'),
    reason varchar(300) NOT NULL,
    operator_user_id bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (company_id, payable_id, version)
);

CREATE TABLE fr_fin_fund_movement (
    id bigint PRIMARY KEY,
    company_id bigint NOT NULL,
    kind varchar(24) NOT NULL CHECK (kind IN ('DEPOSIT_OUT','DEPOSIT_BACK','EMPLOYEE_OUT','EMPLOYEE_BACK','LOAN_IN','LOAN_BACK','TRANSFER')),
    origin_id bigint REFERENCES fr_fin_fund_movement(id),
    business_date date NOT NULL,
    amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 1000000000000),
    counterparty varchar(100) NOT NULL,
    from_account varchar(100),
    to_account varchar(100),
    receipt_id bigint REFERENCES fr_fin_receipt(id),
    payment_id bigint REFERENCES fr_fin_payment(id),
    operator_user_id bigint NOT NULL,
    note varchar(300),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((origin_id IS NOT NULL) = (kind IN ('DEPOSIT_BACK','EMPLOYEE_BACK','LOAN_BACK'))),
    CHECK ((receipt_id IS NOT NULL) = (kind IN ('DEPOSIT_BACK','EMPLOYEE_BACK','LOAN_IN','TRANSFER'))),
    CHECK ((payment_id IS NOT NULL) = (kind IN ('DEPOSIT_OUT','EMPLOYEE_OUT','LOAN_BACK','TRANSFER')))
);

CREATE INDEX idx_fr_fin_fund_movement_origin ON fr_fin_fund_movement(company_id, origin_id);
CREATE INDEX idx_fr_fin_fund_movement_date ON fr_fin_fund_movement(company_id, business_date DESC, id DESC);
