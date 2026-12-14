package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.common.enums.UserTypeEnum;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.org.dal.StaffPostDO;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;
import java.util.Optional;
import java.util.Set;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.platform.authz.enums.PlatformAuthzErrorCodes.POST_REQUIRED;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.not;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@ExtendWith(MockitoExtension.class)
class MyPostControllerTest {

    private static final PostSnapshot SALES = new PostSnapshot(11L, 7L, 100L, "store", "sales", null, false, Set.of());

    @Mock private StaffPostService staffPostService;
    @Mock private CurrentPost currentPost;
    @Mock private SystemDirectory systemDirectory;
    @InjectMocks private MyPostController controller;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        TenantContextHolder.setTenantId(42L);
        mvc = MockMvcBuilders.standaloneSetup(controller).build();
        LoginUser user = new LoginUser();
        user.setId(7L);
        user.setUserType(UserTypeEnum.ADMIN.getValue());
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(user, null, List.of()));
    }

    @AfterEach
    void tearDown() {
        TenantContextHolder.clear();
        SecurityContextHolder.clearContext();
    }

    @Test
    void mineIncludesOrganizationNameAndOmitsPostsRevokedDuringListing() throws Exception {
        when(staffPostService.listActivePosts(7L)).thenReturn(List.of(
                new StaffPostDO().setId(11L), new StaffPostDO().setId(12L)));
        when(staffPostService.findActivePost(7L, 11L)).thenReturn(Optional.of(SALES));
        when(staffPostService.findActivePost(7L, 12L)).thenReturn(Optional.empty());
        lenient().when(systemDirectory.deptName(100L)).thenReturn("测试门店");

        mvc.perform(get("/platform/posts/mine"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data", hasSize(1)))
                .andExpect(jsonPath("$.data[0].orgName").value("测试门店"))
                .andExpect(jsonPath("$.data[0].tenantId").value(42))
                .andExpect(jsonPath("$.data[0].postId").value(11));
    }

    @Test
    void miniEngineeringActionsAreCheckedPerPostAndDoNotChangeWebCapabilities() throws Exception {
        var engineer = new PostSnapshot(11L, 7L, 100L, "store", "engineer", null, false, Set.of());
        var finance = new PostSnapshot(12L, 7L, 100L, "store", "finance", null, false, Set.of());
        when(staffPostService.listActivePosts(7L)).thenReturn(List.of(
                new StaffPostDO().setId(11L), new StaffPostDO().setId(12L)));
        when(staffPostService.findActivePost(7L, 11L)).thenReturn(Optional.of(engineer));
        when(staffPostService.findActivePost(7L, 12L)).thenReturn(Optional.of(finance));
        when(systemDirectory.roleHasPermission(anyString(), anyString())).thenAnswer(call -> {
            String role = call.getArgument(0), permission = call.getArgument(1);
            return "engineer".equals(role) ? "franchise:engineering:write".equals(permission)
                    : Set.of("franchise:engineering:query", "franchise:engineering:terms",
                            "franchise:fin:register").contains(permission);
        });

        mvc.perform(get("/platform/posts/mine"))
                .andExpect(jsonPath("$.data[0].permissions", containsInAnyOrder("franchise:engineering:write")))
                .andExpect(jsonPath("$.data[1].permissions", containsInAnyOrder("franchise:engineering:query",
                        "franchise:engineering:terms", "franchise:fin:register")));
        when(currentPost.require()).thenReturn(finance);
        mvc.perform(get("/platform/posts/current-context"))
                .andExpect(jsonPath("$.data.post.permissions", containsInAnyOrder("franchise:engineering:query",
                        "franchise:engineering:terms", "franchise:fin:register")))
                .andExpect(jsonPath("$.data.permissions", hasSize(0)));
    }

    @ParameterizedTest
    @CsvSource({"finance", "finance-lead"})
    void ledgerRegistrationTracksGrantAndRevocationOnTheNextPostRefresh(String role) throws Exception {
        var post = new PostSnapshot(12L, 7L, 100L, "store", role, null, false, Set.of());
        String register = "franchise:fin:register";
        when(staffPostService.listActivePosts(7L)).thenReturn(List.of(new StaffPostDO().setId(12L)));
        when(staffPostService.findActivePost(7L, 12L)).thenReturn(Optional.of(post));
        when(currentPost.require()).thenReturn(post);
        var granted = new java.util.HashSet<>(Set.of(register, "franchise:fin:query"));
        when(systemDirectory.roleHasPermission(anyString(), anyString())).thenAnswer(call ->
                role.equals(call.getArgument(0)) && granted.contains(call.getArgument(1)));

        mvc.perform(get("/platform/posts/mine"))
                .andExpect(jsonPath("$.data[0].permissions", hasItem(register)));
        mvc.perform(get("/platform/posts/current-context"))
                .andExpect(jsonPath("$.data.post.permissions", hasItem(register)))
                .andExpect(jsonPath("$.data.permissions", not(hasItem(register))));

        granted.remove(register);
        mvc.perform(get("/platform/posts/mine"))
                .andExpect(jsonPath("$.data[0].permissions", not(hasItem(register))));
        mvc.perform(get("/platform/posts/current-context"))
                .andExpect(jsonPath("$.data.post.permissions", not(hasItem(register))))
                .andExpect(jsonPath("$.data.permissions", hasItem("franchise:fin:query")));
    }

    @ParameterizedTest
    @CsvSource({
            "store, finance-lead, franchise:fin:payment-void",
            "store, sales, franchise:commission:submit",
            "headquarters, sales-lead, franchise:commission:submit"
    })
    void miniActionsRespectIndividualGrantsWithoutAddingWebWriteAccess(
            String orgType, String role, String permission) throws Exception {
        var post = new PostSnapshot(12L, 7L, 100L, orgType, role, null, false, Set.of());
        when(staffPostService.listActivePosts(7L)).thenReturn(List.of(new StaffPostDO().setId(12L)));
        when(staffPostService.findActivePost(7L, 12L)).thenReturn(Optional.of(post));
        when(currentPost.require()).thenReturn(post);
        when(systemDirectory.roleHasPermission(anyString(), anyString())).thenAnswer(call ->
                role.equals(call.getArgument(0)) && permission.equals(call.getArgument(1)));

        var allowed = "headquarters".equals(orgType)
                ? new String[]{"franchise:store-map:read-all", permission} : new String[]{permission};
        mvc.perform(get("/platform/posts/mine"))
                .andExpect(jsonPath("$.data[0].permissions", containsInAnyOrder(allowed)));
        mvc.perform(get("/platform/posts/current-context"))
                .andExpect(jsonPath("$.data.post.permissions", containsInAnyOrder(allowed)))
                .andExpect(jsonPath("$.data.permissions", not(hasItem(permission))));
    }

    @Test
    void currentContextUsesOnlySelectedRolesOrganizationCapabilities() throws Exception {
        lenient().when(currentPost.require()).thenReturn(SALES);
        lenient().when(systemDirectory.deptName(100L)).thenReturn("测试门店");
        lenient().when(systemDirectory.roleHasPermission("sales", "platform:org:query")).thenReturn(true);
        // 即使该账号兼老板，也不能把未选中的老板权限并入当前业务员会话。
        lenient().when(systemDirectory.roleHasPermission("boss", "platform:org:manage")).thenReturn(true);

        mvc.perform(get("/platform/posts/current-context").header("X-Post-Id", "11"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.post.postId").value(11))
                .andExpect(jsonPath("$.data.post.tenantId").value(42))
                .andExpect(jsonPath("$.data.post.orgName").value("测试门店"))
                .andExpect(jsonPath("$.data.permissions", hasSize(1)))
                .andExpect(jsonPath("$.data.permissions[0]").value("platform:org:query"));
    }

    @Test
    void currentContextRejectsMissingOrUnusableWorkIdentity() {
        lenient().when(currentPost.require()).thenThrow(exception(POST_REQUIRED));

        assertThatThrownBy(() -> mvc.perform(get("/platform/posts/current-context")))
                .hasRootCauseInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
    }

    @Test
    void ordinaryHeadquartersPostReceivesMapReadCapabilityWithoutDirectoryWritePermission() throws Exception {
        PostSnapshot headquarters = new PostSnapshot(51L, 7L, 200L, "headquarters", "sales", null, false, Set.of());
        when(currentPost.require()).thenReturn(headquarters);
        lenient().when(systemDirectory.deptName(200L)).thenReturn("测试平台");
        mvc.perform(get("/platform/posts/current-context").header("X-Post-Id", "51"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.post.permissions", containsInAnyOrder("franchise:store-map:read-all")))
                .andExpect(jsonPath("$.data.permissions", not(hasItem("platform:org:onboard"))));
    }

    @ParameterizedTest
    @CsvSource({
            "headquarters, hq-admin, true, true",
            "headquarters, finance, true, true",
            "headquarters, finance-lead, true, true",
            "headquarters, hq-admin, false, false",
            "headquarters, sales, true, false",
            "store, finance, true, false"
    })
    void currentContextExposesAnnouncementQueryOnlyForGrantedHeadquartersRoles(
            String orgType, String role, boolean granted, boolean expected) throws Exception {
        var post = new PostSnapshot(61L, 7L, 200L, orgType, role, null, false, Set.of());
        String query = "platform:announcement:query";
        String manage = "platform:announcement:manage";
        when(currentPost.require()).thenReturn(post);
        lenient().when(systemDirectory.roleHasPermission(role, query)).thenReturn(granted);
        lenient().when(systemDirectory.roleHasPermission(role, manage)).thenReturn(true);

        mvc.perform(get("/platform/posts/current-context").header("X-Post-Id", "61"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.permissions", expected ? hasItem(query) : not(hasItem(query))))
                .andExpect(jsonPath("$.data.permissions", not(hasItem(manage))));
    }

    @Test
    void financeContextExposesFinancialAndAnalyticsCapabilities() throws Exception {
        PostSnapshot finance = new PostSnapshot(21L, 7L, 100L, "store", "finance", 5L, true, Set.of(5L, 6L));
        lenient().when(currentPost.require()).thenReturn(finance);
        lenient().when(systemDirectory.deptName(100L)).thenReturn("测试门店");
        lenient().when(systemDirectory.roleHasPermission("finance", "franchise:fin:query")).thenReturn(true);
        lenient().when(systemDirectory.roleHasPermission("finance", "franchise:performance:operate")).thenReturn(true);
        // 种子未授予财务岗 wallet:read（boss/owner 专属），白名单内但经真源过滤后不得返回。
        lenient().when(systemDirectory.roleHasPermission("finance", "platform:wallet:read")).thenReturn(false);

        mvc.perform(get("/platform/posts/current-context").header("X-Post-Id", "21"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.post.roleCode").value("finance"))
                .andExpect(jsonPath("$.data.permissions", containsInAnyOrder(
                        "franchise:fin:query", "franchise:performance:operate")));
    }

    @Test
    void bossContextExposesWalletReadWhenGranted() throws Exception {
        PostSnapshot boss = new PostSnapshot(31L, 7L, 100L, "store", "boss", null, false, Set.of());
        lenient().when(currentPost.require()).thenReturn(boss);
        lenient().when(systemDirectory.deptName(100L)).thenReturn("测试门店");
        lenient().when(systemDirectory.roleHasPermission("boss", "platform:wallet:read")).thenReturn(true);

        mvc.perform(get("/platform/posts/current-context").header("X-Post-Id", "31"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.permissions", containsInAnyOrder("platform:wallet:read")));
    }

    @Test
    void currentContextExposesManagedTeamIdsForTeamLead() throws Exception {
        PostSnapshot lead = new PostSnapshot(41L, 7L, 100L, "store", "finance", 5L, true, Set.of(5L, 6L));
        lenient().when(currentPost.require()).thenReturn(lead);
        lenient().when(systemDirectory.deptName(100L)).thenReturn("测试门店");

        mvc.perform(get("/platform/posts/current-context").header("X-Post-Id", "41"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.managedTeamIds", containsInAnyOrder(5, 6)));
    }

    @Test
    void currentContextNeverExposesWritePermissionCodesEvenWhenStubGrantsThem() throws Exception {
        // 批1 遗留 L2：同岗位 stub 写权限码=true，仍不得透出到 current-context（白名单按能力清单收敛）。
        // 显式断言具体写码不透出，而非仅断言 size。
        PostSnapshot finance = new PostSnapshot(21L, 7L, 100L, "store", "finance", null, false, Set.of());
        lenient().when(currentPost.require()).thenReturn(finance);
        lenient().when(systemDirectory.deptName(100L)).thenReturn("测试门店");
        lenient().when(systemDirectory.roleHasPermission("finance", "franchise:fin:query")).thenReturn(true);
        lenient().when(systemDirectory.roleHasPermission("finance", "franchise:fin:register")).thenReturn(true);
        lenient().when(systemDirectory.roleHasPermission("finance", "franchise:fin:refund-void")).thenReturn(true);
        lenient().when(systemDirectory.roleHasPermission("finance", "platform:org:manage")).thenReturn(true);

        mvc.perform(get("/platform/posts/current-context").header("X-Post-Id", "21"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.permissions", not(hasItem("franchise:fin:register"))))
                .andExpect(jsonPath("$.data.permissions", not(hasItem("franchise:fin:refund-void"))))
                // 既有 org:manage 在白名单内且经真源授予 → 保留（精确措辞的实证）
                .andExpect(jsonPath("$.data.permissions", hasItem("platform:org:manage")))
                .andExpect(jsonPath("$.data.permissions", hasItem("franchise:fin:query")))
                .andExpect(jsonPath("$.data.permissions", hasSize(2)));
    }
}
