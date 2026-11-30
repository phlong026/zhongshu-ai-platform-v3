package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.enums.UserTypeEnum;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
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
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class StaffAccountOnboardControllerTest {
    @Configuration
    @EnableMethodSecurity
    static class Security { }

    public static class PermissionCheck {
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
    void headquartersAccountRequiresSystemSuperAdminAndOnboardingPermission() {
        var access = new PermissionCheck();
        var service = mock(StaffAccountOnboardService.class);
        var currentPost = mock(CurrentPost.class);
        var actor = new LoginUser();
        actor.setId(99L);
        actor.setUserType(UserTypeEnum.ADMIN.getValue());
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(actor, null, List.of()));

        new ApplicationContextRunner().withUserConfiguration(Security.class, StaffAccountOnboardController.class)
                .withBean("ss", PermissionCheck.class, () -> access)
                .withInitializer(ctx -> ctx.getBeanFactory().registerSingleton("service", service))
                .withBean(CurrentPost.class, () -> currentPost)
                .run(ctx -> {
                    var controller = ctx.getBean(StaffAccountOnboardController.class);
                    var req = new StaffAccountOnboardController.HeadquartersStaffRequest(100L, "刘敏", "13900107821", "hq-admin");
                    access.canOnboard = true;
                    assertThatThrownBy(() -> controller.openHeadquarters(req, new MockHttpServletResponse()))
                            .isInstanceOf(AccessDeniedException.class);
                    access.canOnboard = false;
                    access.superAdmin = true;
                    assertThatThrownBy(() -> controller.openHeadquarters(req, new MockHttpServletResponse()))
                            .isInstanceOf(AccessDeniedException.class);
                    verifyNoInteractions(service);

                    access.canOnboard = true;
                    when(service.openHeadquarters(100L, "刘敏", "13900107821", "hq-admin", 99L))
                            .thenReturn(new StaffAccountOnboardService.Result(5, 6, "刘敏", "13900107821",
                                    true, "hq-admin", null, "", "", "test", "众墅之家总部", "liumin",
                                    List.of("liumin"), "SyntheticPassword", false, "总部管理员", "众墅之家总部"));
                    var mvc = MockMvcBuilders.standaloneSetup(controller).build();
                    mvc.perform(post("/platform/org/headquarters-staff-accounts").contentType(MediaType.APPLICATION_JSON)
                                    .content("""
                                            {"orgId":100,"name":"刘敏","mobile":"13900107821","roleCode":"hq-admin"}
                                            """))
                            .andExpect(status().isOk())
                            .andExpect(header().string("Cache-Control", "private, no-store"))
                            .andExpect(jsonPath("$.data.initialPassword").value("SyntheticPassword"));
                    verify(service).openHeadquarters(100L, "刘敏", "13900107821", "hq-admin", 99L);
                    verifyNoInteractions(currentPost);
                });
    }

    @Test
    void headquartersRequestAndResponseBodiesAreExcludedFromAccessLogging() throws NoSuchMethodException {
        var settings = StaffAccountOnboardController.class.getMethod("openHeadquarters",
                        StaffAccountOnboardController.HeadquartersStaffRequest.class, HttpServletResponse.class)
                .getAnnotation(ApiAccessLog.class);
        assertThat(settings.requestEnable()).isFalse();
        assertThat(settings.responseEnable()).isFalse();
    }
}
