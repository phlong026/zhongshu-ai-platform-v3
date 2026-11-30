package cn.iocoder.yudao.module.platform.identity.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.biz.infra.logger.ApiErrorLogCommonApi;
import cn.iocoder.yudao.framework.common.enums.UserTypeEnum;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.framework.web.core.handler.GlobalExceptionHandler;
import cn.iocoder.yudao.module.platform.identity.MemberMobileService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.validation.beanvalidation.MethodValidationPostProcessor;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class MemberMobileControllerTest {

    private static final String PATH = "/platform/org/directory/{orgId}/members/{userId}/mobile";
    private static final long ORG_ID = 9_007_199_254_740_993L;
    private static final long USER_ID = 9_007_199_254_740_995L;
    private static final long ACTOR_ID = 81L;
    private static final String MOBILE = "13900000001";
    private static final String OLD_MOBILE = "13900000002";
    private static final String BODY = "{\"mobile\":\"" + MOBILE + "\",\"expectedMobile\":\"" + OLD_MOBILE + "\"}";

    private final PermissionCheck access = new PermissionCheck();
    private final MemberMobileService service = mock(MemberMobileService.class);
    private final ApplicationContextRunner context = new ApplicationContextRunner()
            .withUserConfiguration(Security.class, MemberMobileController.class)
            .withBean("ss", PermissionCheck.class, () -> access)
            .withBean(MemberMobileService.class, () -> service);

    @Configuration
    @EnableMethodSecurity
    static class Security {
        @Bean
        static MethodValidationPostProcessor methodValidator() {
            return new MethodValidationPostProcessor();
        }
    }

    public static final class PermissionCheck {
        boolean canOnboard = true;
        boolean canUpdateUser = true;
        boolean superAdmin = true;

        public boolean hasPermission(String code) {
            return canOnboard && "platform:org:onboard".equals(code)
                    || canUpdateUser && "system:user:update".equals(code);
        }

        public boolean hasRole(String code) {
            return superAdmin && "super_admin".equals(code);
        }
    }

    @BeforeEach
    void authenticate() {
        var actor = new LoginUser();
        actor.setId(ACTOR_ID);
        actor.setUserType(UserTypeEnum.ADMIN.getValue());
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(actor, null, List.of()));
    }

    @AfterEach
    void clearAuthentication() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void rejectsEachMissingPermissionWithoutCallingService() {
        context.run(ctx -> {
            MockMvc mvc = mvc(ctx.getBean(MemberMobileController.class));

            access.superAdmin = false;
            mvc.perform(update(ORG_ID, USER_ID, BODY)).andExpect(jsonPath("$.code").value(403));
            access.superAdmin = true;

            access.canOnboard = false;
            mvc.perform(update(ORG_ID, USER_ID, BODY)).andExpect(jsonPath("$.code").value(403));
            access.canOnboard = true;

            access.canUpdateUser = false;
            mvc.perform(update(ORG_ID, USER_ID, BODY)).andExpect(jsonPath("$.code").value(403));
            verifyNoInteractions(service);
        });
    }

    @Test
    void updatesExactLongIdsWithAuthenticatedActor() {
        context.run(ctx -> {
            mvc(ctx.getBean(MemberMobileController.class))
                    .perform(update(ORG_ID, USER_ID, BODY))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.code").value(0))
                    .andExpect(jsonPath("$.data").value(true));
            verify(service).update(ORG_ID, USER_ID, MOBILE, OLD_MOBILE, ACTOR_ID);
        });
    }

    @Test
    void rejectsInvalidMobileAndNonPositiveIdsBeforeCallingService() {
        context.run(ctx -> {
            MockMvc mvc = mvc(ctx.getBean(MemberMobileController.class));
            for (String body : List.of("{}", "{\"mobile\":\"123\"}", "{\"mobile\":\"23900000001\"}")) {
                mvc.perform(update(ORG_ID, USER_ID, body)).andExpect(jsonPath("$.code").value(400));
            }
            mvc.perform(update(ORG_ID, USER_ID, "{\"mobile\":\"" + MOBILE + "\"}"))
                    .andExpect(jsonPath("$.code").value(412));
            mvc.perform(update(0, USER_ID, BODY)).andExpect(jsonPath("$.code").value(400));
            mvc.perform(update(ORG_ID, -1, BODY)).andExpect(jsonPath("$.code").value(400));
            verifyNoInteractions(service);
        });
    }

    @Test
    void accessLogExcludesPayloads() throws NoSuchMethodException {
        var settings = MemberMobileController.class.getMethod("update", long.class, long.class,
                MemberMobileController.MobileRequest.class).getAnnotation(ApiAccessLog.class);
        assertThat(settings).isNotNull();
        assertThat(settings.requestEnable()).isFalse();
        assertThat(settings.responseEnable()).isFalse();
    }

    private static MockMvc mvc(MemberMobileController controller) {
        return MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler("test", mock(ApiErrorLogCommonApi.class)))
                .build();
    }

    private static MockHttpServletRequestBuilder update(long orgId, long userId, String body) {
        return put(PATH, orgId, userId).contentType(MediaType.APPLICATION_JSON).content(body);
    }
}
