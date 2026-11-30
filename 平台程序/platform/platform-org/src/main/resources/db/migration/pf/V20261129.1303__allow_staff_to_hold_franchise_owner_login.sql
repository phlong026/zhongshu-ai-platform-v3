-- 接任人保留个人员工登录，组织老板登录继续使用原账号记录。
ALTER TABLE pf_franchise_account
    DROP CONSTRAINT pf_franchise_account_tenant_id_org_id_user_id_key,
    ADD CONSTRAINT uk_pf_franchise_account_org_user_type UNIQUE (tenant_id, org_id, user_id, account_type);
