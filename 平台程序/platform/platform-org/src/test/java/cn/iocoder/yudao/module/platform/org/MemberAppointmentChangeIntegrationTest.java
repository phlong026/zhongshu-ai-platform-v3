package cn.iocoder.yudao.module.platform.org;

import cn.iocoder.yudao.framework.common.exception.ErrorCode;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.platform.org.dal.StaffPostDO;
import cn.iocoder.yudao.module.platform.test.PlatformPgIntegrationTest;
import jakarta.annotation.Resource;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;

import static cn.iocoder.yudao.module.platform.org.enums.PlatformOrgErrorCodes.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Import({OrgServiceImpl.class, StaffPostServiceImpl.class, DepartureHandoverService.class,
        MemberAppointmentChangeIntegrationTest.Config.class})
class MemberAppointmentChangeIntegrationTest extends PlatformPgIntegrationTest {

    private static final AtomicLong IDS = new AtomicLong(System.nanoTime() % 1_000_000_000L);
    private static final long OPERATOR = 99L;
    private static final String EMPLOYEE = "appointment-employee";
    private static final String LEAD = "appointment-lead";

    @TestConfiguration
    static class Config {
        @Bean FakeSystemDirectory directory() { return new FakeSystemDirectory(); }
        @Bean WalletRevocations walletRevocations() { return new WalletRevocations(); }
        @Bean WorkPort crmPort() { return new WorkPort("franchise-crm"); }
        @Bean WorkPort commissionPort() { return new WorkPort("franchise-commission"); }
        @Bean WorkPort engineeringPort() { return new WorkPort("franchise-engineering"); }
        @Bean WorkPort financePort() { return new WorkPort("franchise-finance"); }
    }

    static class WalletRevocations implements WalletSessionRevocation {
        final List<List<Long>> orgs = new ArrayList<>();

        @Override public void revokeForUserOrgs(long userId, List<Long> orgIds) {
            orgs.add(List.copyOf(orgIds));
        }

        @Override public void revokeForOrg(long orgId) { }
    }

    static class WorkPort implements DepartureHandoverPort {
        private final String domain;
        long inFlight;
        boolean disconnected;

        WorkPort(String domain) { this.domain = domain; }

        @Override public String domain() { return disconnected ? "disconnected-" + domain : domain; }
        @Override public String label() { return domain; }
        @Override public long scanInFlight(long fromUserId, long orgId) { return inFlight; }
        @Override public void validateReceiver(long toUserId, long orgId) { }
        @Override public int bulkTransfer(long fromUserId, long toUserId, long orgId, long operatorUserId) {
            throw new UnsupportedOperationException("单岗变更不转移业务责任");
        }
    }

    @Resource private OrgService orgService;
    @Resource private StaffPostService staffPosts;
    @Resource private DepartureHandoverService handover;
    @Resource private FakeSystemDirectory directory;
    @Resource private JdbcTemplate jdbc;
    @Resource private WorkPort crmPort;
    @Resource private WorkPort financePort;
    @Resource private WalletRevocations walletRevocations;

    private long orgId;
    private long otherOrgId;
    private long userId;
    private long originalPost;

    @BeforeEach
    void createAppointments() {
        jdbc.update("INSERT INTO pf_org_type(code, domain, name) VALUES ('store','test','门店') ON CONFLICT DO NOTHING");
        jdbc.update("""
                INSERT INTO pf_post_template(role_code, domain, org_types, line, lead)
                VALUES (?, 'test', 'store', 'sales', false),
                       (?, 'test', 'store', 'sales', true),
                       ('boss', 'test', 'store', 'management', true),
                       ('owner', 'test', 'store', 'management', true)
                ON CONFLICT DO NOTHING
                """, EMPLOYEE, LEAD);
        directory.roleIdsByCode.put(EMPLOYEE, 501L);
        directory.roleIdsByCode.put(LEAD, 502L);
        directory.roleIdsByCode.put("boss", 503L);
        directory.roleIdsByCode.put("owner", 504L);
        directory.rolePermissions.clear();
        orgId = orgService.createOrg("store", "任职门店" + IDS.incrementAndGet(), null);
        otherOrgId = orgService.createOrg("store", "其他门店" + IDS.incrementAndGet(), null);
        userId = IDS.incrementAndGet();
        directory.users.add(userId);
        directory.userRoles.put(userId, Set.of(900L));
        originalPost = staffPosts.assignPost(userId, orgId, EMPLOYEE, null, OPERATOR);
        crmPort.inFlight = 0;
        walletRevocations.orgs.clear();
    }

