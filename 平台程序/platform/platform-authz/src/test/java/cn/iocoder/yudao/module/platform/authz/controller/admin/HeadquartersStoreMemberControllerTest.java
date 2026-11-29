package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.enums.UserTypeEnum;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.module.platform.authz.service.StaffAccountOnboardService;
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

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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
        boolean superAdmin;

        public boolean hasPermission(String code) {
            return canOnboard && "platform:org:onboard".equals(code);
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
        var actor = new LoginUser();
        actor.setId(99L);
        actor.setUserType(UserTypeEnum.ADMIN.getValue());
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(actor, null, List.of()));

        new ApplicationContextRunner().withUserConfiguration(Security.class, HeadquartersStoreMemberController.class)
                .withBean("ss", PermissionCheck.class, () -> access)
                .withInitializer(ctx -> ctx.getBeanFactory().registerSingleton("staffAccountOnboardService", service))
                .run(ctx -> {
                    var controller = ctx.getBean(HeadquartersStoreMemberController.class);
                    var request = new HeadquartersStoreMemberController.MemberRequest(
                            "张三", "13900100000", "sales", 37L);
                    access.canOnboard = true;
                    assertThatThrownBy(() -> controller.options(12)).isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.open(12, request, new MockHttpServletResponse()))
                            .isInstanceOf(AccessDeniedException.class);
                    access.canOnboard = false;
                    access.superAdmin = true;
                    assertThatThrownBy(() -> controller.options(12)).isInstanceOf(AccessDeniedException.class);
                    assertThatThrownBy(() -> controller.open(12, request, new MockHttpServletResponse()))
                            .isInstanceOf(AccessDeniedException.class);
                    verifyNoInteractions(service);

                    access.canOnboard = true;
                    when(service.headquartersMemberOptions(12)).thenReturn(new StaffAccountOnboardService.MemberOptions(
                            List.of(new StaffAccountOnboardService.MemberRole("sales", "sales", false)),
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
                });
    }

    @Test
    void credentialsAreExcludedFromAccessLogging() throws NoSuchMethodException {
        var settings = HeadquartersStoreMemberController.class.getMethod("open", long.class,
                        HeadquartersStoreMemberController.MemberRequest.class, HttpServletResponse.class)
                .getAnnotation(ApiAccessLog.class);
        assertThat(settings.requestEnable()).isFalse();
        assertThat(settings.responseEnable()).isFalse();
    }
}
