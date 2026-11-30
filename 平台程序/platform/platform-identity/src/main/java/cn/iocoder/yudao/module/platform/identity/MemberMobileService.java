package cn.iocoder.yudao.module.platform.identity;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.org.WalletSessionRevocation;
import cn.iocoder.yudao.module.platform.org.dal.OrgUnitMapper;
import cn.iocoder.yudao.module.platform.org.dal.StaffPostMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Objects;

import static cn.iocoder.yudao.module.platform.identity.dal.WechatBindingDO.REASON_MOBILE_CHANGED;

@Service
@RequiredArgsConstructor
@Slf4j
public class MemberMobileService {

    private final JdbcTemplate jdbc;
    private final OrgUnitMapper orgUnits;
    private final StaffPostMapper posts;
    private final StaffPostService staffPosts;
    private final SystemDirectory directory;
    private final StaffWechatBindingService bindings;
    private final ObjectProvider<WalletSessionRevocation> walletSessions;

    @Transactional(rollbackFor = Exception.class)
    public void update(long orgId, long userId, String mobile, String expectedMobile, long operatorId) {
        long tenantId = TenantContextHolder.getRequiredTenantId();
        // 与开户共用号码锁，与任职变更共用用户锁。
        orgUnits.lockOrgKeyForOnboard("franchise-mobile:" + tenantId + ":" + mobile);
        posts.lockUserAdvisoryForWrite(userId);
        if (jdbc.queryForList("""
                SELECT o.dept_id FROM pf_org_unit o
                JOIN system_dept d ON d.id=o.dept_id AND d.tenant_id=?
                WHERE o.dept_id=? AND o.kind='ORG' AND o.org_type='store'
                  AND o.status='ACTIVE' AND d.status=0 AND d.deleted=0
                FOR SHARE OF o,d
                """, Long.class, tenantId, orgId).isEmpty()) {
            throw new ServiceException(404, "加盟门店不存在或未启用");
        }
        var roles = jdbc.queryForList("""
                SELECT role_code FROM pf_staff_post WHERE org_id=? AND user_id=? AND status='ACTIVE'
                """, String.class, orgId, userId);
        if (roles.isEmpty()) throw new ServiceException(404, "该员工当前不在此门店任职");
        if (roles.contains("boss")) throw new ServiceException(403, "请在组织概览修改老板账号手机号");

        // 微信绑定提交也锁定这条用户记录，旧号码不能在改号后建立绑定。
        var current = jdbc.queryForList("""
                SELECT mobile FROM system_users WHERE id=? AND tenant_id=? AND deleted=0 FOR UPDATE
                """, String.class, userId, tenantId);
        if (current.isEmpty()) throw new ServiceException(404, "该员工账号不存在");
        Long adminRole = directory.roleIdByCode("super_admin");
        if (userId == operatorId || (adminRole != null && directory.userRoleIds(userId).contains(adminRole))) {
            throw new ServiceException(403, "请在后台账号中维护平台管理员手机号");
        }
        String currentMobile = Objects.toString(current.get(0), "");
        if (mobile.equals(currentMobile)) return; // Clients may retry after a lost response.
        if (!Objects.equals(expectedMobile, currentMobile)) {
            throw new ServiceException(412, "该员工的手机号已变更，请刷新核对后再保存");
        }

        if (Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(
                    SELECT 1 FROM system_users WHERE tenant_id=? AND mobile=? AND deleted=0 AND id<>?
                )
                """, Boolean.class, tenantId, mobile, userId))) {
            throw new ServiceException(409, "该手机号已被其他账号使用，请核对后重试");
        }
        jdbc.update("""
                UPDATE system_users SET mobile=?,update_time=now()
                WHERE id=? AND tenant_id=? AND deleted=0
                """, mobile, userId, tenantId);
        bindings.revokeAllForUser(userId, REASON_MOBILE_CHANGED, operatorId);
        walletSessions.ifAvailable(sessions ->
                sessions.revokeForUserOrgs(userId, staffPosts.listOrgIdsEverHeld(userId)));
        log.info("[update][orgId={} userId={} operatorId={}] 已修改员工手机号", orgId, userId, operatorId);
    }
}
