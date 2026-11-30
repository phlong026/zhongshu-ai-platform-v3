package cn.iocoder.yudao.framework.apilog.core.filter;

import cn.iocoder.yudao.framework.apilog.config.ApiLogProperties;
import cn.iocoder.yudao.framework.common.biz.infra.logger.ApiAccessLogCommonApi;
import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.apilog.core.interceptor.ApiAccessLogInterceptor;
import cn.iocoder.yudao.framework.common.biz.infra.logger.dto.ApiAccessLogCreateReqDTO;
import cn.iocoder.yudao.framework.common.exception.enums.GlobalErrorCodeConstants;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.web.config.WebProperties;
import cn.iocoder.yudao.framework.web.core.util.SensitiveLogRedactor;
import cn.iocoder.yudao.framework.web.core.util.WebFrameworkUtils;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.MockedStatic;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.mock.http.MockHttpInputMessage;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.method.HandlerMethod;

import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.verify;

/**
 * {@link ApiAccessLogFilter} 的访问日志脱敏回归（T13-04 安全加固，codex 五轮，修 P1）。
 *
 * <p>背景：当下游 filter chain 在 {@code CommonResult} 被记录之前抛出请求体解析异常（畸形 JSON 触发的
 * {@code HttpMessageNotReadableException} / Jackson {@code JsonProcessingException}），{@code buildApiAccessLog} 走
 * {@code else if (ex != null)} 分支，把 {@code ExceptionUtil.getRootCauseMessage(ex)} <b>原文</b>写入访问日志库的
 * {@code resultMsg}。该异常文本会回显原始请求体 token（如 {@code Unrecognized token 'LOGINSECRET'}），构成
 * <b>独立于错误日志库路径</b>的凭据泄露向量——即便 {@code requestParams} 已脱敏也仍会泄露。
 *
 * <p>本测试用<b>真实 Jackson 解析</b>复现该异常，并让 mock 的 {@link FilterChain} 抛出它，验证 codex 五轮修复后：
 * <ul>
 *   <li>① 命中 {@code isBodyParseLeak} 时 {@code resultMsg} 被替换为安全占位符 {@link SensitiveLogRedactor#BODY_PARSE_OMITTED}，
 *       整条落库 DTO 不含凭据；</li>
 *   <li>② 回归守护：<b>非</b>请求体解析异常（普通 {@code RuntimeException}）仍保留其 {@code rootCauseMessage}，不被过度脱敏，
 *       以免损害正常排障能力。</li>
 * </ul>
 *
 * <p>测试置于与被测类同包，直接调用 {@code protected} 的 {@code doFilterInternal}，绕过 {@code OncePerRequestFilter}
 * 调度与 {@code shouldNotFilter} 前缀判定；{@code WebFrameworkUtils} 被静态屏蔽（其 {@code getLoginUserType} 依赖 Spring
 * 注入的静态 {@code properties}，纯单测无上下文会 NPE，且 {@code getCommonResult} 需返回 null 才能命中异常分支）。
 */
class ApiAccessLogFilterTest {

    private static final String SECRET = "LOGINSECRET";
    /** 未加引号的 token → Jackson 抛 JsonParseException，message 回显 'LOGINSECRET'（codex 复现 fixture）。 */
    private static final String MALFORMED_BODY = "{\"code\":" + SECRET + "}";

    private ApiAccessLogCommonApi apiAccessLogApi;
    private ApiLogProperties apiLogProperties;
    private ApiAccessLogFilter filter;

    @BeforeEach
    void setUp() {
        apiAccessLogApi = mock(ApiAccessLogCommonApi.class);
        apiLogProperties = new ApiLogProperties();
        filter = new ApiAccessLogFilter(new WebProperties(), "test-app", apiAccessLogApi, apiLogProperties);
    }

    // ========== 响应结果入库、请求编号 ==========

