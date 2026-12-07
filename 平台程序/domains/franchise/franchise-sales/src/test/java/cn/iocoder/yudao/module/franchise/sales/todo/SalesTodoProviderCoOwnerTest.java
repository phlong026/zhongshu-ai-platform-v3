package cn.iocoder.yudao.module.franchise.sales.todo;

import cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO;
import cn.iocoder.yudao.module.franchise.sales.dal.SaleContractMapper;
import cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageMapper;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import com.baomidou.mybatisplus.core.conditions.Wrapper;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SalesTodoProviderCoOwnerTest {

    @Test
    void differentBossAccountsSeeTheSameStoreScopedContractTodos() {
        SaleContractMapper contracts = mock(SaleContractMapper.class);
        SalePaymentStageMapper stages = mock(SalePaymentStageMapper.class);
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        SaleContractDO contract = new SaleContractDO()
                .setId(7001L).setCompanyId(900L).setCustomerId(77L)
                .setTotalCents(680000L).setStatus(SaleContractDO.STATUS_WAIT_SIGN)
                .setCreateTime(OffsetDateTime.parse("2026-12-01T09:00:00Z"));
        when(contracts.selectList(ArgumentMatchers.<Wrapper<SaleContractDO>>any())).thenReturn(List.of(contract));
        when(jdbc.queryForList(ArgumentMatchers.anyString(), ArgumentMatchers.<Object[]>any()))
                .thenReturn(List.of(Map.of("id", 77L, "name", "共同客户")));

        SalesTodoProvider provider = new SalesTodoProvider(contracts, stages, jdbc,
                mock(SystemDirectory.class), Optional.empty());
        PostSnapshot primary = new PostSnapshot(101L, 1001L, 900L, "store", "boss", null, false, Set.of());
        PostSnapshot coOwner = new PostSnapshot(102L, 1002L, 900L, "store", "boss", null, false, Set.of());

        List<TodoItem> primaryTodos = provider.list(primary);
        List<TodoItem> coOwnerTodos = provider.list(coOwner);

        assertThat(primary.userId()).isNotEqualTo(coOwner.userId());
        assertThat(primary.orgId()).isEqualTo(coOwner.orgId());
        assertThat(primaryTodos).extracting(TodoItem::key).containsExactly("fr-sale:contract-sign:7001");
        assertThat(coOwnerTodos).extracting(TodoItem::key).containsExactlyElementsOf(
                primaryTodos.stream().map(TodoItem::key).toList());
        assertThat(coOwnerTodos.get(0).title()).contains("共同客户");
    }
}
