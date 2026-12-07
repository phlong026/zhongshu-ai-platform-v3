package cn.iocoder.yudao.module.franchise.sales.todo;

import cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX;
import cn.iocoder.yudao.module.franchise.api.SalePaymentProjectDatesPort;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.franchise.sales.SaleContractService;
import cn.iocoder.yudao.module.franchise.sales.SalesPermissions;
import cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO;
import cn.iocoder.yudao.module.franchise.sales.dal.SaleContractMapper;
import cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageMapper;
import cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageMapper.TodoCandidate;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

import static cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO.STATUS_WAIT_SIGN;
import static cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageDO.STAGE_FIRST;
import static cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageDO.STAGE_SIGN_AFTER;

/**
 * 合同待签与当日销售回款。财务到账核实由 CollectionDeclarationTodoProvider 提供。
 */
@Component
public class SalesTodoProvider implements TodoProvider {

    public static final String DOMAIN = "fr-sale";
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");

    private final SaleContractMapper contracts;
    private final SalePaymentStageMapper stages;
    private final JdbcTemplate jdbc;
    private final SystemDirectory directory;
    private final Optional<SalePaymentProjectDatesPort> projectDates;
    private final Clock clock;

    @Autowired
    public SalesTodoProvider(SaleContractMapper contracts, SalePaymentStageMapper stages, JdbcTemplate jdbc,
                             SystemDirectory directory, Optional<SalePaymentProjectDatesPort> projectDates) {
        this(contracts, stages, jdbc, directory, projectDates, Clock.systemUTC());
    }

    SalesTodoProvider(SaleContractMapper contracts, SalePaymentStageMapper stages, JdbcTemplate jdbc,
                      SystemDirectory directory, Optional<SalePaymentProjectDatesPort> projectDates, Clock clock) {
        this.contracts = contracts;
        this.stages = stages;
        this.jdbc = jdbc;
        this.directory = directory;
        this.projectDates = projectDates;
        this.clock = clock;
    }

    @Override
    public String domain() {
        return DOMAIN;
    }

    @Override
    public List<TodoItem> list(PostSnapshot post) {
        if (!FranchiseRoles.has(post, FranchiseRoles.SALES) && !FranchiseRoles.isBoss(post)) {
            return List.of();
        }
        List<TodoItem> items = new ArrayList<>();
        Map<Long, String> names = new HashMap<>();
        jdbc.queryForList("SELECT id,name FROM fr_customer WHERE company_id=?", post.orgId())
                .forEach(row -> names.put(((Number) row.get("id")).longValue(), String.valueOf(row.get("name"))));
        contracts.selectList(new LambdaQueryWrapperX<SaleContractDO>()
                        .eq(SaleContractDO::getCompanyId, post.orgId())
                        .eq(SaleContractDO::getStatus, STATUS_WAIT_SIGN))
                .forEach(c -> items.add(new TodoItem(DOMAIN, DOMAIN + ":contract-sign:" + c.getId(),
                        "合同待签 · " + names.getOrDefault(c.getCustomerId(), "客户资料待补充"),
                        "待签订", c.getTotalCents(), true, null, contractPath(c.getCustomerId()), c.getCreateTime())));
        if (FranchiseRoles.atStore(post) && directory.roleHasPermission(post.roleCode(), SalesPermissions.COLLECT)) {
            items.addAll(todayPayments(post.orgId(), LocalDate.now(clock.withZone(BUSINESS_ZONE))));
        }
        return items;
    }

    private List<TodoItem> todayPayments(long companyId, LocalDate today) {
        var byContract = stages.selectOwingForTodo(companyId).stream().collect(
                Collectors.groupingBy(TodoCandidate::contractId, LinkedHashMap::new, Collectors.toList()));
        List<TodoItem> items = new ArrayList<>();
        byContract.forEach((contractId, candidates) -> {
            var terms = candidates.stream().filter(SalesTodoProvider::usesProjectDate)
                    .map(s -> new SalePaymentProjectDatesPort.Term(s.id(), s.stage(), s.triggerType(), s.triggerNodeIndex()))
                    .toList();
            Map<Long, LocalDate> engineeringDates = terms.isEmpty() ? Map.of()
                    : projectDates.map(port -> port.dueDates(companyId, contractId, terms)).orElseGet(Map::of);
            // Mapper order is contract sequence, then stage ID. Elect a stage only after testing its own due date.
            candidates.stream().filter(s -> today.equals(dueDate(s, engineeringDates)))
                    .findFirst().ifPresent(s -> items.add(new TodoItem(DOMAIN, DOMAIN + ":stage-pending:" + s.id(),
                            "回款待收 · " + SaleContractService.displayLabel(s.stage(), s.label()) + " · " + s.customerName(),
                            "待收款", s.remainingCents(), true, null, contractPath(s.customerId()), s.createTime())));
        });
        return items;
    }

    private static boolean usesProjectDate(TodoCandidate stage) {
        return switch (effectiveTrigger(stage)) {
            case "BEFORE_START", "NODE_COMPLETED", "ON_FINISH", "LEGACY_BASE_DONE", "LEGACY_TOPPING" -> true;
            default -> false;
        };
    }

    private static LocalDate dueDate(TodoCandidate stage, Map<Long, LocalDate> engineeringDates) {
        return switch (effectiveTrigger(stage)) {
            case "ON_SIGN" -> stage.signedDate();
            case "DATE", "MANUAL" -> stage.dueDate();
            default -> engineeringDates.get(stage.id());
        };
    }

    private static String effectiveTrigger(TodoCandidate stage) {
        // Signing terms are backfilled as BEFORE_START. A pre-sign save retains the stage key even in CUSTOM mode.
        if ("BEFORE_START".equals(stage.triggerType())
                && (STAGE_SIGN_AFTER.equals(stage.stage()) || STAGE_FIRST.equals(stage.stage()))) {
            return "ON_SIGN";
        }
        return stage.triggerType();
    }

    private static String contractPath(long customerId) {
        return "/pages/workflow/index?view=contract&id=" + customerId;
    }

}
