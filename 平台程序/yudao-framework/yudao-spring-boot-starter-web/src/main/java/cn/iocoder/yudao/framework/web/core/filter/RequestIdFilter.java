package cn.iocoder.yudao.framework.web.core.filter;

import cn.hutool.core.util.IdUtil;
import cn.hutool.core.util.StrUtil;
import cn.iocoder.yudao.framework.web.core.util.WebFrameworkUtils;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.MDC;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.regex.Pattern;

/**
 * 请求编号 Filter：为每个请求确定一个贯穿前后端的请求编号
 *
 * 目的：排查问题时，凭一个编号即可串起网关日志、访问日志、异常日志与控制台日志
 *
 * 1. 优先使用网关（nginx）通过 {@link WebFrameworkUtils#HEADER_REQUEST_ID} 传入的编号；未传入或非法时自行生成，并回写响应头
 * 2. 编号写入 request 的 Attribute，供访问日志、异常日志作为 traceId 使用
 * 3. 编号放入 MDC（key 见 {@link #MDC_KEY}），使本请求内的每一行日志都带上编号
 */
public class RequestIdFilter extends OncePerRequestFilter {

    /**
     * MDC 中的 key，日志 pattern 通过 %X{traceId} 输出
     */
    public static final String MDC_KEY = "traceId";

    /**
     * 允许的编号格式：防止日志注入，也保证不超过 trace_id 列的长度
     */
    private static final Pattern SAFE_REQUEST_ID = Pattern.compile("^[A-Za-z0-9._-]{1,64}$");

    @Override
    @SuppressWarnings("NullableProblems")
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        String headerRequestId = request.getHeader(WebFrameworkUtils.HEADER_REQUEST_ID);
        String requestId = resolveRequestId(headerRequestId);
        WebFrameworkUtils.setRequestId(request, requestId);
        if (!requestId.equals(headerRequestId)) {
            // 网关未传入（或传入非法）时由本服务回写响应头，调用方同样能拿到编号
            response.setHeader(WebFrameworkUtils.HEADER_REQUEST_ID, requestId);
        }
        String previous = MDC.get(MDC_KEY);
        MDC.put(MDC_KEY, requestId);
        try {
            filterChain.doFilter(request, response);
        } finally {
            if (previous != null) {
                MDC.put(MDC_KEY, previous);
            } else {
                MDC.remove(MDC_KEY);
            }
        }
    }

    static String resolveRequestId(String headerRequestId) {
        if (StrUtil.isNotBlank(headerRequestId) && SAFE_REQUEST_ID.matcher(headerRequestId).matches()) {
            return headerRequestId;
        }
        // 与 nginx 的 $request_id 同形：32 位十六进制
        return IdUtil.fastSimpleUUID();
    }

}
