package cn.iocoder.yudao.module.franchise.sales;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.CALLS_REAL_METHODS;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.util.ReflectionTestUtils.setField;

class SaleReceiptAllocationAmountTest {
    @ParameterizedTest
    @CsvSource({"9007199254740992, 0", "10000, 9007199254740992"})
    void unsafeStageOrCollectedAmountBlocksAllocation(long amount, long collected) {
        // 数据库拒绝超限期次，模拟读取结果以单独验证服务对小程序金额精度的保护。
        var jdbc = mock(JdbcTemplate.class);
        var service = mock(SaleContractService.class, CALLS_REAL_METHODS);
        setField(service, "jdbcTemplate", jdbc);
        var finance = new PostSnapshot(1L, 2L, 3L, "store", "finance", null, false, Set.of());
        when(jdbc.queryForList(anyString(), eq(4L), eq(finance.orgId())))
                .thenReturn(List.of(Map.of("contract_id", 5L, "customer_id", 6L, "amount_cents", amount)));
        when(jdbc.queryForObject(anyString(), eq(Long.class), eq(4L), eq(finance.orgId())))
                .thenReturn(collected);

        assertThat(service.allocationReceiptCandidates(finance, 4L))
                .containsEntry("blocked", true)
                .containsEntry("hint", "合同期次金额暂不可核对，请刷新后重试")
                .containsEntry("items", List.of())
                .doesNotContainKey("remainingCents");
    }
}