    @Test
    void handoverCannotRevokeCurrentAppointmentsWhenABusinessDomainStopsReporting() {
        assertThat(handover.preview(orgId, userId)).hasSize(4);
        financePort.disconnected = true;
        try {
            expectCode(() -> handover.handoverActiveStore(orgId, userId, Map.of(), OPERATOR),
                    STAFF_HANDOVER_UNCONFIRMED);
            assertThat(onlyCurrentPost().getId()).isEqualTo(originalPost);
            assertThat(walletRevocations.orgs).isEmpty();
        } finally {
            financePort.disconnected = false;
        }
    }

    @Test
    void adjustsThenRevokesOnlySelectedOrganizationAndSynchronizesRoles() {
        long otherPost = staffPosts.assignPost(userId, otherOrgId, EMPLOYEE, null, OPERATOR);

        handover.adjustPostInOrg(orgId, originalPost, LEAD, null, OPERATOR);

        StaffPostDO replacement = onlyCurrentPost();
        assertThat(replacement.getId()).isNotEqualTo(originalPost);
        assertThat(replacement.getRoleCode()).isEqualTo(LEAD);
        assertThat(postStatus(originalPost)).isEqualTo(StaffPostDO.STATUS_REVOKED);
        assertThat(directory.userRoleIds(userId)).containsExactlyInAnyOrder(501L, 502L, 900L);

        handover.revokePostInOrg(orgId, replacement.getId(), OPERATOR);

        assertThat(staffPosts.listActivePosts(userId)).extracting(StaffPostDO::getId).containsExactly(otherPost);
        assertThat(directory.userRoleIds(userId)).containsExactlyInAnyOrder(501L, 900L);
        assertThat(walletRevocations.orgs).containsExactly(List.of(orgId), List.of(orgId));
    }

    @Test
    void changesAndClearsTeamAndLeavesUnchangedAppointmentInPlace() {
        long teamId = orgService.createTeam(orgId, null, "业务团队", "sales");
        handover.adjustPostInOrg(orgId, originalPost, EMPLOYEE, teamId, OPERATOR);
        StaffPostDO inTeam = onlyCurrentPost();
        assertThat(inTeam.getTeamId()).isEqualTo(teamId);
        assertThat(postStatus(originalPost)).isEqualTo(StaffPostDO.STATUS_REVOKED);

        handover.adjustPostInOrg(orgId, inTeam.getId(), EMPLOYEE, teamId, OPERATOR);
        assertThat(onlyCurrentPost().getId()).isEqualTo(inTeam.getId());
        assertThat(walletRevocations.orgs).containsExactly(List.of(orgId));

        handover.adjustPostInOrg(orgId, inTeam.getId(), EMPLOYEE, null, OPERATOR);
        assertThat(onlyCurrentPost().getTeamId()).isNull();
        assertThat(postStatus(inTeam.getId())).isEqualTo(StaffPostDO.STATUS_REVOKED);
    }

    @Test
    void rejectsForeignAndProtectedAppointmentsAndClosedOrganizations() {
        expectCode(() -> handover.revokePostInOrg(otherOrgId, originalPost, OPERATOR), POST_NOT_FOUND);
        expectCode(() -> handover.adjustPostInOrg(otherOrgId, originalPost, LEAD, null, OPERATOR), POST_NOT_FOUND);
        for (String reserved : List.of("boss", "owner")) {
            long reservedPost = staffPosts.assignPost(userId, orgId, reserved, null, OPERATOR);
            expectCode(() -> handover.revokePostInOrg(orgId, reservedPost, OPERATOR), STAFF_RESERVED_ROLE);
            expectCode(() -> handover.adjustPostInOrg(orgId, reservedPost, LEAD, null, OPERATOR), STAFF_RESERVED_ROLE);
            expectCode(() -> handover.adjustPostInOrg(orgId, originalPost, reserved, null, OPERATOR), STAFF_RESERVED_ROLE);
            assertThat(postStatus(reservedPost)).isEqualTo(StaffPostDO.STATUS_ACTIVE);
        }
        orgService.setOrgActive(orgId, false);
        expectCode(() -> handover.adjustPostInOrg(orgId, originalPost, LEAD, null, OPERATOR), ORG_DISABLED);
        expectCode(() -> handover.revokePostInOrg(orgId, originalPost, OPERATOR), ORG_DISABLED);
        assertThat(postStatus(originalPost)).isEqualTo(StaffPostDO.STATUS_ACTIVE);
    }

