CREATE TABLE fr_eng_material_adjustment (
    id BIGINT PRIMARY KEY,
    company_id BIGINT NOT NULL,
    project_id BIGINT NOT NULL,
    material_id BIGINT NOT NULL,
    supply_id BIGINT NOT NULL,
    from_quantity NUMERIC(12,3) NOT NULL,
    to_quantity NUMERIC(12,3) NOT NULL,
    reason VARCHAR(500) NOT NULL,
    payable_before_cents BIGINT,
    payable_after_cents BIGINT,
    author_user_id BIGINT NOT NULL,
    create_time TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_fr_eng_material_adjustment_material
    ON fr_eng_material_adjustment(company_id, material_id, create_time DESC);
CREATE INDEX ix_fr_eng_material_adjustment_project
    ON fr_eng_material_adjustment(company_id, project_id, create_time DESC);