    @Test
    void explicitlyEnabledResponseRemovesSensitiveKeys() throws Exception {
        MockHttpServletRequest request = optInResponseRequest();
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("name", "KEEP-NAME");
        data.put("accessToken", "DROP-ACCESS-TOKEN");
        data.put("mobile", "13800138000");
        CommonResult<?> result = CommonResult.success(data);

        try (MockedStatic<WebFrameworkUtils> web = mockStatic(WebFrameworkUtils.class)) {
            web.when(() -> WebFrameworkUtils.getCommonResult(request)).thenReturn(result);
            filter.doFilterInternal(request, new MockHttpServletResponse(), (req, res) -> { });
            ApiAccessLogCreateReqDTO dto = captureAccessLog();
            // 已显式启用的响应仍应用字段脱敏。
            assertThat(dto.getResponseBody()).isEqualTo("{\"code\":0,\"msg\":\"\",\"data\":{\"name\":\"KEEP-NAME\"}}");
        }
    }

    @Test
    void unannotatedBusinessResponseIsNotStoredEvenWhenLoggingIsEnabled() throws Exception {
        MockHttpServletRequest request = plainRequest();
        CommonResult<?> businessResult = CommonResult.success(Map.of(
                "grossProfitCents", "12300", "uploadUrl", "https://example.invalid/synthetic"));
        try (MockedStatic<WebFrameworkUtils> web = mockStatic(WebFrameworkUtils.class)) {
            web.when(() -> WebFrameworkUtils.getCommonResult(request)).thenReturn(businessResult);
            filter.doFilterInternal(request, new MockHttpServletResponse(), (req, res) -> { });
            assertThat(captureAccessLog().getResponseBody()).isNull();
        }
    }

    private MockHttpServletRequest optInResponseRequest() throws NoSuchMethodException {
        MockHttpServletRequest request = plainRequest();
        request.setAttribute(ApiAccessLogInterceptor.ATTRIBUTE_HANDLER_METHOD,
                new HandlerMethod(new ResponseLoggingController(), ResponseLoggingController.class.getMethod("detail")));
        return request;
    }

    @Test
    void annotatedEndpointFollowsItsAnnotationInsteadOfTheGlobalDefault() throws Exception {
        // @ApiAccessLog(requestEnable = false) 未显式打开 responseEnable → 响应不记录，与既有接口的约定保持一致
        MockHttpServletRequest request = plainRequest();
        request.setAttribute(ApiAccessLogInterceptor.ATTRIBUTE_HANDLER_METHOD,
                new HandlerMethod(new ResponseOptOutController(), ResponseOptOutController.class.getMethod("submit")));

        try (MockedStatic<WebFrameworkUtils> web = mockStatic(WebFrameworkUtils.class)) {
            web.when(() -> WebFrameworkUtils.getCommonResult(request))
                    .thenReturn(CommonResult.success(Map.of("name", "SHOULD-NOT-BE-LOGGED")));
            filter.doFilterInternal(request, new MockHttpServletResponse(), (req, res) -> { });
            assertThat(captureAccessLog().getResponseBody()).isNull();
        }
    }

    @Test
    void responseLoggingCanBeDisabledGlobally() throws Exception {
        apiLogProperties.setResponseEnable(false);
        MockHttpServletRequest request = optInResponseRequest();

        try (MockedStatic<WebFrameworkUtils> web = mockStatic(WebFrameworkUtils.class)) {
            web.when(() -> WebFrameworkUtils.getCommonResult(request))
                    .thenReturn(CommonResult.success(Map.of("name", "SHOULD-NOT-BE-LOGGED")));
            filter.doFilterInternal(request, new MockHttpServletResponse(), (req, res) -> { });
            assertThat(captureAccessLog().getResponseBody()).isNull();
        }
    }

    @Test
    void longResponseIsTruncatedWithItsTotalLength() throws Exception {
        apiLogProperties.setResponseMaxLength(64);
        MockHttpServletRequest request = optInResponseRequest();
        CommonResult<?> longResult = CommonResult.success(Map.of("content", "x".repeat(200)));

        try (MockedStatic<WebFrameworkUtils> web = mockStatic(WebFrameworkUtils.class)) {
            web.when(() -> WebFrameworkUtils.getCommonResult(request)).thenReturn(longResult);
            filter.doFilterInternal(request, new MockHttpServletResponse(), (req, res) -> { });
            ApiAccessLogCreateReqDTO dto = captureAccessLog();
            // 截断到上限，并带上原文总长度
            int totalLength = JsonUtils.toJsonString(longResult).length();
            String suffix = "...[truncated, total " + totalLength + " chars]";
            assertThat(dto.getResponseBody()).startsWith("{\"code\":0").endsWith(suffix).hasSize(64 + suffix.length());
        }
    }