    @Test
    void workAndAssignmentFailuresLeaveOriginalAppointmentActive() {
        crmPort.inFlight = 1;
        expectCode(() -> handover.revokePostInOrg(orgId, originalPost, OPERATOR), STAFF_HANDOVER_REQUIRED);
        expectCode(() -> handover.adjustPostInOrg(orgId, originalPost, LEAD, null, OPERATOR), STAFF_HANDOVER_REQUIRED);
        crmPort.inFlight = 0;

        long foreignTeam = orgService.createTeam(otherOrgId, null, "其他门店团队", "sales");
        expectCode(() -> handover.adjustPostInOrg(orgId, originalPost, LEAD, foreignTeam, OPERATOR), TEAM_NOT_IN_ORG);
        long engineeringTeam = orgService.createTeam(orgId, null, "工程团队", "engineering");
        expectCode(() -> handover.adjustPostInOrg(orgId, originalPost, LEAD, engineeringTeam, OPERATOR),
                POST_TEAM_LINE_MISMATCH);
        directory.roleIdsByCode.remove(LEAD);
        expectCode(() -> handover.adjustPostInOrg(orgId, originalPost, LEAD, null, OPERATOR), ROLE_NOT_CONFIGURED);
        directory.roleIdsByCode.put(LEAD, 502L);
        staffPosts.assignPost(userId, orgId, LEAD, null, OPERATOR);
        expectCode(() -> handover.adjustPostInOrg(orgId, originalPost, LEAD, null, OPERATOR), POST_ALREADY_ACTIVE);

        assertThat(postStatus(originalPost)).isEqualTo(StaffPostDO.STATUS_ACTIVE);
        assertThat(walletRevocations.orgs).isEmpty();
    }

    @Test
    void cannotReplaceLastManagerWithAnOrdinaryRole() {
        directory.rolePermissions.put(EMPLOYEE, Set.of("platform:org:manage"));
        expectCode(() -> handover.adjustPostInOrg(orgId, originalPost, LEAD, null, OPERATOR), STAFF_LAST_MANAGER);
        assertThat(postStatus(originalPost)).isEqualTo(StaffPostDO.STATUS_ACTIVE);

        directory.rolePermissions.put(LEAD, Set.of("platform:org:manage"));
        handover.adjustPostInOrg(orgId, originalPost, LEAD, null, OPERATOR);
        assertThat(onlyCurrentPost().getRoleCode()).isEqualTo(LEAD);
    }

    @Test
    void headquartersHandoverRechecksStoreStatusAfterPreview() {
        assertThat(handover.preview(orgId, userId)).hasSize(4);
        orgService.setOrgActive(orgId, false);

        expectCode(() -> handover.handoverActiveStore(orgId, userId, Map.of(), OPERATOR), ORG_DISABLED);

        assertThat(postStatus(originalPost)).isEqualTo(StaffPostDO.STATUS_ACTIVE);
        assertThat(walletRevocations.orgs).isEmpty();
    }

    @Test
    void headquartersHandoverRevokesOnlySelectedStoreAndRejectsAStaleMember() {
        long otherPost = staffPosts.assignPost(userId, otherOrgId, EMPLOYEE, null, OPERATOR);

        var result = handover.handoverActiveStore(orgId, userId, Map.of(), OPERATOR);
        assertThat(result.revokedPostIds()).containsExactly(originalPost);
        assertThat(staffPosts.listActivePosts(userId)).extracting(StaffPostDO::getId).containsExactly(otherPost);
        assertThat(walletRevocations.orgs).containsExactly(List.of(orgId));

        crmPort.inFlight = 1; // 存量补交接由原入口承接，当前成员入口必须仍有此组织的任职。
        expectCode(() -> handover.handoverActiveStore(orgId, userId, Map.of(), OPERATOR), HANDOVER_SOURCE_NO_POST);
        assertThat(staffPosts.listActivePosts(userId)).extracting(StaffPostDO::getId).containsExactly(otherPost);
    }

    @Test
    void headquartersHandoverKeepsProtectedManagementAppointments() {
        long ownerPost = staffPosts.assignPost(userId, orgId, "owner", null, OPERATOR);

        expectCode(() -> handover.handoverActiveStore(orgId, userId, Map.of(), OPERATOR), STAFF_RESERVED_ROLE);

        assertThat(postStatus(originalPost)).isEqualTo(StaffPostDO.STATUS_ACTIVE);
        assertThat(postStatus(ownerPost)).isEqualTo(StaffPostDO.STATUS_ACTIVE);
        assertThat(walletRevocations.orgs).isEmpty();
    }

    private StaffPostDO onlyCurrentPost() {
        return staffPosts.listActivePosts(userId).stream().filter(post -> post.getOrgId() == orgId)
                .findFirst().orElseThrow();
    }

    private String postStatus(long postId) {
        return jdbc.queryForObject("SELECT status FROM pf_staff_post WHERE id = ?", String.class, postId);
    }

    private static void expectCode(ThrowingCallable call, ErrorCode error) {
        assertThatThrownBy(call).isInstanceOfSatisfying(ServiceException.class,
                ex -> assertThat(ex.getCode()).isEqualTo(error.getCode()));
    }
}
