-- 已有同组织双账号时，恢复旧唯一键会原子失败。保留当前约束，先停用交接并核对账号归属。
ALTER TABLE pf_franchise_account
    ADD CONSTRAINT pf_franchise_account_tenant_id_org_id_user_id_key UNIQUE (tenant_id, org_id, user_id),
    DROP CONSTRAINT uk_pf_franchise_account_org_user_type;
