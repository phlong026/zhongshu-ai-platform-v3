package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngMaterialDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngMaterialMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngSupplyDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngSupplyMapper;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.ENGINEERING_FORBIDDEN;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.PLAN_INVALID;

/** B07 第一段：只预览改期及原供货依据，不生成写入凭证，不改变旧改期接口。 */
@Service
public class EngReschedulePreviewService {
    private final EngProjectService projects;
    private final FrEngPlanNodeMapper nodes;
    private final FrEngMaterialMapper materials;
    private final FrEngSupplyMapper supplies;
    private final JdbcTemplate jdbc;

    public EngReschedulePreviewService(EngProjectService projects, FrEngPlanNodeMapper nodes,
            FrEngMaterialMapper materials, FrEngSupplyMapper supplies, JdbcTemplate jdbc) {
        this.projects = projects;
        this.nodes = nodes;
        this.materials = materials;
        this.supplies = supplies;
        this.jdbc = jdbc;
    }

    public record NodeChange(String nodeId, int nodeIndex, String name,
            LocalDate previousStart, LocalDate previousEnd, LocalDate proposedStart, LocalDate proposedEnd) {}

    public enum MaterialDisposition { UNORDERED_CANDIDATE, KEEP_ORIGINAL, SOURCE_REVIEW }

    public record MaterialChange(String materialId, String nodeId, String name, LocalDate previousRequiredDate,
            LocalDate proposedRequiredDate, LocalDate originalPromiseDate, MaterialDisposition disposition) {}

    public record Preview(String projectId, String constructionPlanToken, boolean previewOnly, long deltaDays,
            List<NodeChange> nodes, List<MaterialChange> materials) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Preview preview(PostSnapshot post, long projectId, int nodeIndex, LocalDate newStart) {
        var project = projects.requireOwned(post, projectId, "reschedule");
        // Defensively protect legacy rows whose project state and closure disagree.
        if (!Set.of(FrEngProjectDO.STATUS_PENDING_START, FrEngProjectDO.STATUS_IN_PROGRESS,
                FrEngProjectDO.STATUS_READY_DELIVER).contains(project.getStatus())) {
            throw exception(ENGINEERING_FORBIDDEN);
        }
        var current = nodes.selectByProject(post.orgId(), projectId);
        var target = current.stream().filter(row -> row.getNodeIndex() == nodeIndex).findFirst()
                .orElseThrow(() -> exception(PLAN_INVALID));
        if (!canMove(target) || newStart == null) {
            throw exception(PLAN_INVALID);
        }
        long delta = ChronoUnit.DAYS.between(target.getStartDate(), newStart);
        String token = EngProjectService.constructionPlanToken(projectId, current);
        if (delta == 0) return new Preview(Long.toString(projectId), token, true, 0, List.of(), List.of());
        try {
            var moved = current.stream().filter(row -> row.getNodeIndex() >= nodeIndex && canMove(row)).toList();
            var movedIDs = moved.stream().map(FrEngPlanNodeDO::getId).collect(Collectors.toSet());
            var changes = moved.stream().map(row -> new NodeChange(row.getId().toString(), row.getNodeIndex(), row.getName(),
                    row.getStartDate(), row.getEndDate(), row.getStartDate().plusDays(delta), row.getEndDate().plusDays(delta))).toList();
            var affected = materials.selectByProject(post.orgId(), projectId).stream()
                    .filter(row -> movedIDs.contains(row.getNodeId()) && row.getRequiredDate() != null)
                    .sorted(Comparator.comparing(FrEngMaterialDO::getNodeId).thenComparing(FrEngMaterialDO::getId)).toList();
            if (affected.isEmpty()) return new Preview(Long.toString(projectId), token, true, delta, changes, List.of());
            var supplyByMaterial = supplies.selectByProject(post.orgId(), projectId).stream()
                    .collect(Collectors.groupingBy(FrEngSupplyDO::getMaterialId));
            Set<Long> tracedMaterials = tracedMaterials(jdbc, post.orgId(), projectId);
            Set<Long> mismatched = mismatchedReferences(jdbc, post.orgId(), projectId);
            var materialChanges = affected.stream().map(row -> materialChange(row,
                    supplyByMaterial.getOrDefault(row.getId(), List.of()), tracedMaterials.contains(row.getId()),
                    mismatched.contains(row.getId()), delta)).toList();
            return new Preview(Long.toString(projectId), token, true, delta, changes, materialChanges);
        } catch (DateTimeException invalidProposal) {
            throw exception(PLAN_INVALID);
        }
    }

