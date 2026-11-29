-- 账号和地图继续使用原有品牌。此表记录同一加盟商额外关联的品牌。
CREATE TABLE pf_franchise_org_brand (
    tenant_id BIGINT NOT NULL,
    org_id BIGINT NOT NULL REFERENCES pf_org_unit (dept_id),
    brand_id BIGINT NOT NULL,
    PRIMARY KEY (tenant_id, org_id, brand_id),
    FOREIGN KEY (tenant_id, brand_id) REFERENCES pf_map_brand (tenant_id, id)
);
CREATE INDEX pf_franchise_org_brand_by_brand ON pf_franchise_org_brand (tenant_id, brand_id, org_id);
