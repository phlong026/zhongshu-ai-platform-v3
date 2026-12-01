package cn.iocoder.yudao.framework.tenant.core.web;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.framework.security.core.service.SecurityFrameworkService;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.framework.tenant.config.TenantProperties;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;
import org.slf4j.LoggerFactory;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.when;

/**
 * {@link TenantVisitContextInterceptor} 的单元测试。
 *
 * 审计 raw/02 C1 整改的回归约束：跨租户访问只能由平台租户用户发起；
 * 每次放行必须留 [SECURITY-VISIT] 审计日志；非平台租户即使持有权限码也必须拒绝。
 */
class TenantVisitContextInterceptorTest {

    private static final Logger LOG = (Logger) LoggerFactory.getLogger(TenantVisitContextInterceptor.class);

    private TenantProperties properties;
    private SecurityFrameworkService securityFrameworkService;
    private TenantVisitContextInterceptor interceptor;
    private ListAppender<ILoggingEvent> appender;
    private MockedStatic<SecurityFrameworkUtils> securityUtils;

    @BeforeEach
    void setUp() {
        properties = new TenantProperties();
        securityFrameworkService = mock(SecurityFrameworkService.class);
        interceptor = new TenantVisitContextInterceptor(properties, securityFrameworkService);
        appender = new ListAppender<>();
        appender.start();
        LOG.setLevel(Level.ALL);
        LOG.addAppender(appender);
    }

    @AfterEach
    void tearDown() {
        if (securityUtils != null) {
            securityUtils.close();
        }
        LOG.detachAppender(appender);
        appender.stop();
        TenantContextHolder.clear();
        SecurityContextHolder.clearContext();
    }

    private void login(long userId, long tenantId) {
        LoginUser loginUser = new LoginUser().setId(userId).setTenantId(tenantId);
        securityUtils = mockStatic(SecurityFrameworkUtils.class);
        securityUtils.when(SecurityFrameworkUtils::getLoginUser).thenReturn(loginUser);
        SecurityContextHolder.getContext()
                .setAuthentication(new UsernamePasswordAuthenticationToken(loginUser, null, List.of()));
    }

    private MockHttpServletRequest request(Long visitTenantId, long currentTenantId) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRequestURI("/admin-api/system/user/page");
        TenantContextHolder.setTenantId(currentTenantId);
        if (visitTenantId != null) {
            request.addHeader("visit-tenant-id", String.valueOf(visitTenantId));
        }
        return request;
    }

    @Test
    void anonymousRequestWithoutVisitHeaderPassesThrough() {
        var response = new MockHttpServletResponse();
        assertDoesNotThrow(() -> interceptor.preHandle(request(null, 1L), response, new Object()));
        assertThat(TenantContextHolder.getTenantId()).isEqualTo(1L);
    }

    @Test
    void sameTenantVisitHeaderIsIgnored() {
        var response = new MockHttpServletResponse();
        assertDoesNotThrow(() -> interceptor.preHandle(request(1L, 1L), response, new Object()));
        assertThat(TenantContextHolder.getTenantId()).isEqualTo(1L);
    }

    @Test
    void platformTenantUserWithPermissionMayVisit() {
        login(100L, 1L);
        when(securityFrameworkService.hasAnyPermissions("system:tenant:visit")).thenReturn(true);
        var response = new MockHttpServletResponse();
        assertDoesNotThrow(() -> interceptor.preHandle(request(2L, 1L), response, new Object()));
        assertThat(TenantContextHolder.getTenantId()).isEqualTo(2L);
        // 审计日志必须带稳定标记（消息体：[visitTenant][SECURITY-VISIT][userId=.. fromTenant=.. visitTenant=.. uri=..]）
        assertThat(appender.list.stream()
                .filter(e -> e.getLevel() == Level.WARN)
                .anyMatch(e -> e.getFormattedMessage().contains("[SECURITY-VISIT][userId=100 fromTenant=1 visitTenant=2 uri=")))
                .isTrue();
        // 租户上下文里的用户身份仍是平台租户用户（visitTenantId 已标记）
        securityUtils.when(SecurityFrameworkUtils::getLoginUser).thenCallRealMethod();
    }

    @Test
    void nonPlatformTenantUserIsDeniedEvenWithPermission() {
        login(200L, 2L);
        when(securityFrameworkService.hasAnyPermissions("system:tenant:visit")).thenReturn(true);
        var response = new MockHttpServletResponse();
        assertThrows(Exception.class, () -> interceptor.preHandle(request(1L, 2L), response, new Object()));
        assertThat(TenantContextHolder.getTenantId()).isEqualTo(2L);
        assertThat(appender.list.stream()
                .anyMatch(e -> e.getFormattedMessage().contains("[SECURITY-VISIT-DENY]")))
                .isTrue();
    }

    @Test
    void platformTenantUserWithoutPermissionIsDenied() {
        login(100L, 1L);
        when(securityFrameworkService.hasAnyPermissions(any())).thenReturn(false);
        var response = new MockHttpServletResponse();
        assertThrows(Exception.class, () -> interceptor.preHandle(request(2L, 1L), response, new Object()));
        assertThat(TenantContextHolder.getTenantId()).isEqualTo(1L);
    }

    @Test
    void afterCompletionRestoresOriginTenant() {
        login(100L, 1L);
        TenantContextHolder.setTenantId(2L);
        interceptor.afterCompletion(new MockHttpServletRequest(), new MockHttpServletResponse(), new Object(), null);
        assertThat(TenantContextHolder.getTenantId()).isEqualTo(1L);
    }

}
