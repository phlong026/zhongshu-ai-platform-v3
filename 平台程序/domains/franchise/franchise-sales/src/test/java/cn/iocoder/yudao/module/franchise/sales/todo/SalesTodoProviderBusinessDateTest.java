package cn.iocoder.yudao.module.franchise.sales.todo;

import cn.iocoder.yudao.module.franchise.sales.SalesPermissions;
import cn.iocoder.yudao.module.franchise.sales.dal.SaleContractMapper;
import cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageMapper;
import cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageMapper.TodoCandidate;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoServiceImpl;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SalesTodoProviderBusinessDateTest {

    private final PostSnapshot post = new PostSnapshot(1, 2, 3, "store", "sales", null, false, Set.of());
    private final SalePaymentStageMapper stages = mock(SalePaymentStageMapper.class);
    private final SystemDirectory directory = mock(SystemDirectory.class);

    @Test
    void refreshSwitchesDatesAtShanghaiMidnightWhileUtcDateStaysTheSame() {
        when(directory.roleHasPermission("sales", SalesPermissions.COLLECT)).thenReturn(true);
        when(stages.selectOwingForTodo(3)).thenReturn(List.of(
                candidate(11, LocalDate.of(2026, 12, 7)),
                candidate(12, LocalDate.of(2026, 12, 8))));
        assertThat(list("2026-12-07T15:59:59Z")).extracting(TodoItem::key).containsExactly("fr-sale:stage-pending:11");
        assertThat(list("2026-12-07T16:00:00Z")).extracting(TodoItem::key).containsExactly("fr-sale:stage-pending:12");
    }

    @Test
    void paymentLinkIdentifiesTheExactStageEvenOutsideTheWorkbenchFormatter() {
        long stageId = 9007199254740993123L;
        when(directory.roleHasPermission("sales", SalesPermissions.COLLECT)).thenReturn(true);
        when(stages.selectOwingForTodo(3)).thenReturn(List.of(candidate(stageId, LocalDate.of(2026, 12, 8))));
        assertThat(list("2026-12-07T16:00:00Z")).singleElement().satisfies(todo -> {
            assertThat(todo.key()).isEqualTo("fr-sale:stage-pending:" + stageId);
            assertThat(todo.appPath()).isEqualTo("/pages/workflow/index?view=contract&id=5&todoStageId=" + stageId);
        });
    }

    @Test
    void salesRoleWithoutCollectionPermissionDoesNotReceivePaymentTodo() {
        when(stages.selectOwingForTodo(3)).thenReturn(List.of(candidate(12, LocalDate.of(2026, 12, 8))));
        assertThat(list("2026-12-07T16:00:00Z")).isEmpty();
    }

    private List<TodoItem> list(String now) {
        var provider = new SalesTodoProvider(mock(SaleContractMapper.class), stages, mock(JdbcTemplate.class), directory,
                Optional.empty(), Clock.fixed(Instant.parse(now), ZoneOffset.UTC));
        var result = new TodoServiceImpl(List.of(provider)).list(post);
        assertThat(result.failedDomains()).isEmpty();
        return result.items();
    }

    private static TodoCandidate candidate(long stageId, LocalDate dueDate) {
        return new TodoCandidate(stageId, 4, 5, "合成回款夹具", "STAGE_1", "首期", "DATE",
                null, dueDate, null, 10_000, null, 1, false);
    }
}
