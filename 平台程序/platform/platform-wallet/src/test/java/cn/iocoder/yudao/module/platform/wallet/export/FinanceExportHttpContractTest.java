package cn.iocoder.yudao.module.platform.wallet.export;

import cn.iocoder.yudao.framework.common.biz.infra.logger.ApiErrorLogCommonApi;
import cn.iocoder.yudao.framework.common.biz.system.logger.OperateLogCommonApi;
import cn.iocoder.yudao.framework.web.config.YudaoWebAutoConfiguration;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.authz.PostPermissionEvaluator;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.wallet.controller.admin.FinanceExportController;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.autoconfigure.web.client.RestTemplateAutoConfiguration;
import org.springframework.boot.autoconfigure.web.servlet.WebMvcAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.test.context.runner.WebApplicationContextRunner;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import javax.sql.DataSource;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 管理台财务导出的 HTTP 契约与 B-only 装配。使用正式 Web 前缀、方法权限和全局异常处理。
 * 真实 SQL、5 万行上限和审计分别由 FinanceExportPgIntegrationTest、FinanceExportAuditTest 覆盖。
 */
class FinanceExportHttpContractTest {

    private static final String PATH = "/admin-api/franchise/finance/exports";
    private static final PostSnapshot FINANCE = new PostSnapshot(21L, 7L, 100L, "store", "finance", null, false, Set.of());

    private final CurrentPost currentPost = mock(CurrentPost.class);
    private final SystemDirectory directory = mock(SystemDirectory.class);
    private final FinanceExportService exportService = mock(FinanceExportService.class);

    private WebApplicationContextRunner context() {
        return new WebApplicationContextRunner()
                .withConfiguration(AutoConfigurations.of(WebMvcAutoConfiguration.class,
                        YudaoWebAutoConfiguration.class, RestTemplateAutoConfiguration.class))
                .withPropertyValues("platform.legacy-design-bridge.enabled=false",
                        "spring.application.name=test", "yudao.web.admin-ui.url=http://localhost")
                .withUserConfiguration(Security.class, ControllerWiring.class)
                .withBean(ApiErrorLogCommonApi.class, () -> mock(ApiErrorLogCommonApi.class))
                .withBean(OperateLogCommonApi.class, () -> mock(OperateLogCommonApi.class))
                .withBean(CurrentPost.class, () -> currentPost)
                .withBean(SystemDirectory.class, () -> directory)
                .withBean("post", PostPermissionEvaluator.class, () -> new PostPermissionEvaluator(currentPost, directory))
                .withBean(FinanceExportService.class, () -> exportService);
    }

    private MockMvc mvc(WebApplicationContext ctx) {
        return MockMvcBuilders.webAppContextSetup(ctx).build();
    }

    @BeforeEach
    void setUp() throws Exception {
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken("admin", null, List.of()));
        when(currentPost.find()).thenReturn(Optional.of(FINANCE));
        when(currentPost.require()).thenReturn(FINANCE);
        when(directory.roleHasPermission("finance", "franchise:fin:query")).thenReturn(true);
        when(exportService.export(any(), any(), eq(100L), eq(7L))).thenAnswer(call -> {
            var columns = FinanceExportService.headerFor(call.getArgument(0));
            return ("\uFEFF" + FinanceExportService.csvRow(new ArrayList<>(columns))).getBytes(StandardCharsets.UTF_8);
        });
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    @Configuration(proxyBeanMethods = false)
    @EnableMethodSecurity
    static class Security {
    }

    /** 经 @Import 交给 Spring 条件求值器，使 Controller 上的 @ConditionalOnProperty 真实生效。 */
    @Configuration(proxyBeanMethods = false)
    @Import(FinanceExportController.class)
    static class ControllerWiring {
    }

    /** 经 @Import 交给 Spring 条件求值器，使 Service 上的 @ConditionalOnProperty 真实生效。 */
    @Configuration(proxyBeanMethods = false)
    @Import(FinanceExportService.class)
    static class ServiceWiring {
    }

    // ===== 端点 / CSV BOM / §8.2 表头 =====

