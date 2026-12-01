ALTER TABLE pf_org_admin_audit DROP CONSTRAINT pf_org_admin_audit_action_check;
ALTER TABLE pf_org_admin_audit ADD CONSTRAINT pf_org_admin_audit_action_check
    CHECK(action IN ('close','reopen','delete','restore','reset-password','boss-enable','boss-disable'));
ALTER TABLE pf_org_admin_audit ADD COLUMN target_user_id BIGINT;
COMMENT ON COLUMN pf_org_admin_audit.target_user_id IS '总部账号管理操作的目标用户；组织状态操作为空';
