package cn.iocoder.yudao.framework.tenant.core.web;

import cn.hutool.core.util.ObjUtil;
import cn.iocoder.yudao.framework.common.exception.enums.GlobalErrorCodeConstants;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.framework.security.core.service.SecurityFrameworkService;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.framework.tenant.config.TenantProperties;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.framework.web.core.util.WebFrameworkUtils;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.web.servlet.HandlerInterceptor;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception0;

@RequiredArgsConstructor
@Slf4j
public class TenantVisitContextInterceptor implements HandlerInterceptor {

    private static final String PERMISSION = "system:tenant:visit";

    private final TenantProperties tenantProperties;

    private final SecurityFrameworkService securityFrameworkService;

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        // 如果和当前租户编号一致，则直接跳过
        Long visitTenantId = WebFrameworkUtils.getVisitTenantId(request);
        if (visitTenantId == null) {
            return true;
        }
        if (ObjUtil.equal(visitTenantId, TenantContextHolder.getTenantId())) {
            return true;
        }
        // 必须是登录用户
        LoginUser loginUser = SecurityFrameworkUtils.getLoginUser();
        if (loginUser == null) {
            return true;
        }

        // 校验用户是否可切换租户
        if (!securityFrameworkService.hasAnyPermissions(PERMISSION)) {
            throw exception0(GlobalErrorCodeConstants.FORBIDDEN.getCode(), "您无权切换租户");
        }

        // [审计 raw/02 C1 整改] 只有平台租户的用户才允许跨租户访问：visit 放行后功能权限与数据权限
        // 整体跳过，权限点 system:tenant:visit 一旦被误配到业务租户角色即是全租户横向越权，因此
        // 在此按“来源租户 == 平台租户”做第二道防线（配置项 yudao.tenant.visit-platform-tenant-id）。
        if (!ObjUtil.equal(loginUser.getTenantId(), tenantProperties.getVisitPlatformTenantId())) {
            log.warn("[visitTenant][SECURITY-VISIT-DENY][userId={} fromTenant={} visitTenant={} uri={}] 非平台租户用户请求跨租户访问，已拒绝",
                    loginUser.getId(), loginUser.getTenantId(), visitTenantId, request.getRequestURI());
            throw exception0(GlobalErrorCodeConstants.FORBIDDEN.getCode(), "仅平台租户用户可切换租户");
        }

        // 【重点】切换租户编号
        loginUser.setVisitTenantId(visitTenantId);
        TenantContextHolder.setTenantId(visitTenantId);
        // [审计 raw/02 C1 整改] 跨租户访问为高权限行为，逐次留痕（稳定标记 [SECURITY-VISIT] 供告警抓取）
        log.warn("[visitTenant][SECURITY-VISIT][userId={} fromTenant={} visitTenant={} uri={}] 跨租户访问",
                loginUser.getId(), loginUser.getTenantId(), visitTenantId, request.getRequestURI());
        return true;
    }

    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response, Object handler, Exception ex) {
        // 【重点】清理切换，换回原租户编号
        LoginUser loginUser = SecurityFrameworkUtils.getLoginUser();
        if (loginUser != null && loginUser.getTenantId() != null) {
            TenantContextHolder.setTenantId(loginUser.getTenantId());
        }
    }

}
