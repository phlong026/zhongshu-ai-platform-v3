package cn.iocoder.yudao.module.platform.authz.service;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.platform.org.AccountDisplay;
import cn.iocoder.yudao.module.platform.org.FranchiseAccountNaming;
import cn.iocoder.yudao.module.platform.org.InitialAccountPassword;
import cn.iocoder.yudao.module.platform.org.MemberRolePolicy;
import cn.iocoder.yudao.module.platform.org.OrgService;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.org.dal.OrgUnitMapper;
import cn.iocoder.yudao.module.platform.org.dal.StaffPostMapper;
import jakarta.annotation.Resource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.platform.authz.enums.PlatformAuthzErrorCodes.ORG_SCOPE_FORBIDDEN;
import static cn.iocoder.yudao.module.platform.authz.enums.PlatformAuthzErrorCodes.POST_NOT_USABLE;
import static cn.iocoder.yudao.module.platform.org.enums.PlatformOrgErrorCodes.*;
import static cn.iocoder.yudao.module.system.enums.ErrorCodeConstants.USER_MOBILE_EXISTS;

/** 创建总部或门店员工登录账号，分配组织岗位并登记首次改密。 */
@Service
public class StaffAccountOnboardService {
    @Resource private StaffPostService posts;
    @Resource private SystemDirectory directory;
    @Resource private OrgService orgs;
    @Resource private OrgUnitMapper units;
    @Resource private StaffPostMapper staffPosts;
    @Resource private JdbcTemplate jdbc;
    @Resource private FranchiseAccountNaming naming;

    public record Result(long postId, long userId, String name, String mobile, boolean active,
                         String roleCode, Long teamId, String teamName, String createTime,
                         String accountId, String orgName, String loginName, List<String> aliases,
                         String initialPassword, boolean reusedUser, String roleName, String shortOrgName) {
        @Override public String toString() {
            return "StaffAccountResult[postId=" + postId + ", userId=" + userId + ", loginName=" + loginName + "]";
        }
    }
    private record Parent(String loginName, String orgName, String brand, String province, String city, String area, String areaPinyin) { }
    private record Existing(String accountId, String loginName, String orgName) { }

    public record MemberRole(String roleCode, String line, boolean lead) { }
    public record MemberTeam(String deptId, String orgId, String name, String line) { }
    public record MemberOptions(List<MemberRole> roles, List<MemberTeam> teams) { }

    private static final String ACTIVE_TEAMS = """
            FROM pf_org_unit t
            JOIN system_dept d ON d.id=t.dept_id AND d.tenant_id=?
            WHERE t.org_id=? AND t.kind='TEAM' AND t.status='ACTIVE' AND d.status=0 AND d.deleted=0
            """;

