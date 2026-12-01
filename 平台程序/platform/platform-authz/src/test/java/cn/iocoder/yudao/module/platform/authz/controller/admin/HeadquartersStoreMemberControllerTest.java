package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.enums.UserTypeEnum;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.module.platform.authz.service.OrgDirectoryService;
import cn.iocoder.yudao.module.platform.authz.service.StaffAccountOnboardService;
import cn.iocoder.yudao.module.platform.org.DepartureHandoverService;
import cn.iocoder.yudao.module.system.dal.dataobject.user.AdminUserDO;
import cn.iocoder.yudao.module.system.service.user.AdminUserService;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class HeadquartersStoreMemberControllerTest {
    @Configuration
    @EnableMethodSecurity
    static class Security { }

    public static final class PermissionCheck {
        boolean canOnboard;
        boolean canQueryUsers;
        boolean superAdmin;

        public boolean hasPermission(String code) {
            return canOnboard && "platform:org:onboard".equals(code)
                    || canQueryUsers && "system:user:query".equals(code);
        }

        public boolean hasRole(String code) {
            return superAdmin && "super_admin".equals(code);
        }
    }

    @AfterEach
    void clearSecurity() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void bothRoutesRequirePermissionAndSuperAdminAndOpeningUsesAuthenticatedActor() {
        var access = new PermissionCheck();
        var service = mock(StaffAccountOnboardService.class);
        var handover = mock(DepartureHandoverService.class);
        var actor = new LoginUser();
        actor.setId(99L);
        actor.setUserType(UserTypeEnum.ADMIN.getValue());
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(actor, null, List.of()));

        new ApplicationContextRunner().withUserConfiguration(Security.class, HeadquartersStoreMemberController.class)
                .withBean("ss", PermissionCheck.class, () -> access)
                .withInitializer(ctx -> {
                    ctx.getBeanFactory().registerSingleton("staffAccountOnboardService", service);
                    ctx.getBeanFactory().registerSingleton("departureHandoverService", handover);
                })
                .run(ctx -> {
                    var controller = ctx.getBean(HeadquartersStoreMemberController.class);
                    var request = new HeadquartersStoreMemberController.MemberRequest(
                            null, null, "张三", "13900100000", "sales", 37L);
                    var bossRequest = new HeadquartersStoreMemberController.BossRequest(null, "新老板", "13900100001");
                    var bossStatus = new HeadquartersStoreMemberController.BossStatusRequest(false, "老板离开", "status-key");
                    access.canOnboard = true;
                    assertThatThrownBy(() -> controller.bossAccounts(12)).isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.bossStatus(12, 14, bossStatus)).isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.openBoss(12, bossRequest, new MockHttpServletResponse()))
                            .isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.options(12)).isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.open(12, request, new MockHttpServletResponse()))
                            .isInstanceOf(AccessDeniedException.class);
                    access.canOnboard = false;
                    access.superAdmin = true;
                    assertThatThrownBy(() -> controller.bossAccounts(12)).isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.bossStatus(12, 14, bossStatus)).isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.openBoss(12, bossRequest, new MockHttpServletResponse()))
                            .isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.options(12)).isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.open(12, request, new MockHttpServletResponse()))
                            .isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.adjust(12, 37,
                            new HeadquartersStoreMemberController.AppointmentRequest("sales", null)))
                            .isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.revoke(12, 37)).isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.handover(12,
                            new HeadquartersStoreMemberController.HandoverRequest(37L, Map.of())))
                            .isInstanceOf(AccessDeniedException.class);
                    verifyNoInteractions(service, handover);

                    access.canOnboard = true;
                    when(service.headquartersMemberOptions(12)).thenReturn(new StaffAccountOnboardService.MemberOptions(
                            List.of(new StaffAccountOnboardService.MemberRole("sales", "sales", false, "业务员")),
                            List.of(new StaffAccountOnboardService.MemberTeam("37", "12", "业务部", "sales"))));
                    when(service.openFromHeadquarters(12, "张三", "13900100000", "sales", 37L, 99))
                            .thenReturn(new StaffAccountOnboardService.Result(10, 11, "张三", "13900100000",
                                    true, "sales", 37L, "业务部", "", "test", "门店", "zhangsan",
                                    List.of("zhangsan"), "SyntheticPassword", false, "业务员", "门店"));

                    var mvc = MockMvcBuilders.standaloneSetup(controller).build();
                    mvc.perform(get("/platform/org/directory/12/member-options"))
                            .andExpect(status().isOk())
                            .andExpect(jsonPath("$.data.roles[0].roleCode").value("sales"))
                            .andExpect(jsonPath("$.data.teams[0].deptId").value("37"));
                    mvc.perform(post("/platform/org/directory/12/member-accounts")
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content("""
                                            {"name":"张三","mobile":"13900100000","roleCode":"sales","teamId":"37"}
                                            """))
                            .andExpect(status().isOk())
                            .andExpect(header().string("Cache-Control", "private, no-store"))
                            .andExpect(jsonPath("$.data.initialPassword").value("SyntheticPassword"));
                    verify(service).openFromHeadquarters(12, "张三", "13900100000", "sales", 37L, 99);

                    when(service.openBossFromHeadquarters(12, null, "新老板", "13900100001", 99))
                            .thenReturn(new StaffAccountOnboardService.Result(13, 14, "新老板", "13900100001",
                                    true, "boss", null, null, "", "boss-test", "门店", "xinlaoban",
                                    List.of("xinlaoban"), "SyntheticPassword", false, "老板", "门店"));
                    when(service.headquartersBossAccounts(12)).thenReturn(List.of(
                            new StaffAccountOnboardService.BossAccount("14", "新老板", "13900100001",
                                    "xinlaoban", false, true, true)));
                    mvc.perform(get("/platform/org/directory/12/boss-accounts"))
                            .andExpect(status().isOk())
                            .andExpect(jsonPath("$.data[0].primary").value(false));
                    mvc.perform(put("/platform/org/directory/12/boss-accounts/14/status")
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content("""
                                            {"active":false,"reason":"老板离开","requestKey":"status-key"}
                                            """))
                            .andExpect(status().isOk())
                            .andExpect(jsonPath("$.data").value(true));
                    verify(service).setBossStatusFromHeadquarters(12, 14, false, "老板离开", "status-key", 99);

                    mvc.perform(post("/platform/org/directory/12/boss-accounts")
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content("""
                                            {"name":"新老板","mobile":"13900100001"}
                                            """))
                            .andExpect(status().isOk())
                            .andExpect(header().string("Cache-Control", "private, no-store"))
                            .andExpect(jsonPath("$.data.roleCode").value("boss"));
                    verify(service).openBossFromHeadquarters(12, null, "新老板", "13900100001", 99);
                });
    }

    @Test
    void exposesScopedMemberSearchAndAppointmentQueries() throws Exception {
        var actor = new LoginUser();
        actor.setId(99L);
        actor.setUserType(UserTypeEnum.ADMIN.getValue());
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(actor, null, List.of()));
        var service = mock(StaffAccountOnboardService.class);
        var handover = mock(DepartureHandoverService.class);
        var controller = new HeadquartersStoreMemberController(service, handover);
        when(service.headquartersMemberCandidates(12, "测试人员", 99)).thenReturn(
                List.of(new StaffAccountOnboardService.MemberCandidate("37", "测试人员", "13900100000", "test")));
        when(service.headquartersMemberAppointments(12, 37)).thenReturn(
                List.of(new StaffAccountOnboardService.MemberAppointment("39", "37", "sales", "业务员", null, null, true)));
        var mvc = MockMvcBuilders.standaloneSetup(controller).build();
        mvc.perform(get("/platform/org/directory/12/member-candidates").param("keyword", "测试人员"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "private, no-store"))
                .andExpect(jsonPath("$.data[0].userId").value("37"));
        mvc.perform(get("/platform/org/directory/12/member-appointments").param("userId", "37"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].roleName").value("业务员"));
        mvc.perform(post("/platform/org/directory/12/member-accounts").contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"userId":"37","roleCode":"sales","teamId":"40"}
                                """))
                .andExpect(status().isOk());
        mvc.perform(post("/platform/org/directory/12/member-accounts").contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"createNew":true,"name":"新成员","mobile":"13900100000","roleCode":"sales"}
                                """))
                .andExpect(status().isOk());
        mvc.perform(put("/platform/org/directory/12/member-appointments/39").contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"roleCode":"finance","teamId":"38"}
                                """))
                .andExpect(status().isOk());
        mvc.perform(delete("/platform/org/directory/12/member-appointments/39")).andExpect(status().isOk());
        when(handover.preview(12, 37)).thenReturn(List.of(
                new DepartureHandoverService.HandoverItem("franchise-crm", "客户", 3, 0, "PENDING_UNASSIGNED")));
        when(handover.receiverRoleCodesByDomain()).thenReturn(Map.of("franchise-crm", Set.of("sales", "sales-lead")));
        when(service.headquartersHandoverCandidates(12, 37)).thenReturn(List.of(
                new StaffAccountOnboardService.HandoverCandidate("44", "工程员工", "engineer", "工程人员", null, null),
                new StaffAccountOnboardService.HandoverCandidate("113", "客户接收人", "sales-lead", "当前角色名称", "71", "甲组"),
                new StaffAccountOnboardService.HandoverCandidate("113", "客户接收人", "sales", "另一个业务岗位", "72", "乙组")));
        mvc.perform(get("/platform/org/directory/12/member-handover-preview").param("userId", "37"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.candidatesByDomain['franchise-crm'].length()").value(1))
                .andExpect(jsonPath("$.data.candidatesByDomain['franchise-crm'][0].userId").value("113"))
                .andExpect(jsonPath("$.data.candidatesByDomain['franchise-crm'][0].roleName").value("当前角色名称"))
                .andExpect(jsonPath("$.data.candidatesByDomain['franchise-crm'][0].teamName").value("甲组"));
        mvc.perform(post("/platform/org/directory/12/member-handover").contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"fromUserId":"37","receivers":{"franchise-crm":"113"}}
                                """))
                .andExpect(status().isOk());

        verify(service).openExistingFromHeadquarters(12, 37, "sales", 40L, 99);
        verify(service).openNewFromHeadquarters(12, "新成员", "13900100000", "sales", null, 99);
        verify(service).requireHeadquartersAppointmentRole(12, "finance");
        verify(handover).adjustPostInOrg(12, 39, "finance", 38L, 99);
        verify(handover).revokePostInOrg(12, 39, 99);
        verify(handover).preview(12, 37);
        verify(handover).handoverActiveStore(12, 37, Map.of("franchise-crm", 113L), 99);
    }

    @Test
    void crossOrganizationSummaryRequiresBothPermissionsAndAnAccountVisibleToTheCaller() {
        var access = new PermissionCheck();
        var users = mock(AdminUserService.class);
        var directory = mock(OrgDirectoryService.class);
        new ApplicationContextRunner().withUserConfiguration(Security.class, OrgDirectoryController.class)
                .withBean("ss", PermissionCheck.class, () -> access)
                .withInitializer(ctx -> {
                    ctx.getBeanFactory().registerSingleton("service", directory);
                    ctx.getBeanFactory().registerSingleton("users", users);
                })
                .run(ctx -> {
                    var controller = ctx.getBean(OrgDirectoryController.class);
                    access.canOnboard = true;
                    assertThatThrownBy(() -> controller.userAssignments(37)).isInstanceOf(AccessDeniedException.class);
                    access.canOnboard = false;
                    access.canQueryUsers = true;
                    assertThatThrownBy(() -> controller.userAssignments(37)).isInstanceOf(AccessDeniedException.class);
                    access.canOnboard = true;
                    assertThat(controller.userAssignments(37).getData()).isEmpty();
                    verifyNoInteractions(directory);

                    var assignment = new OrgDirectoryService.UserAssignment("39", "12", "测试门店",
                            "store", "sales", "业务员", null);
                    when(users.getUser(37L)).thenReturn(new AdminUserDO().setId(37L));
                    when(directory.userAssignments(37)).thenReturn(List.of(assignment));
                    assertThat(controller.userAssignments(37).getData()).containsExactly(assignment);
                });
    }

    @Test
    void credentialsAreExcludedFromAccessLogging() throws NoSuchMethodException {
        var settings = HeadquartersStoreMemberController.class.getMethod("open", long.class,
                        HeadquartersStoreMemberController.MemberRequest.class, HttpServletResponse.class)
                .getAnnotation(ApiAccessLog.class);
        assertThat(settings.requestEnable()).isFalse();
        assertThat(settings.responseEnable()).isFalse();
        var bossSettings = HeadquartersStoreMemberController.class.getMethod("openBoss", long.class,
                        HeadquartersStoreMemberController.BossRequest.class, HttpServletResponse.class)
                .getAnnotation(ApiAccessLog.class);
        assertThat(bossSettings.requestEnable()).isFalse();
        assertThat(bossSettings.responseEnable()).isFalse();
    }
}