    @Test
    void oversizedResponseIsOmitted() throws Exception {
        MockHttpServletRequest request = optInResponseRequest();
        CommonResult<?> oversizedResult = CommonResult.success(Map.of("content", "x".repeat(1024 * 1024 + 16)));

        try (MockedStatic<WebFrameworkUtils> web = mockStatic(WebFrameworkUtils.class)) {
            web.when(() -> WebFrameworkUtils.getCommonResult(request)).thenReturn(oversizedResult);
            filter.doFilterInternal(request, new MockHttpServletResponse(), (req, res) -> { });
            ApiAccessLogCreateReqDTO dto = captureAccessLog();
            // 超过 1M 字符的响应不再解析、脱敏，只记录占位符与原文长度
            assertThat(dto.getResponseBody()).startsWith("[omitted-too-large: ").endsWith(" chars]").doesNotContain("xxxx");
        }
    }

    @Test
    void traceIdPrefersRequestIdOverTracingId() throws Exception {
        MockHttpServletRequest request = plainRequest();
        try (MockedStatic<WebFrameworkUtils> web = mockStatic(WebFrameworkUtils.class)) {
            web.when(() -> WebFrameworkUtils.getRequestId(request)).thenReturn("7f3a2c91");
            filter.doFilterInternal(request, new MockHttpServletResponse(), (req, res) -> { });
            assertThat(captureAccessLog().getTraceId()).isEqualTo("7f3a2c91");
        }
    }

    @Test
    void traceIdFallsBackToTracingIdWhenThereIsNoRequestId() throws Exception {
        // 没有请求编号时退回链路追踪编号（未接入 OpenTelemetry 时为空串）
        try (MockedStatic<WebFrameworkUtils> ignored = mockStatic(WebFrameworkUtils.class)) {
            filter.doFilterInternal(plainRequest(), new MockHttpServletResponse(), (req, res) -> { });
            assertThat(captureAccessLog().getTraceId()).isEmpty();
        }
    }

    /** 未标注 @ApiAccessLog 的普通接口 */
    public static class PlainController {
        public void page() { }
    }

    /** 与员工导入 submit 相同的标注：只关闭请求参数，响应沿用注解默认值 */
    public static class ResponseOptOutController {
        @ApiAccessLog(requestEnable = false)
        public void submit() { }
    }

    private MockHttpServletRequest plainRequest() {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/admin-api/infra/api-access-log/page");
        try {
            request.setAttribute(ApiAccessLogInterceptor.ATTRIBUTE_HANDLER_METHOD,
                    new HandlerMethod(new PlainController(), PlainController.class.getMethod("page")));
        } catch (NoSuchMethodException e) {
            throw new IllegalStateException(e);
        }
        return request;
    }

    @Test
    void adminTraceRequestAndResponseAreOmittedEvenWhenResponseLoggingIsExplicitlyEnabled() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/admin-api/design/v1/ai-jobs/123/call-traces");
        request.setContentType("application/json");
        request.setContent("{\"unknownCopy\":\"REQUEST-COPY-MARKER\"}".getBytes(StandardCharsets.UTF_8));
        request.addParameter("unknownCopy", "QUERY-COPY-MARKER");
        request.addHeader("X-ZS-Signature", "SIGNATURE-MARKER");
        request.setAttribute(ApiAccessLogInterceptor.ATTRIBUTE_HANDLER_METHOD,
                new HandlerMethod(new ResponseLoggingController(), ResponseLoggingController.class.getMethod("detail")));
        CommonResult<?> result = CommonResult.success(Map.of("request", Map.of("promptText", "RESPONSE-PROMPT-MARKER"),
                "unknownCopy", "RESPONSE-COPY-MARKER"));

