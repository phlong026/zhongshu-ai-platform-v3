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

import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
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

    /** 已认证组织成员管理使用：只提供当前组织在岗人员的正式登录名，不返回密码或其他组织账户。 */
    public Map<Long, String> loginNamesInOrg(long orgId) {
        Map<Long, String> result = new HashMap<>();
        jdbc.query("""
                SELECT DISTINCT ON (a.user_id) a.user_id, a.login_name
                FROM pf_franchise_account a
                WHERE a.tenant_id=? AND a.org_id=? AND EXISTS (
                    SELECT 1 FROM pf_staff_post p WHERE p.org_id=a.org_id AND p.user_id=a.user_id AND p.status='ACTIVE'
                )
                ORDER BY a.user_id, (a.account_type='STAFF') DESC, a.created_at, a.account_id
                """, rs -> { result.put(rs.getLong(1), rs.getString(2)); },
                TenantContextHolder.getRequiredTenantId(), orgId);
        return Map.copyOf(result);
    }

    public record MemberRole(String roleCode, String line, boolean lead, String roleName) { }
    public record MemberTeam(String deptId, String orgId, String name, String line) { }
    public record MemberOptions(List<MemberRole> roles, List<MemberTeam> teams) { }
    public record MemberCandidate(String userId, String name, String mobile, String username) { }
    public record MemberAppointment(String postId, String userId, String roleCode, String roleName,
                                    String teamId, String teamName, boolean manageable) { }
    public record HandoverCandidate(String userId, String name, String roleCode, String roleName,
                                    String teamId, String teamName) { }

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

    public List<MemberCandidate> headquartersMemberCandidates(long orgId, String keyword, long actor) {
        requireHeadquartersActiveStore(orgId);
        String search = keyword.trim();
        if (search.length() < 2 || search.length() > 100) {
            throw new ServiceException(400, "请输入2至100字的查询内容");
        }
        return jdbc.query("""
                SELECT u.id::text, u.nickname, u.mobile, u.username
                FROM system_users u
                WHERE u.tenant_id=? AND u.deleted=0 AND u.status=0 AND u.id<>?
                  AND btrim(u.nickname)<>'' AND char_length(btrim(u.nickname))<=20
                  AND char_length(u.mobile)=11 AND left(u.mobile,1)='1'
                  AND translate(u.mobile,'0123456789','')=''
                  AND (strpos(lower(u.nickname), lower(?))>0 OR strpos(u.mobile, ?)>0
                       OR strpos(lower(u.username), lower(?))>0)
                  AND NOT EXISTS (
                      SELECT 1 FROM system_user_role ur JOIN system_role r ON r.id=ur.role_id
                      WHERE ur.user_id=u.id AND ur.deleted=0 AND r.tenant_id=u.tenant_id
                        AND r.deleted=0 AND r.code='super_admin'
                  )
                ORDER BY u.nickname, u.id LIMIT 20
                """, (row, index) -> new MemberCandidate(row.getString(1), row.getString(2), row.getString(3),
                row.getString(4)), TenantContextHolder.getRequiredTenantId(), actor, search, search, search);
    }

    public List<MemberAppointment> headquartersMemberAppointments(long orgId, long userId) {
        requireHeadquartersActiveStore(orgId);
        return jdbc.query("""
                SELECT p.id::text, p.user_id::text, p.role_code, COALESCE(r.name,p.role_code),
                    p.team_id::text, t.name
                FROM pf_staff_post p
                JOIN system_users u ON u.id=p.user_id AND u.tenant_id=? AND u.deleted=0
                LEFT JOIN system_role r ON r.code=p.role_code AND r.tenant_id=u.tenant_id AND r.deleted=0
                LEFT JOIN system_dept t ON t.id=p.team_id AND t.tenant_id=u.tenant_id AND t.deleted=0
                WHERE p.org_id=? AND p.user_id=? AND p.status='ACTIVE'
                ORDER BY p.role_code, p.id
                """, (row, index) -> new MemberAppointment(row.getString(1), row.getString(2), row.getString(3),
                row.getString(4), row.getString(5), row.getString(6), MemberRolePolicy.isEmployeeRole(row.getString(3))),
                TenantContextHolder.getRequiredTenantId(), orgId, userId);
    }

    // For each eligible user, preserve the same oldest-post order as CRM's findReceiverPost.
    public List<HandoverCandidate> headquartersHandoverCandidates(long orgId, long fromUserId) {
        return jdbc.query("""
                SELECT p.user_id::text, u.nickname, p.role_code, COALESCE(r.name,p.role_code), p.team_id::text, t.name
                FROM pf_staff_post p
                JOIN system_users u ON u.id=p.user_id AND u.tenant_id=? AND u.deleted=0 AND u.status=0
                LEFT JOIN system_role r ON r.code=p.role_code AND r.tenant_id=u.tenant_id AND r.deleted=0
                LEFT JOIN system_dept t ON t.id=p.team_id AND t.tenant_id=u.tenant_id AND t.deleted=0
                WHERE p.org_id=? AND p.status='ACTIVE' AND p.user_id<>?
                ORDER BY u.nickname, p.user_id, p.create_time, p.id, r.id
                """, (row, index) -> new HandoverCandidate(row.getString(1), row.getString(2), row.getString(3),
                row.getString(4), row.getString(5), row.getString(6)), TenantContextHolder.getRequiredTenantId(), orgId, fromUserId);
    }

    public void requireHeadquartersDeparture(long orgId, long userId) {
        List<MemberAppointment> appointments = headquartersMemberAppointments(orgId, userId);
        if (appointments.isEmpty()) throw new ServiceException(404, "该人员当前不在此门店任职");
        if (appointments.stream().anyMatch(post -> !post.manageable())) throw exception(STAFF_RESERVED_ROLE);
    }

    public void requireHeadquartersActiveStore(long orgId) {
        requireActiveStore(TenantContextHolder.getRequiredTenantId(), orgId, false);
    }

    public void requireHeadquartersAppointmentRole(long orgId, String roleCode) {
        requireHeadquartersActiveStore(orgId);
        MemberRolePolicy.requireEmployeeRole(roleCode);
        requireStoreEmployeeRole(orgId, roleCode);
    }

    @Transactional(rollbackFor = Exception.class)
    public Result openExistingFromHeadquarters(long orgId, long userId, String roleCode, Long teamId,
                                               long operatorUserId) {
        requireHeadquartersActiveStore(orgId);
        var user = directory.usersByIds(List.of(userId)).stream().findFirst()
                .orElseThrow(() -> exception(USER_NOT_FOUND));
        return openAccount(orgId, userId, user.name(), user.mobile(), roleCode, teamId, operatorUserId, null, false);
    }

    @Transactional(rollbackFor = Exception.class)
    public Result openFromHeadquarters(long orgId, String name, String mobile, String roleCode, Long teamId,
                                       long operatorUserId) {
        requireActiveStore(TenantContextHolder.getRequiredTenantId(), orgId, false);
        return openAccount(orgId, null, name, mobile, roleCode, teamId, operatorUserId, null, false);
    }

    @Transactional(rollbackFor = Exception.class)
    public Result openNewFromHeadquarters(long orgId, String name, String mobile, String roleCode, Long teamId,
                                          long operatorUserId) {
        requireHeadquartersActiveStore(orgId);
        return openAccount(orgId, null, name, mobile, roleCode, teamId, operatorUserId, null, true);
    }

    @Transactional(rollbackFor = Exception.class)
    public Result open(long orgId, Long requestedUserId, String name, String mobile, String roleCode, Long teamId,
                       long operatorUserId, long operatorPostId) {
        PostSnapshot operator = posts.findActivePost(operatorUserId, operatorPostId).orElseThrow(() -> exception(POST_NOT_USABLE));
        if (operator.orgId() != orgId) throw exception(ORG_SCOPE_FORBIDDEN).setMessage("只能在本门店开通员工账号");
        if (!"store".equals(operator.orgType()) || !List.of("boss", "owner").contains(operator.roleCode())) {
            throw exception(ORG_SCOPE_FORBIDDEN).setMessage("员工账号只能由门店老板或负责人开通");
        }
        return openAccount(orgId, requestedUserId, name, mobile, roleCode, teamId, operatorUserId, operatorPostId, false);
    }

    /**
     * 仅供总部受保护的老板开户入口调用。BOSS 类型账号仍表示历史主联系人；
     * 共同经营者复用个人登录账号，实际权限由当前门店 boss 任职决定。
     */
    @Transactional(rollbackFor = Exception.class)
    public Result openBossFromHeadquarters(long orgId, Long userId, String name, String mobile,
                                           long operatorUserId) {
        requireHeadquartersActiveStore(orgId);
        if (userId != null) {
            var user = directory.usersByIds(List.of(userId)).stream().findFirst()
                    .orElseThrow(() -> exception(USER_NOT_FOUND));
            return openAccount(orgId, userId, user.name(), user.mobile(), "boss", null, operatorUserId, null, false, true);
        }
        return openAccount(orgId, null, name, mobile, "boss", null, operatorUserId, null, true, true);
    }

    public record BossAccount(String userId, String name, String mobile, String loginName,
                              boolean primary, boolean active, boolean userActive) { }

    /** 总部查看本门店所有曾配置过老板身份的账号，包含已停用共同老板。 */
    @Transactional(readOnly = true)
    public List<BossAccount> headquartersBossAccounts(long orgId) {
        requireHeadquartersActiveStore(orgId);
        long tenant = TenantContextHolder.getRequiredTenantId();
        return jdbc.query("""
                SELECT u.id::text,u.nickname,u.mobile,account.login_name,
                    account.account_type='BOSS' AS is_primary,
                    EXISTS(SELECT 1 FROM pf_staff_post p WHERE p.org_id=? AND p.user_id=u.id
                        AND p.role_code='boss' AND p.status='ACTIVE') AS boss_active,
                    u.status=0 AS user_active
                FROM (
                    SELECT DISTINCT a.user_id
                    FROM pf_franchise_account a
                    WHERE a.tenant_id=? AND a.org_id=?
                      AND (a.account_type='BOSS' OR EXISTS(
                        SELECT 1 FROM pf_staff_post p WHERE p.org_id=a.org_id AND p.user_id=a.user_id
                          AND p.role_code='boss'))
                ) owners
                JOIN system_users u ON u.id=owners.user_id AND u.tenant_id=? AND u.deleted=0
                LEFT JOIN LATERAL (
                    SELECT fa.login_name,fa.account_type FROM pf_franchise_account fa
                    WHERE fa.tenant_id=? AND fa.org_id=? AND fa.user_id=u.id
                    ORDER BY (fa.account_type='BOSS') DESC,fa.created_at,fa.account_id LIMIT 1
                ) account ON TRUE
                ORDER BY (account.account_type='BOSS') DESC,u.id
                """, (rs, row) -> new BossAccount(rs.getString(1), rs.getString(2), rs.getString(3),
                rs.getString(4), rs.getBoolean(5), rs.getBoolean(6), rs.getBoolean(7)),
                orgId, tenant, orgId, tenant, tenant, orgId);
    }

    /**
     * 总部停用/恢复共同老板：仅撤销或恢复本门店 boss 任职，不停用个人系统账号，
     * 不影响其在其他组织的任职或本门店其他员工岗位。
     */
    @Transactional(rollbackFor = Exception.class)
    public void setBossStatusFromHeadquarters(long orgId, long userId, boolean active,
                                               String reason, String requestKey, long operatorUserId) {
        if (userId <= 0 || reason == null || reason.isBlank() || reason.length() > 500
                || requestKey == null || requestKey.isBlank() || requestKey.length() > 100) {
            throw new ServiceException(400, "老板账号及操作原因无效");
        }
        long tenant = TenantContextHolder.getRequiredTenantId();
        String action = active ? "boss-enable" : "boss-disable";
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", Object.class,
                tenant + ":" + requestKey);
        var prior = jdbc.queryForList("""
                SELECT org_id,actor_id,action,reason,target_user_id
                FROM pf_org_admin_audit WHERE tenant_id=? AND request_key=?
                """, tenant, requestKey);
        if (!prior.isEmpty()) {
            var old = prior.get(0);
            Object oldTarget = old.get("target_user_id");
            if (((Number) old.get("org_id")).longValue() != orgId
                    || ((Number) old.get("actor_id")).longValue() != operatorUserId
                    || !action.equals(old.get("action")) || !reason.trim().equals(old.get("reason"))
                    || oldTarget == null || ((Number) oldTarget).longValue() != userId) {
                throw new ServiceException(409, "该请求编号已用于其他操作");
            }
            return;
        }

        // 与主联系人交接共用组织级锁，再锁目标用户，串行化同门店老板停用/恢复与交接。
        jdbc.queryForList("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", tenant + ":ops-org:" + orgId);
        staffPosts.lockUserAdvisoryForWrite(userId);
        requireActiveStore(tenant, orgId, true);
        List<String> accountTypes = jdbc.queryForList("""
                SELECT a.account_type FROM pf_franchise_account a
                JOIN system_users u ON u.id=a.user_id AND u.tenant_id=a.tenant_id
                WHERE a.tenant_id=? AND a.org_id=? AND a.user_id=? AND u.deleted=0
                ORDER BY (a.account_type='BOSS') DESC,a.created_at
                FOR UPDATE OF a,u
                """, String.class, tenant, orgId, userId);
        if (accountTypes.isEmpty()) throw new ServiceException(404, "该人员没有本门店老板账号");
        boolean primary = accountTypes.contains("BOSS");
        boolean hasBossHistory = primary || !jdbc.queryForList("""
                SELECT id FROM pf_staff_post WHERE org_id=? AND user_id=? AND role_code='boss' LIMIT 1
                """, Long.class, orgId, userId).isEmpty();
        if (!active && primary) throw new ServiceException(409, "当前主联系人不能直接停用，请先办理老板交接");
        if (!active && !hasBossHistory) throw new ServiceException(404, "该人员不是本门店老板");
        if (!directory.userUsable(userId)) throw exception(STAFF_GLOBAL_RESUME_FORBIDDEN);

        List<Long> activePosts = jdbc.queryForList("""
                SELECT id FROM pf_staff_post WHERE org_id=? AND user_id=? AND role_code='boss'
                  AND status='ACTIVE' ORDER BY id
                """, Long.class, orgId, userId);
        if (active) {
            if (activePosts.isEmpty()) posts.assignPostInOrg(userId, orgId, "boss", null, operatorUserId);
        } else if (!activePosts.isEmpty()) {
            Long otherBosses = jdbc.queryForObject("""
                    SELECT COUNT(DISTINCT user_id) FROM pf_staff_post
                    WHERE org_id=? AND role_code='boss' AND status='ACTIVE' AND user_id<>?
                    """, Long.class, orgId, userId);
            if (otherBosses == null || otherBosses == 0) {
                throw new ServiceException(409, "不能停用加盟商最后一位有效老板");
            }
            // 底层岗位服务再次保护最后一个有效管理岗位，作为第二道并发防线。
            for (Long postId : activePosts) posts.revokePostForHeadquarters(postId, operatorUserId);
        }
        jdbc.update("""
                INSERT INTO pf_org_admin_audit(id,tenant_id,org_id,actor_id,action,reason,request_key,target_user_id)
                VALUES(?,?,?,?,?,?,?,?)
                """, UUID.randomUUID().toString(), tenant, orgId, operatorUserId, action, reason.trim(),
                requestKey, userId);
    }

    private Result openAccount(long orgId, Long requestedUserId, String name, String mobile, String roleCode,
                               Long teamId, long operatorUserId, Long operatorPostId, boolean createNew) {
        return openAccount(orgId, requestedUserId, name, mobile, roleCode, teamId, operatorUserId,
                operatorPostId, createNew, false);
    }

    private Result openAccount(long orgId, Long requestedUserId, String name, String mobile, String roleCode,
                               Long teamId, long operatorUserId, Long operatorPostId, boolean createNew,
                               boolean headquartersBoss) {
        if (headquartersBoss) {
            if (operatorPostId != null || !"boss".equals(roleCode) || teamId != null) {
                throw new ServiceException(403, "仅总部可开通门店老板账号");
            }
        } else {
            MemberRolePolicy.requireEmployeeRole(roleCode);
        }
        validateMobile(mobile);
        var person = naming.person(name);
        long tenant = TenantContextHolder.getRequiredTenantId();
        units.lockOrgKeyForOnboard("franchise-mobile:" + tenant + ":" + mobile);
        // 同租户所有门店共用短登录名空间；连带数字姓名与重名序号也必须串行分配。
        units.lockOrgKeyForOnboard("franchise-staff-login:" + tenant);
        if (operatorPostId != null) posts.revalidateActivePost(operatorUserId, operatorPostId);
        Long userId = requestedUserId == null ? directory.userIdByMobile(mobile) : requestedUserId;
        if (createNew && userId != null) {
            throw exception(USER_MOBILE_EXISTS).setMessage("该手机号已有人员，请切换到选择已有人员");
        }
        if (operatorPostId == null) {
            lockHeadquartersEnrollment(tenant, orgId, roleCode, teamId, userId, operatorUserId, headquartersBoss);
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
                                            long operatorUserId, boolean headquartersBoss) {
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
        // 老板岗位不进入普通员工选项；独立总部入口仍检查门店模板和启用角色。
        MemberRole role = headquartersBoss ? null : requireStoreEmployeeRole(orgId, roleCode);
        if (headquartersBoss && orgs.listPostTemplates(orgId).stream().noneMatch(t -> "boss".equals(t.getRoleCode()))) {
            throw new ServiceException(400, "该门店未配置老板岗位");
        }
        if (!directory.lockEnabledRoleForAssignment(roleCode)) {
            throw exception(ROLE_NOT_CONFIGURED).setMessage("所选员工岗位对应的角色未启用");
        }
        if (teamId != null) {
            List<String> lines = jdbc.queryForList("SELECT t.line " + ACTIVE_TEAMS
                    + " AND t.dept_id=? FOR SHARE OF t,d", String.class, tenant, orgId, teamId);
            if (lines.isEmpty()) throw exception(TEAM_NOT_IN_ORG);
            if (!MemberRolePolicy.allowsTeamLine(role.line(), lines.get(0))) throw exception(POST_TEAM_LINE_MISMATCH);
        }
    }

    private MemberRole requireStoreEmployeeRole(long orgId, String roleCode) {
        return storeEmployeeRoles(orgId).stream().filter(role -> role.roleCode().equals(roleCode)).findFirst()
                .orElseThrow(() -> new ServiceException(400, "所选员工岗位未在门店配置或已停用"));
    }

    private List<MemberRole> storeEmployeeRoles(long orgId) {
        var names = new HashMap<String, String>();
        jdbc.query("""
                SELECT code,name FROM system_role
                WHERE tenant_id=? AND deleted=0 AND status=0
                ORDER BY id
                """, row -> {
            names.putIfAbsent(row.getString(1), row.getString(2));
        }, TenantContextHolder.getRequiredTenantId());
        return orgs.listPostTemplates(orgId).stream()
                .filter(template -> MemberRolePolicy.isEmployeeRole(template.getRoleCode()))
                .filter(template -> names.containsKey(template.getRoleCode()))
                .map(template -> new MemberRole(template.getRoleCode(), template.getLine(),
                        Boolean.TRUE.equals(template.getLead()), names.get(template.getRoleCode())))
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