    static Set<Long> tracedMaterials(JdbcTemplate jdbc, long companyId, long projectId) {
        return new HashSet<>(jdbc.queryForList("""
                SELECT m.material_id FROM fr_eng_material_movement m
                WHERE m.company_id=? AND m.project_id=?
                UNION
                SELECT s.material_id FROM fr_eng_supply_receipt r
                JOIN fr_eng_supply s ON s.company_id=r.company_id AND s.project_id=r.project_id AND s.id=r.supply_id
                WHERE r.company_id=? AND r.project_id=?
                """, Long.class, companyId, projectId, companyId, projectId));
    }

    static Set<Long> mismatchedReferences(JdbcTemplate jdbc, long companyId, long projectId) {
        // Anchor every lookup to a true material of the authorized project. A
        // mistaken historical link can block candidacy, but never supplies data
        // (or a payable/receipt identity) from another project or company.
        return Set.copyOf(jdbc.queryForList("""
                SELECT m.id
                FROM fr_eng_material m
                WHERE m.company_id=? AND m.project_id=?
                    AND m.required_date IS NOT NULL AND m.status='SUBMITTED'
                    AND (
                        EXISTS (SELECT 1 FROM fr_eng_supply s
                            WHERE s.company_id=m.company_id AND s.material_id=m.id AND s.project_id<>m.project_id)
                        OR EXISTS (SELECT 1 FROM fr_eng_supply s
                            JOIN fr_eng_supply_receipt r ON r.company_id=s.company_id AND r.supply_id=s.id
                            WHERE s.company_id=m.company_id AND s.material_id=m.id AND s.project_id=m.project_id
                                AND r.project_id<>m.project_id)
                        OR EXISTS (SELECT 1 FROM fr_eng_material_movement v
                            WHERE v.company_id=m.company_id AND v.material_id=m.id AND v.project_id<>m.project_id)
                    )
                """, Long.class, companyId, projectId));
    }

    private static boolean canMove(FrEngPlanNodeDO node) {
        return !FrEngPlanNodeDO.STATUS_DONE.equals(node.getStatus()) && node.getStartDate() != null && node.getEndDate() != null;
    }

    static MaterialChange materialChange(FrEngMaterialDO row, List<FrEngSupplyDO> supplyRows,
            boolean hasFlow, boolean mismatched, long delta) {
        FrEngSupplyDO supply = supplyRows.size() == 1 ? supplyRows.get(0) : null;
        MaterialDisposition state;
        if (!FrEngMaterialDO.STATUS_SUBMITTED.equals(row.getStatus())) {
            state = FrEngMaterialDO.STATUS_CANCELLED.equals(row.getStatus()) || hasFlow
                    ? MaterialDisposition.KEEP_ORIGINAL : MaterialDisposition.SOURCE_REVIEW;
        } else if (mismatched || supply == null || row.getQuantity() == null || supply.getQuantity() == null
                || row.getQuantity().signum() <= 0 || row.getQuantity().compareTo(supply.getQuantity()) != 0) {
            // A local promise or movement does not resolve missing, conflicting or wrong-project original evidence.
            state = MaterialDisposition.SOURCE_REVIEW;
        } else if (hasFlow || hasCommittedTerms(supply)) {
            state = MaterialDisposition.KEEP_ORIGINAL;
        } else if (!FrEngSupplyDO.STATUS_PENDING_TERMS.equals(supply.getStatus()) || !Boolean.FALSE.equals(supply.getPaid())) {
            state = MaterialDisposition.SOURCE_REVIEW;
        } else {
            state = MaterialDisposition.UNORDERED_CANDIDATE;
        }
        LocalDate due = row.getRequiredDate();
        return new MaterialChange(row.getId().toString(), row.getNodeId().toString(), row.getName(), due,
                state == MaterialDisposition.UNORDERED_CANDIDATE ? due.plusDays(delta) : due,
                supply == null ? null : supply.getPromiseDate(), state);
    }

    private static boolean hasCommittedTerms(FrEngSupplyDO supply) {
        return FrEngSupplyDO.STATUS_READY_FINANCE.equals(supply.getStatus())
                || FrEngSupplyDO.STATUS_CANCELLED.equals(supply.getStatus())
                || Boolean.TRUE.equals(supply.getPaid()) || supply.getPayableId() != null
                || supply.getTermsAt() != null || supply.getTermsUserId() != null || supply.getPromiseDate() != null
                || present(supply.getSupplier()) || present(supply.getContact()) || present(supply.getBasis())
                || (supply.getUnitPriceCents() != null && supply.getUnitPriceCents() != 0)
                || (supply.getFreightCents() != null && supply.getFreightCents() != 0);
    }

    private static boolean present(String field) {
        return field != null && !field.isBlank();
    }
}