    public MemberOptions headquartersMemberOptions(long orgId) {
        long tenant = TenantContextHolder.getRequiredTenantId();
        requireActiveStore(tenant, orgId, false);
        var teams = jdbc.query("""
                SELECT t.dept_id::text, t.org_id::text, d.name, t.line
                """ + ACTIVE_TEAMS + " ORDER BY t.dept_id",
                (rs, row) -> new MemberTeam(rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4)),
                tenant, orgId);
        return new MemberOptions(storeEmployeeRoles(orgId), teams);
    }

    @Transactional(rollbackFor = Exception.class)
    public Result openFromHeadquarters(long orgId, String name, String mobile, String roleCode, Long teamId,
                                       long operatorUserId) {
        requireActiveStore(TenantContextHolder.getRequiredTenantId(), orgId, false);
        return openAccount(orgId, null, name, mobile, roleCode, teamId, operatorUserId, null);
    }

    @Transactional(rollbackFor = Exception.class)
    public Result open(long orgId, Long requestedUserId, String name, String mobile, String roleCode, Long teamId,
                       long operatorUserId, long operatorPostId) {
        PostSnapshot operator = posts.findActivePost(operatorUserId, operatorPostId).orElseThrow(() -> exception(POST_NOT_USABLE));
        if (operator.orgId() != orgId) throw exception(ORG_SCOPE_FORBIDDEN).setMessage("只能在本门店开通员工账号");
        if (!"store".equals(operator.orgType()) || !List.of("boss", "owner").contains(operator.roleCode())) {
            throw exception(ORG_SCOPE_FORBIDDEN).setMessage("员工账号只能由门店老板或负责人开通");
        }
        return openAccount(orgId, requestedUserId, name, mobile, roleCode, teamId, operatorUserId, operatorPostId);
    }

    private Result openAccount(long orgId, Long requestedUserId, String name, String mobile, String roleCode,
                               Long teamId, long operatorUserId, Long operatorPostId) {
        MemberRolePolicy.requireEmployeeRole(roleCode);
        validateMobile(mobile);
        var person = naming.person(name);
        long tenant = TenantContextHolder.getRequiredTenantId();
        units.lockOrgKeyForOnboard("franchise-mobile:" + tenant + ":" + mobile);
        // 同租户所有门店共用短登录名空间；连带数字姓名与重名序号也必须串行分配。
        units.lockOrgKeyForOnboard("franchise-staff-login:" + tenant);
        if (operatorPostId != null) posts.revalidateActivePost(operatorUserId, operatorPostId);
        Long userId = requestedUserId == null ? directory.userIdByMobile(mobile) : requestedUserId;
        if (operatorPostId == null) {
            lockHeadquartersEnrollment(tenant, orgId, roleCode, teamId, userId, operatorUserId);
        }
        if (userId != null) {
            SystemDirectory.UserBrief user = directory.usersByIds(List.of(userId)).stream().findFirst()
                    .orElseThrow(() -> exception(USER_NOT_FOUND));
            if (!mobile.equals(user.mobile())) throw exception(STAFF_USER_MOBILE_MISMATCH);
            if (!directory.userUsable(userId)) throw exception(STAFF_GLOBAL_RESUME_FORBIDDEN);
        }
        Parent parent = parent(tenant, orgId);
        return persistAccount(tenant, orgId, userId, person, mobile, roleCode, teamId, operatorUserId, parent);
    }

    @Transactional(rollbackFor = Exception.class)
    public Result openHeadquarters(long orgId, String name, String mobile, String roleCode, long operatorUserId) {
        if (!"hq-admin".equals(roleCode) && !"finance".equals(roleCode)) {
            throw exception(POST_NOT_ALLOWED_FOR_ORG).setMessage("总部独立开户仅支持总部管理员和财务岗位");
        }
        validateMobile(mobile);
        var person = naming.person(name);
        long tenant = TenantContextHolder.getRequiredTenantId();
        units.lockOrgKeyForOnboard("franchise-mobile:" + tenant + ":" + mobile);
        units.lockOrgKeyForOnboard("franchise-staff-login:" + tenant);
        // 与组织状态变更协议同序加锁，在新用户完成开户之前保留已校验的组织状态。
        units.lockOrgForShare(orgId);
        List<String> names = jdbc.queryForList("""
                SELECT d.name FROM pf_org_unit o JOIN system_dept d ON d.id=o.dept_id
                WHERE o.dept_id=? AND o.kind='ORG' AND o.org_type='headquarters' AND o.status='ACTIVE'
                  AND d.tenant_id=? AND d.parent_id=0 AND d.status=0 AND d.deleted=0
                FOR SHARE OF d
                """, String.class, orgId, tenant);
        if (names.isEmpty()) throw exception(ORG_SCOPE_FORBIDDEN).setMessage("只能在本租户启用的总部组织开通账号");
        if (directory.userIdByMobile(mobile) != null) throw exception(USER_MOBILE_EXISTS);
        var parent = new Parent("headquarters-" + orgId, names.get(0), "", "", "", "", "");
        return persistAccount(tenant, orgId, null, person, mobile, roleCode, null, operatorUserId, parent);
    }

    private Result persistAccount(long tenant, long orgId, Long userId, FranchiseAccountNaming.Person person,
                                  String mobile, String roleCode, Long teamId, long operatorUserId, Parent parent) {
        boolean reusedUser = userId != null;
        List<Existing> existing = userId == null ? List.of() : jdbc.query(
                """
                SELECT account_id,login_name,org_name FROM pf_franchise_account
                WHERE tenant_id=? AND org_id=? AND user_id=?
                ORDER BY (account_type='STAFF') DESC LIMIT 1
                """,
                (rs, row) -> new Existing(rs.getString(1), rs.getString(2), rs.getString(3)), tenant, orgId, userId);
        String loginName = existing.isEmpty() ? availableLogin(tenant, person.pinyin()) : existing.get(0).loginName();
        String initial = reusedUser ? null : InitialAccountPassword.generate();
        if (userId == null) userId = directory.createUserWithPassword(person.name(), mobile, orgId, initial);
        long postId = posts.assignPostInOrg(userId, orgId, roleCode, teamId, operatorUserId);
        Existing account;
        if (existing.isEmpty()) {
            String login = loginName;
            account = new Existing(UUID.randomUUID().toString(), login, parent.orgName());
            jdbc.update("""
                    INSERT INTO pf_franchise_account(account_id,tenant_id,org_id,user_id,login_name,org_name,owner_name,account_type,
                        brand,province,city,area,area_pinyin,owner_pinyin,created_by)
                    VALUES (?,?,?,?,?,?,?,'STAFF',?,?,?,?,?,?,?)
                    """, account.accountId(), tenant, orgId, userId, login, parent.orgName(), person.name(), parent.brand(),
                    parent.province(), parent.city(), parent.area(), parent.areaPinyin(), person.pinyin(), operatorUserId);
            var aliases = new LinkedHashSet<String>();
            aliases.add(login);
            aliases.add(parent.loginName());
            aliases.add(parent.loginName().substring(parent.loginName().indexOf('-') + 1));
            aliases.add(parent.orgName());
            aliases.add(person.pinyin()); aliases.add(person.initials()); aliases.add(person.name().toLowerCase(Locale.ROOT));
            for (String alias : aliases) jdbc.update("INSERT INTO pf_franchise_account_alias(tenant_id,account_id,alias) VALUES (?,?,?)",
                    tenant, account.accountId(), alias.toLowerCase(Locale.ROOT));
        } else {
            account = existing.get(0);
        }
        if (initial != null) jdbc.update("INSERT INTO pf_staff_password_policy(tenant_id,user_id,require_change) VALUES (?,?,TRUE)", tenant, userId);
        var post = posts.getPost(postId).orElseThrow(() -> exception(POST_NOT_FOUND));
        var user = directory.usersByIds(List.of(userId)).stream().findFirst().orElseThrow(() -> exception(USER_NOT_FOUND));
        List<String> aliases = jdbc.queryForList("SELECT alias FROM pf_franchise_account_alias WHERE tenant_id=? AND account_id=? ORDER BY alias",
                String.class, tenant, account.accountId());
        AccountDisplay display = AccountDisplay.of(user.name(), roleCode, parent.brand(), parent.province(), parent.city(), parent.area(), account.orgName());
        return new Result(postId, userId, user.name(), mobile, true, roleCode, teamId, directory.deptName(teamId),
                post.getCreateTime() == null ? "" : post.getCreateTime().toString(), account.accountId(), account.orgName(),
                account.loginName(), aliases, initial, reusedUser, display.roleName(), display.shortOrgName());
    }

    private void lockHeadquartersEnrollment(long tenant, long orgId, String roleCode, Long teamId, Long userId,
                                            long operatorUserId) {
        // 沿用岗位写入的用户→组织锁序，并在写入前复核组织和部门未关闭。
        if (userId != null) {
            staffPosts.lockUserAdvisoryForWrite(userId);
            Long adminRole = directory.roleIdByCode("super_admin");
            if (userId == operatorUserId || (adminRole != null && directory.userRoleIds(userId).contains(adminRole))) {
                throw new ServiceException(400, "平台管理员账号不能作为门店成员");
            }
        }
        units.lockOrgForShare(orgId);
        requireActiveStore(tenant, orgId, true);
        if (storeEmployeeRoles(orgId).stream().noneMatch(role -> role.roleCode().equals(roleCode))
                || directory.roleIdByCode(roleCode) == null) {
            throw new ServiceException(400, "所选员工岗位未在门店配置");
        }
        if (teamId != null && jdbc.queryForList("SELECT t.dept_id " + ACTIVE_TEAMS
                + " AND t.dept_id=? FOR SHARE OF t,d", Long.class, tenant, orgId, teamId).isEmpty()) {
            throw exception(TEAM_NOT_IN_ORG);
        }
    }

    private List<MemberRole> storeEmployeeRoles(long orgId) {
        return orgs.listPostTemplates(orgId).stream()
                .filter(template -> MemberRolePolicy.isEmployeeRole(template.getRoleCode()))
                .map(template -> new MemberRole(template.getRoleCode(), template.getLine(),
                        Boolean.TRUE.equals(template.getLead())))
                .toList();
    }

    private void requireActiveStore(long tenant, long orgId, boolean lockDepartment) {
        String sql = """
                SELECT o.dept_id FROM pf_org_unit o
                JOIN system_dept d ON d.id=o.dept_id AND d.tenant_id=?
                WHERE o.dept_id=? AND o.kind='ORG' AND o.org_type='store'
                  AND o.status='ACTIVE' AND d.status=0 AND d.deleted=0
                """;
        if (lockDepartment) sql += " FOR SHARE OF d";
        if (jdbc.queryForList(sql, Long.class, tenant, orgId).isEmpty()) {
            throw new ServiceException(404, "加盟门店不存在或未启用");
        }
    }

    private static void validateMobile(String mobile) {
        if (mobile == null || !mobile.matches("1\\d{10}")) throw new IllegalArgumentException("请输入11位员工手机号");
    }

    private Parent parent(long tenant, long orgId) {
        List<Parent> parents = jdbc.query("SELECT login_name,org_name,brand,province,city,area,area_pinyin FROM pf_franchise_account WHERE tenant_id=? AND org_id=? AND account_type='BOSS' ORDER BY created_at LIMIT 1",
                (rs, row) -> new Parent(rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4), rs.getString(5), rs.getString(6), rs.getString(7)), tenant, orgId);
        if (!parents.isEmpty()) return parents.get(0);
        // 存量门店没有地区结构化资料时仍能加人；使用稳定组织编号，后续总部补资料不改已交付员工账号。
        return new Parent("hjmz-store" + orgId, directory.deptName(orgId), "合家美宅", "", "", "", "");
    }

    private String availableLogin(long tenant, String base) {
        if (base.length() > 61) throw new IllegalArgumentException("员工账号拼音过长，请联系总部配置简称");
        for (int suffix = 1; suffix <= 10000; suffix++) {
            String candidate = base + (suffix == 1 ? "" : suffix);
            if (candidate.length() > 61) throw new IllegalArgumentException("员工账号拼音过长，请联系总部配置简称");
            Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM pf_franchise_account WHERE tenant_id=? AND login_name=?",
                    Integer.class, tenant, candidate);
            if (count != null && count == 0) return candidate;
        }
        throw new IllegalArgumentException("同名员工过多，请联系总部配置简称");
    }
}