        try (MockedStatic<WebFrameworkUtils> web = mockStatic(WebFrameworkUtils.class)) {
            web.when(() -> WebFrameworkUtils.getCommonResult(request)).thenReturn(result);
            filter.doFilterInternal(request, new MockHttpServletResponse(), (req, res) -> { });
            ApiAccessLogCreateReqDTO dto = captureAccessLog();
            assertThat(dto.getResponseBody()).isEqualTo(SensitiveLogRedactor.RUNTIME_TRACE_OMITTED);
            assertThat(dto.getRequestParams()).contains(SensitiveLogRedactor.RUNTIME_TRACE_OMITTED);
            assertThat(JsonUtils.toJsonString(dto)).doesNotContain("REQUEST-COPY-MARKER", "QUERY-COPY-MARKER",
                    "SIGNATURE-MARKER", "RESPONSE-PROMPT-MARKER", "RESPONSE-COPY-MARKER");
        }
        assertThat(JsonUtils.toJsonString(result)).contains("RESPONSE-PROMPT-MARKER", "RESPONSE-COPY-MARKER");
    }

    @Test
    void traceExceptionTextCannotLeakThroughAccessLogResultMessage() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/admin-api/design/v1/ai-jobs/123/call-traces");
        IllegalStateException exception = new IllegalStateException("PROMPT-COPY-MARKER");
        try (MockedStatic<WebFrameworkUtils> ignored = mockStatic(WebFrameworkUtils.class)) {
            assertThatThrownBy(() -> filter.doFilterInternal(request, new MockHttpServletResponse(),
                    (req, res) -> { throw exception; })).isSameAs(exception);
            ApiAccessLogCreateReqDTO dto = captureAccessLog();
            assertThat(dto.getResultMsg()).isEqualTo(SensitiveLogRedactor.RUNTIME_TRACE_OMITTED);
            assertThat(JsonUtils.toJsonString(dto)).doesNotContain("PROMPT-COPY-MARKER");
        }
    }

    public static class ResponseLoggingController {
        @ApiAccessLog(responseEnable = true)
        public void detail() { }
    }

    @Test
    void filterChainBodyParseExceptionDoesNotLeakSecretToAccessLog() throws Exception {
        HttpMessageNotReadableException ex = newBodyParseException();
        MockHttpServletRequest req = newJsonRequest();
        MockHttpServletResponse resp = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);
        doThrow(ex).when(chain).doFilter(any(), any());

        try (MockedStatic<WebFrameworkUtils> ignored = mockStatic(WebFrameworkUtils.class)) {
            // filter chain 抛出请求体解析异常后，doFilterInternal 先记录访问日志再重新抛出
            assertThatThrownBy(() -> filter.doFilterInternal(req, resp, chain))
                    .isInstanceOf(HttpMessageNotReadableException.class);

            ApiAccessLogCreateReqDTO dto = captureAccessLog();
            // ① P1 修复：resultMsg 不再原文回显 rootCauseMessage（含凭据），改用安全占位符
            assertThat(dto.getResultCode()).isEqualTo(GlobalErrorCodeConstants.INTERNAL_SERVER_ERROR.getCode());
            assertThat(dto.getResultMsg()).isEqualTo(SensitiveLogRedactor.BODY_PARSE_OMITTED);
            // 兜底：requestParams（body 已省略）与整条 DTO 序列化均不含凭据
            assertThat(dto.getRequestParams()).doesNotContain(SECRET);
            assertThat(JsonUtils.toJsonString(dto)).doesNotContain(SECRET);
        }
    }

    @Test
    void filterChainOrdinaryExceptionKeepsRootCauseMessage() throws Exception {
        RuntimeException ex = new RuntimeException("downstream boom");
        MockHttpServletRequest req = newJsonRequest();
        MockHttpServletResponse resp = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);
        doThrow(ex).when(chain).doFilter(any(), any());

        try (MockedStatic<WebFrameworkUtils> ignored = mockStatic(WebFrameworkUtils.class)) {
            assertThatThrownBy(() -> filter.doFilterInternal(req, resp, chain))
                    .isInstanceOf(RuntimeException.class);

            ApiAccessLogCreateReqDTO dto = captureAccessLog();
            assertThat(dto.getResultCode()).isEqualTo(GlobalErrorCodeConstants.INTERNAL_SERVER_ERROR.getCode());
            // ② 回归守护：非请求体解析异常仍保留 rootCauseMessage（不被过度脱敏），且本就不含凭据
            assertThat(dto.getResultMsg()).contains("boom");
            assertThat(dto.getResultMsg()).doesNotContain(SECRET);
        }
    }

    // ---------- 辅助方法 ----------

    /** 用真实 Jackson 解析畸形 body 得到 {@link JsonProcessingException}（message 回显原始 token）。 */
    private JsonProcessingException newJacksonParseException() {
        try {
            new ObjectMapper().readTree(MALFORMED_BODY);
        } catch (JsonProcessingException e) {
            // fixture 自检：确保 rootCauseMessage 确实含凭据，否则后续 doesNotContain 断言无意义
            assertThat(e.getMessage()).contains(SECRET);
            return e;
        }
        throw new IllegalStateException("expected a Jackson parse failure for body: " + MALFORMED_BODY);
    }

    /** 模拟 Spring MVC 对畸形 {@code @RequestBody} 的封装：{@link HttpMessageNotReadableException} 包裹 Jackson 异常。 */
    private HttpMessageNotReadableException newBodyParseException() {
        JsonProcessingException cause = newJacksonParseException();
        return new HttpMessageNotReadableException("JSON parse error: " + cause.getMessage(),
                cause, new MockHttpInputMessage(MALFORMED_BODY.getBytes(StandardCharsets.UTF_8)));
    }


    @Test
    void unauthenticatedNestedQueryMobileKeysAreRemovedFromAccessLog() throws Exception {
        String mobile = "13800138000";
        MockHttpServletRequest request = new MockHttpServletRequest("POST",
                "/admin-api/platform/org/staff-import/precheck");
        request.addParameter("rows[0].mobile", mobile);
        request.addParameter("rows[0][mobile]", mobile);
        request.addParameter("rows.0.mobilePhone", mobile);
        request.addParameter("user.contactMobile", mobile);
        request.addParameter("user['mobile']", mobile);
        request.addParameter("user[\"mobile\"]", mobile);
        request.addParameter("user[ 'mobile' ]", mobile);
        request.addParameter("rows[0][\"mobilePhone\"]", mobile);
        request.addParameter("phonebook", "KEEP-PHONEBOOK");
        request.addParameter("mobileFlag", "KEEP-MOBILEFLAG");
        request.addParameter("user['phonebook']", "KEEP-QUOTED-PHONEBOOK");
        request.addParameter("user[mobile']", "KEEP-OVERMASK-1");
        request.addParameter("user['mobile]", "KEEP-OVERMASK-2");
        request.addParameter("user[''mobile'']", "KEEP-OVERMASK-3");
        request.addParameter("user['mobile\"]", "KEEP-OVERMASK-4");
        // 未认证拒绝路径：无 HandlerMethod → 注解不生效，必须依赖 redactor 路径判定。
        try (MockedStatic<WebFrameworkUtils> ignored = mockStatic(WebFrameworkUtils.class)) {
            filter.doFilterInternal(request, new MockHttpServletResponse(), (req, res) -> { });
        }
        ApiAccessLogCreateReqDTO dto = captureAccessLog();
        String json = JsonUtils.toJsonString(dto);
        assertThat(json).doesNotContain(mobile)
                .contains("KEEP-PHONEBOOK").contains("KEEP-MOBILEFLAG").contains("KEEP-QUOTED-PHONEBOOK").contains("KEEP-OVERMASK-1").contains("KEEP-OVERMASK-2").contains("KEEP-OVERMASK-3").contains("KEEP-OVERMASK-4");
    }

    private MockHttpServletRequest newJsonRequest() {
        MockHttpServletRequest req = new MockHttpServletRequest();
        req.setMethod("POST");
        req.setRequestURI("/app-api/identity/wechat/login");
        req.setContentType("application/json");
        req.setContent(MALFORMED_BODY.getBytes(StandardCharsets.UTF_8));
        return req;
    }

    /** 捕获传入 {@code createApiAccessLogAsync} 的访问日志 DTO。 */
    private ApiAccessLogCreateReqDTO captureAccessLog() {
        ArgumentCaptor<ApiAccessLogCreateReqDTO> captor = ArgumentCaptor.forClass(ApiAccessLogCreateReqDTO.class);
        verify(apiAccessLogApi).createApiAccessLogAsync(captor.capture());
        return captor.getValue();
    }
}