    @Test
    void exportEndpointReturnsCsvWithUtf8BomAndReceiptsHeader() {
        context().run(ctx -> {
            byte[] body = mvc(ctx).perform(post(PATH).param("table", "receipts"))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsByteArray();
            assertThat(body[0]).isEqualTo((byte) 0xEF);
            assertThat(body[1]).isEqualTo((byte) 0xBB);
            assertThat(body[2]).isEqualTo((byte) 0xBF);
            String head = new String(body, 3, Math.min(body.length - 3, 600), StandardCharsets.UTF_8);
            assertThat(head).contains("收款单号", "项目", "客户", "来源类型", "来源单据", "名目",
                    "金额（元）", "状态", "业务日期", "登记时间", "登记人", "收款方式", "交易号",
                    "凭证", "修订版本", "作废原因", "作废人");
        });
    }

    @Test
    void exportResponseCarriesCsvHeadersAndNoStore() {
        context().run(ctx -> mvc(ctx).perform(post(PATH).param("table", "receipts"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .header().string("Content-Type", org.hamcrest.Matchers.containsString("text/csv")))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .header().string("Content-Disposition", org.hamcrest.Matchers.containsString("attachment")))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .header().string("Cache-Control", org.hamcrest.Matchers.containsString("no-store"))));
    }

    // ===== 权限 / 显式参数校验 / 5 万上限 =====

    @Test
    void exportIsPostOnlyReturnsBusinessCode405() {
        context().run(ctx -> mvc(ctx).perform(get(PATH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(405)));
    }

    @Test
    void readPermissionIsRequiredReturnsBusinessCode403() {
        when(directory.roleHasPermission("finance", "franchise:fin:query")).thenReturn(false);
        context().run(ctx -> mvc(ctx).perform(post(PATH).param("table", "receipts"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(403)));
        verifyNoInteractions(exportService);
    }

    @Test
    void illegalTableIsRejectedWithBusinessCode400() {
        context().run(ctx -> mvc(ctx).perform(post(PATH).param("table", "unknown"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(400)));
    }

    @Test
    void reversedDateRangeIsRejectedWithBusinessCode400() {
        context().run(ctx -> mvc(ctx).perform(post(PATH)
                        .param("table", "receipts")
                        .param("receivedDateFrom", "2026-11-10").param("receivedDateTo", "2026-11-01"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(400)));
    }

    @Test
    void illegalRefundDirectionIsRejectedWithBusinessCode400() {
        context().run(ctx -> mvc(ctx).perform(post(PATH)
                        .param("table", "refunds").param("refundDirection", "unknown"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(400)));
    }

    // 5 万行上限由 Service 的 count(*) 前置短路在真实 PG 测试中覆盖
    // （FinanceExportPgIntegrationTest.fiftyThousandRowLimitUsesDedicatedGuard）；
    // HTTP 契约层 Service 为 mock，不做 count 查询，故不在此重复断言。

    @ParameterizedTest
    @CsvSource({
            "receipts, status, 已登记, 收款单号",
            "payments, payDateFrom, 2026-11-01, 付款单号",
            "refunds, refundDirection, client, 退款单号",
            "payables, projectId, 101, 应付单号",
            "reconciliation, month, 2026-11, 月份"
    })
    void adminExportsUseCurrentPostAndForwardFiltersOnce(String table, String filter, String value, String firstColumn) {
        context().run(ctx -> {
            mvc(ctx).perform(post(PATH).param("table", table).param(filter, value)
                            .param("orgId", "999").param("userId", "999"))
                    .andExpect(status().isOk())
                    .andExpect(content().contentTypeCompatibleWith("text/csv"))
                    .andExpect(header().string("Content-Disposition", "attachment; filename=finance-" + table + ".csv"))
                    .andExpect(content().string(org.hamcrest.Matchers.startsWith("\uFEFF\"" + firstColumn + "\"")));
            verify(exportService).export(table, Map.of(filter, value), 100L, 7L);
        });
    }

    @Test
    void exportsHaveNoBareAppOrDoublePrefixedRoute() {
        context().run(ctx -> {
            MockMvc mvc = mvc(ctx);
            for (String prefix : List.of("", "/app-api", "/admin-api/admin-api")) {
                mvc.perform(post(prefix + "/franchise/finance/exports").param("table", "receipts"))
                        .andExpect(jsonPath("$.code").value(404));
            }
            verifyNoInteractions(exportService);
        });
    }

    // ===== 装配负例：@ConditionalOnProperty(havingValue="false") 真实求值 =====

    @Test
    void controllerCarriesBOnlyConditionalAnnotation() {
        ConditionalOnProperty cond = AnnotatedElementUtils.findMergedAnnotation(
                FinanceExportController.class, ConditionalOnProperty.class);
        assertThat(cond).isNotNull();
        assertThat(cond.name()).containsExactly("platform.legacy-design-bridge.enabled");
        assertThat(cond.havingValue()).isEqualTo("false");
        assertThat(cond.matchIfMissing()).isFalse();
    }

    @Test
    void serviceCarriesBOnlyConditionalAnnotation() {
        ConditionalOnProperty cond = AnnotatedElementUtils.findMergedAnnotation(
                FinanceExportService.class, ConditionalOnProperty.class);
        assertThat(cond).isNotNull();
        assertThat(cond.havingValue()).isEqualTo("false");
        assertThat(cond.matchIfMissing()).isFalse();
    }

    // ===== Codex P2①：Controller + Service 均验证 absent / true / false 三档 =====
    // B 独立进程 = false（装配）；旧融合 yudao-server = absent（资源目录零命中）或显式 true（零 bean）。

    /**
     * 构造装配 runner；property 为 null 表示属性缺省（旧融合缺省形态）。
     * preRegisterService=true 仅用于 Controller wiring（补其 @Resource 依赖）；
     * Service wiring 必须 false，否则 withBean 绕过条件注解会让「零 bean」断言假失败。
     */
    private ApplicationContextRunner assemblyRunner(String property, Class<?> wiring, boolean preRegisterService) {
        ApplicationContextRunner runner = new ApplicationContextRunner().withUserConfiguration(wiring);
        if (property != null) {
            runner = runner.withPropertyValues("platform.legacy-design-bridge.enabled=" + property);
        }
        if (preRegisterService) {
            runner = runner.withBean(FinanceExportService.class, () -> mock(FinanceExportService.class));
        }
        return runner
                .withBean(CurrentPost.class, () -> mock(CurrentPost.class))
                // 补齐 Service 的 @Resource 依赖，避免 CommonAnnotationBeanPostProcessor 注入失败
                .withBean(OperateLogCommonApi.class, () -> mock(OperateLogCommonApi.class))
                .withBean(DataSource.class, () -> mock(DataSource.class));
    }

    @Test
    void controllerAbsentPropertyHasNoBean() {
        assemblyRunner(null, ControllerWiring.class, true)
                .run(ctx -> assertThat(ctx).doesNotHaveBean(FinanceExportController.class));
    }

    @Test
    void controllerTruePropertyHasNoBean() {
        assemblyRunner("true", ControllerWiring.class, true)
                .run(ctx -> assertThat(ctx).doesNotHaveBean(FinanceExportController.class));
    }

    @Test
    void controllerFalsePropertyRegistersBean() {
        assemblyRunner("false", ControllerWiring.class, true)
                .run(ctx -> assertThat(ctx).hasSingleBean(FinanceExportController.class));
    }

    @Test
    void serviceAbsentPropertyHasNoBean() {
        assemblyRunner(null, ServiceWiring.class, false)
                .run(ctx -> assertThat(ctx).doesNotHaveBean(FinanceExportService.class));
    }

    @Test
    void serviceTruePropertyHasNoBean() {
        assemblyRunner("true", ServiceWiring.class, false)
                .run(ctx -> assertThat(ctx).doesNotHaveBean(FinanceExportService.class));
    }

    @Test
    void serviceFalsePropertyRegistersBean() {
        assemblyRunner("false", ServiceWiring.class, false)
                .run(ctx -> assertThat(ctx).hasSingleBean(FinanceExportService.class));
    }

    // ===== L1：生产异常链断言（HTTP 200 + code，非异常逃逸） =====

    @Test
    void productionExceptionAdviceReturnsHttp200WithBusinessCode400() {
        context().run(ctx -> mvc(ctx).perform(post(PATH).param("table", "illegal"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(400)));
    }
}
