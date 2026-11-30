package cn.iocoder.yudao.framework.web.core.filter;

import cn.iocoder.yudao.framework.web.core.util.WebFrameworkUtils;
import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link RequestIdFilter} 的单元测试：请求编号的来源、回写与 MDC 生命周期
 */
class RequestIdFilterTest {

    private static final String INBOUND = "7f3a2c91d4e5b6a8c0d1e2f3a4b5c6d7";

    private final RequestIdFilter filter = new RequestIdFilter();

    @Test
    void inboundRequestIdIsReusedAndVisibleToLogsInsideTheRequest() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/admin-api/infra/api-access-log/page");
        request.addHeader(WebFrameworkUtils.HEADER_REQUEST_ID, INBOUND);
        MockHttpServletResponse response = new MockHttpServletResponse();
        AtomicReference<String> mdcInsideRequest = new AtomicReference<>();

        filter.doFilterInternal(request, response, (req, res) -> mdcInsideRequest.set(MDC.get(RequestIdFilter.MDC_KEY)));

        assertThat(mdcInsideRequest.get()).isEqualTo(INBOUND);
        assertThat(WebFrameworkUtils.getRequestId(request)).isEqualTo(INBOUND);
        // 网关已提供编号时，响应头由网关回写
        assertThat(response.getHeader(WebFrameworkUtils.HEADER_REQUEST_ID)).isNull();
        // 请求结束后不残留，避免线程复用时串号
        assertThat(MDC.get(RequestIdFilter.MDC_KEY)).isNull();
    }

    @Test
    void missingOrUnsafeRequestIdIsReplacedAndEchoed() throws Exception {
        assertGenerated(null);
        assertGenerated("");
        // 含空白 / 控制字符：防止日志注入
        assertGenerated("abc def");
        assertGenerated("abc\r\nX-Injected: 1");
        // 超过 trace_id 列的长度
        assertGenerated("a".repeat(65));
    }

    @Test
    void mdcIsClearedEvenWhenTheChainThrows() {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/admin-api/infra/api-access-log/page");
        request.addHeader(WebFrameworkUtils.HEADER_REQUEST_ID, INBOUND);
        RuntimeException exception = new RuntimeException("downstream boom");

        assertThatThrownBy(() -> filter.doFilterInternal(request, new MockHttpServletResponse(),
                (req, res) -> { throw exception; })).isSameAs(exception);

        assertThat(MDC.get(RequestIdFilter.MDC_KEY)).isNull();
    }

    private void assertGenerated(String header) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/admin-api/infra/api-access-log/page");
        if (header != null) {
            request.addHeader(WebFrameworkUtils.HEADER_REQUEST_ID, header);
        }
        MockHttpServletResponse response = new MockHttpServletResponse();
        AtomicReference<String> mdcInsideRequest = new AtomicReference<>();

        filter.doFilterInternal(request, response, (req, res) -> mdcInsideRequest.set(MDC.get(RequestIdFilter.MDC_KEY)));

        String requestId = WebFrameworkUtils.getRequestId(request);
        assertThat(requestId).matches("[0-9a-f]{32}"); // 与 nginx 的 $request_id 同形
        assertThat(mdcInsideRequest.get()).isEqualTo(requestId);
        // 未经网关时由本服务回写，调用方同样能拿到编号
        assertThat(response.getHeader(WebFrameworkUtils.HEADER_REQUEST_ID)).isEqualTo(requestId);
    }

}
