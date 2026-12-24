package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.api.SalePaymentProjectDatesPort;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

@Component
public class SalePaymentProjectDatesAdapter implements SalePaymentProjectDatesPort {

    private final JdbcTemplate jdbc;
    private final FrEngPlanNodeMapper planNodes;

    public SalePaymentProjectDatesAdapter(JdbcTemplate jdbc, FrEngPlanNodeMapper planNodes) {
        this.jdbc = jdbc;
        this.planNodes = planNodes;
    }

    @Override
    public Map<Long, LocalDate> dueDates(long companyId, long contractId, List<Term> terms, LocalDate today) {
        // Prefer the frozen link. Where legacy handovers have no contract link, use the existing active contract
        // lookup within the same company and customer. Multiple projects at the same priority are ambiguous.
        var projects = jdbc.query("""
                SELECT p.id, p.sale_contract_id IS NOT NULL AS linked
                FROM fr_eng_project p
                JOIN fr_sale_contract c ON c.company_id=p.company_id AND c.id=?
                WHERE p.company_id=? AND c.status='SIGNED' AND NOT c.deleted
                  AND p.parent_project_id IS NULL AND p.source_type<>'INCREMENT'
                  AND (p.sale_contract_id=c.id AND (p.customer_id=c.customer_id OR p.customer_id IS NULL)
                    OR p.sale_contract_id IS NULL AND p.source_type='HANDOVER' AND p.customer_id=c.customer_id
                       AND c.id=""" + UnifiedStageAccountPort.PROJECT_CONTRACT + """
                  )
                ORDER BY linked DESC, p.id
                LIMIT 2
                """, (rs, index) -> new ProjectMatch(rs.getLong("id"), rs.getBoolean("linked")), contractId, companyId);
        if (projects.isEmpty() || projects.size() == 2 && projects.get(0).linked() == projects.get(1).linked()) {
            return Map.of();
        }

        var project = projects.get(0);
        List<FrEngPlanNodeDO> nodes = terms.stream().allMatch(Term::afterDelivery)
                ? List.of() : planNodes.selectByProject(companyId, project.id());
        var delivery = project.linked() && terms.stream().anyMatch(Term::afterDelivery)
                ? EngPaymentDates.formalDelivery(jdbc, companyId, project.id(), contractId, today) : null;
        Map<Long, LocalDate> result = new HashMap<>();
        for (var term : terms) {
            // A unique legacy handover without a frozen contract keeps its original completed-node reading.
            LocalDate due = !term.afterDelivery() && ("ON_START".equals(term.trigger()) || "ON_TOPPING".equals(term.trigger())
                    || project.linked() && "LEGACY_TOPPING".equals(term.trigger()))
                    ? EngPaymentDates.formalWorkDate(jdbc, companyId,project.id(),contractId,term.planVersion(),term.trigger(),today)
                    : EngPaymentDates.dueForSales(term, nodes, delivery);
            if (due != null) {
                result.put(term.stageId(), due);
            }
        }
        return result;
    }

    private record ProjectMatch(long id, boolean linked) {
    }
}
