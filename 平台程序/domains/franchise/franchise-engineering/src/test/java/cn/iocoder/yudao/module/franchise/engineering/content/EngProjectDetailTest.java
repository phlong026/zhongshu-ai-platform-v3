package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.api.CommissionQueryPort;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngClosureMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngDocumentDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngDocumentMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectMapper;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class EngProjectDetailTest {
    private final FrEngProjectMapper projects = mock(FrEngProjectMapper.class);
    private final FrEngDocumentMapper documents = mock(FrEngDocumentMapper.class);
    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final SystemDirectory directory = mock(SystemDirectory.class);
    private final CommissionQueryPort commissions = mock(CommissionQueryPort.class);
    private final EngProjectService service = new EngProjectService(projects, documents, null,
            mock(FrEngPlanNodeMapper.class), mock(FrEngClosureMapper.class), null, null, null, null, jdbc, directory);

    EngProjectDetailTest() {
        ReflectionTestUtils.setField(service, "commissionQuery", commissions);
        when(projects.selectById(4L)).thenReturn(new FrEngProjectDO().setId(4L).setCompanyId(1L)
                .setManagerUserId(7L).setAssignedEngineerUserId(8L).setCustomerId(2L)
                .setSourceCustomerHandoverId(5L).setContractTotalCents(12300L));
        when(documents.selectByProject(1L, 4L)).thenReturn(List.of(
                new FrEngDocumentDO().setKind("CUSTOMER_HANDOVER").setName("客户资料"),
                new FrEngDocumentDO().setKind("DOCUMENT").setName("工程笔记")));
        when(commissions.findCustomerHandoverContext(1L, 2L, 5L, 4L))
                .thenReturn(new CommissionQueryPort.HandoverContext("CUSTOMER_DIRECT", 2, null));
    }

    private Map<String, Object> detail(String role, long user) {
        return service.detail(new PostSnapshot(11L, user, 1L, "store", role, null, false, Set.of()), 4L);
    }

    @ParameterizedTest
    @CsvSource({"finance, 9", "finance-lead, 7"})
    void financeCanSeeContractWithoutCustomerPacketEvenWhenUserAlsoManagesProject(String role, long user) {
        var view = detail(role, user);
        assertThat(view).containsEntry("contractTotalCents", 12300L).containsEntry("canReadHandover", false)
                .containsEntry("sourceCustomerHandoverId", null).containsEntry("customerHandoverVersion", null)
                .containsEntry("handoverPaymentPlan", null);
        assertThat(view.get("documents").toString()).contains("工程笔记").doesNotContain("客户资料");
        verifyNoInteractions(commissions);
    }

    @ParameterizedTest
    @CsvSource({"boss, 9", "owner, 9", "project-manager, 7", "engineer, 8"})
    void projectReadersRetainAcceptedHandover(String role, long user) {
        var view = detail(role, user);
        assertThat(view).containsEntry("canReadHandover", true).containsEntry("customerHandoverVersion", 2);
        assertThat(view.get("documents").toString()).contains("客户资料");
    }

    @Test
    void limitedProjectViewDoesNotAddStaffNamesOrCustomerDocuments() {
        var row = new HashMap<String, Object>(Map.of("author_user_id", 7L));
        when(jdbc.queryForList(contains("fr_eng_site_record"), eq(1L), eq(4L))).thenReturn(List.of(row));
        var view = detail("engineer", 9L);
        assertThat(view).containsEntry("canReadHandover", false).containsEntry("documents", List.of())
                .doesNotContainKey("contractTotalCents");
        assertThat(row).doesNotContainKey("author_name");
        verifyNoInteractions(commissions);
    }

    @Test
    void recordedAuthorIsIndependentOfCurrentManagerAndMissingNamesDoNotExposeIds() {
        long author = 9007199254740999L;
        var known = new HashMap<String, Object>(Map.of("author_user_id", author));
        var missing = new HashMap<String, Object>(Map.of("author_user_id", 10L));
        when(jdbc.queryForList(contains("fr_eng_site_record"), eq(1L), eq(4L))).thenReturn(List.of(known, missing));
        when(jdbc.queryForList(contains("pf_command_event"), eq(1L), eq(EngProjectService.AGGREGATE), eq(4L)))
                .thenReturn(List.of(Map.of("actor", 10L, "command", "eng-start")));
        when(directory.usersByIds(Set.of(author, 10L))).thenReturn(List.of(
                new SystemDirectory.UserBrief(author, "周师傅", "", true)));
        var view = detail("engineer", 8L);
        assertThat(known).containsEntry("author_name", "周师傅").containsEntry("author_user_id", Long.toString(author));
        assertThat(missing).containsEntry("author_name", "");
        assertThat(view.get("timelineActors")).isEqualTo(Map.of("eng-start", "经办人未留存"));
        verify(directory).usersByIds(Set.of(author, 10L));
    }
}
