package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.hutool.core.util.StrUtil;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.api.EngineeringLedgerQueryPort;
import cn.iocoder.yudao.module.franchise.api.EngineeringPayablePort;
import cn.iocoder.yudao.module.franchise.api.MaterialReturnSettlementStatusPort;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngMaterialDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngMaterialMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngMaterialMovementDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngMaterialMovementMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngSupplyDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngSupplyMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngSupplyReceiptDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngSupplyReceiptMapper;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception0;
import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.IDEMPOTENCY_KEY_REUSED;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.*;

/**
 * 材料四实体链（D-6）：计划（计划单分组）→ 供应 terms（采购金额=terms 码，经 PayablePort 生成 finance 应付；
 * 已付款后金额/凭据锁死只能补证 004）→ 到货（流水唯一 005；◆质检/差异自动补发）→ ◆去向。
 * 调整边界：0=取消、不得少于已到货、节点完成后不得加大（004）。
 */
@Service
public class EngMaterialService {

    public static final String AGGREGATE = "fr-eng-project";

    private final EngProjectService projectService;
    private final FrEngProjectMapper projects;
    private final FrEngPlanNodeMapper planNodes;
    private final FrEngMaterialMapper materials;
    private final FrEngSupplyMapper supplies;
    private final FrEngSupplyReceiptMapper supplyReceipts;
    private final FrEngMaterialMovementMapper movements;
    private final FranchiseCommands commands;
    private final EngineeringPayablePort payables;
    private final EngineeringLedgerQueryPort ledger;
    @org.springframework.beans.factory.annotation.Autowired(required=false)
    private MaterialReturnSettlementStatusPort materialReturnSettlements;
    private final org.springframework.jdbc.core.JdbcTemplate jdbcTemplate;
    private final EngPlanService planService; // M07-T04 批次#36：到货凭据域侧校验复用（同包）

    public EngMaterialService(EngProjectService projectService, FrEngProjectMapper projects,
                              FrEngPlanNodeMapper planNodes, FrEngMaterialMapper materials,
                              FrEngSupplyMapper supplies, FrEngSupplyReceiptMapper supplyReceipts,
                              FrEngMaterialMovementMapper movements, FranchiseCommands commands,
                              EngineeringPayablePort payables, EngineeringLedgerQueryPort ledger,
                              org.springframework.jdbc.core.JdbcTemplate jdbcTemplate,
                              EngPlanService planService) {
        this.projectService = projectService;
        this.jdbcTemplate = jdbcTemplate;
        this.projects = projects;
        this.planNodes = planNodes;
        this.materials = materials;
        this.supplies = supplies;
        this.supplyReceipts = supplyReceipts;
        this.movements = movements;
        this.commands = commands;
        this.payables = payables;
        this.ledger = ledger;
        this.planService = planService;
    }

    public record PlanLine(String name, String spec, String unit, BigDecimal quantity) {
    }

    public record PlanCommand(long nodeId, LocalDate due, List<PlanLine> lines, String note, List<String> usageAreas,
                              List<Long> photoAssetIds) {
        public PlanCommand(long nodeId, LocalDate due, List<PlanLine> lines, String note, List<String> usageAreas) {
            this(nodeId, due, lines, note, usageAreas, List.of());
        }

        public PlanCommand(long nodeId, LocalDate due, List<PlanLine> lines, String note) {
            this(nodeId, due, lines, note, List.of());
        }
    }

    public record AdjustCommand(BigDecimal quantity, String reason) {
    }

    public record TermsCommand(String supplier, BigDecimal unitPrice, BigDecimal freight,
                               String contact, LocalDate promiseDate, String basis,
                               BigDecimal expectedQuantity, String termsVersion) {
        public TermsCommand(String supplier, BigDecimal unitPrice, BigDecimal freight, String contact,
                            LocalDate promiseDate, String basis) {
            this(supplier, unitPrice, freight, contact, promiseDate, basis, null, null);
        }
    }

    public record ArrivalCommand(Long parentReceiptId, BigDecimal expected, BigDecimal actual,
                                 String quality, String transactionNo, Long fileAssetId,
                                 LocalDate occurredAt, String note,
                                 Map<String, Object> qualityResolution) {
    }

    public record ArrivalCorrectionCommand(BigDecimal actual, String reason) {
    }

    public record MovementCommand(long materialId, String kind, BigDecimal quantity,
                                  String note, Long receiverUserId) {
    }

    // ===================== 计划提交（每次提交一个计划单分组） =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> submitPlan(PostSnapshot post, long projectId, PlanCommand cmd, String idempotencyKey) {
        projectService.requireProject(post, projectId);
        projects.lockById(projectId);
        FrEngProjectDO project = projectService.requireOwned(post, projectId, "materials");
        if (cmd.due() == null) {
            throw exception(ENGINEERING_INPUT_INVALID, "请填写需到货日期");
        }
        List<PlanLine> lines = cmd.lines() == null ? List.of() : cmd.lines().stream()
                .filter(l -> l != null && StrUtil.isNotBlank(l.name()))
                .map(EngMaterialService::normalizedPlanLine).toList();
        if (lines.isEmpty()) {
            requireNamedPlanRows(cmd.lines());
            throw exception(ENGINEERING_INPUT_INVALID, "请填写材料清单");
        }
        List<String> usageAreas = normalizeUsageAreas(cmd.usageAreas());
        List<Long> photos = cmd.photoAssetIds() == null ? List.of() : cmd.photoAssetIds();
        if (photos.size() > 9 || photos.stream().anyMatch(photo -> photo == null || photo <= 0)
                || photos.stream().distinct().count() != photos.size()) {
            throw exception(ENGINEERING_INPUT_INVALID, "请选择不重复的材料图片，最多9张");
        }
        var previous = commands.previous(post, idempotencyKey, "eng-material-plan", projectId);
        if (previous.isPresent()) {
            var event = previous.get();
            if (!AGGREGATE.equals(event.getAggregateType())) throw exception(IDEMPOTENCY_KEY_REUSED);
            var recorded = JsonUtils.parseTree(event.getPayload());
            long planId;
            if (recorded.has("materialPlanId")) {
                planId = recorded.get("materialPlanId").asLong();
                commands.replayed(post, idempotencyKey, planSubmission(planId, projectId, cmd, lines, usageAreas, photos));
            } else {
                if (!usageAreas.isEmpty() || !photos.isEmpty()) throw exception(IDEMPOTENCY_KEY_REUSED);
                commands.replayed(post, idempotencyKey, legacyPlanPayload(cmd));
                planId = verifiedLegacyPlan(post.orgId(), projectId, cmd, lines);
            }
            return submittedPlan(post, projectId, planId);
        }
        // 原键先按当时的归一化指纹核对；新请求不得在过滤掉半填行后只下其余材料。
        requireNamedPlanRows(cmd.lines());
        FrEngPlanNodeDO node = planNodes.selectByProject(post.orgId(), projectId).stream()
                .filter(n -> n.getId() == cmd.nodeId()).findFirst()
                .orElseThrow(() -> exception(ENGINEERING_INPUT_INVALID, "请选择本项目的施工节点"));
        if ("START".equals(node.getMilestone()) || FrEngPlanNodeDO.STATUS_DONE.equals(node.getStatus())) {
            throw exception(ENGINEERING_INPUT_INVALID, "请选择未完成的施工节点");
        }
        for (Long photo : photos) planService.requireValidAsset(post, photo, Set.of("ENG_SITE_PHOTO"), "材料图片");
        // After replay/line validation, before the very first formal purchase; never gate opening, drafts or adjustments.
        String budget = EngMaterialBudgetService.state(jdbcTemplate,post.orgId(),projectId);
        if (!Set.of("CONFIRMED","PENDING","LEGACY").contains(budget)) {
            throw exception(ENGINEERING_INPUT_INVALID,"请先在开工准备或材料页确认材料预算，看不到入口请更新小程序");
        }
        long planId = cn.hutool.core.util.IdUtil.getSnowflakeNextId();
        String usageAreasJson = usageAreas.isEmpty() ? null : JsonUtils.toJsonString(usageAreas);
        for (PlanLine line : lines) {
            FrEngMaterialDO material = new FrEngMaterialDO().setCompanyId(post.orgId())
                    .setProjectId(projectId).setMaterialPlanId(planId).setNodeId(cmd.nodeId())
                    .setName(line.name()).setSpec(line.spec()).setUnit(line.unit()).setQuantity(line.quantity())
                    .setRequiredDate(cmd.due()).setUsageAreas(usageAreasJson).setStatus(FrEngMaterialDO.STATUS_SUBMITTED);
            materials.insert(material);
            supplies.insert(new FrEngSupplyDO().setCompanyId(post.orgId()).setProjectId(projectId)
                    .setMaterialId(material.getId()).setQuantity(line.quantity())
                    .setUnitPriceCents(0L).setFreightCents(0L).setPayer(FrEngSupplyDO.PAYER_STORE)
                    .setStatus(FrEngSupplyDO.STATUS_PENDING_TERMS).setPaid(false));
        }
        commands.record(post, AGGREGATE, projectId,
                projectService.bumpRevision(post, project),
                "eng-material-plan", planSubmission(planId, projectId, cmd, lines, usageAreas, photos), idempotencyKey);
        return submittedPlan(post, projectId, planId);
    }

    private Map<String, Object> submittedPlan(PostSnapshot post, long projectId, long planId) {
        Map<String, Object> view = summary(post, projectId, planId);
        view.put("materialPlanId", planId);
        return view;
    }

    private static void requireNamedPlanRows(List<PlanLine> rows) {
        if (rows == null) return;
        for (int index = 0; index < rows.size(); index++) {
            PlanLine row = rows.get(index);
            if (row == null || StrUtil.isNotBlank(row.name())) continue;
            String unit = StrUtil.trimToEmpty(row.unit());
            // 小程序初始空白行带默认单位“包”，但数量 0、规格或自选单位均代表已输入。
            if (row.quantity() != null || StrUtil.isNotBlank(row.spec()) || (!unit.isEmpty() && !"包".equals(unit))) {
                throw exception(ENGINEERING_INPUT_INVALID, "第" + (index + 1) + "行请填写材料名称");
            }
        }
    }

    private static PlanLine normalizedPlanLine(PlanLine line) {
        String unit = StrUtil.trimToEmpty(line.unit());
        if (unit.isEmpty()) throw exception(ENGINEERING_INPUT_INVALID, "请填写材料单位");
        if (unit.codePointCount(0, unit.length()) > 16) {
            throw exception(ENGINEERING_INPUT_INVALID, "材料单位最多填写16个字符");
        }
        return new PlanLine(StrUtil.trim(line.name()), StrUtil.nullToEmpty(line.spec()),
                unit, EngGuard.requireQuantity(line.quantity()));
    }

    private static List<String> normalizeUsageAreas(List<String> usageAreas) {
        if (usageAreas == null) return List.of();
        if (usageAreas.size() > 32) throw exception(ENGINEERING_INPUT_INVALID, "使用部位最多填写32项");
        List<String> areas = usageAreas.stream().map(StrUtil::trimToEmpty).filter(StrUtil::isNotBlank).distinct().toList();
        if (areas.stream().anyMatch(area -> area.codePointCount(0, area.length()) > 32)) {
            throw exception(ENGINEERING_INPUT_INVALID, "每个使用部位最多填写32个字符");
        }
        return areas;
    }

    private record PlanSubmission(long materialPlanId, long projectId, long nodeId, String due,
                                  List<PlanLine> lines, String note,
                                  @JsonInclude(JsonInclude.Include.NON_EMPTY) List<String> usageAreas,
                                  @JsonInclude(JsonInclude.Include.NON_EMPTY) List<String> photoAssetIds) {}

    private static PlanSubmission planSubmission(long planId, long projectId, PlanCommand cmd, List<PlanLine> lines,
                                                 List<String> usageAreas, List<Long> photos) {
        return new PlanSubmission(planId, projectId, cmd.nodeId(), cmd.due().toString(), lines,
                StrUtil.trimToEmpty(cmd.note()), usageAreas, photos.stream().map(String::valueOf).toList());
    }

    private long verifiedLegacyPlan(long orgId, long projectId, PlanCommand cmd, List<PlanLine> lines) {
        // Old events lack a batch ID. Ignore batches already linked to newer events.
        // A matching description alone cannot distinguish two historical orders for the same node and date.
        List<Long> candidates = jdbcTemplate.queryForList("""
                SELECT DISTINCT m.material_plan_id FROM fr_eng_material m
                WHERE m.company_id=? AND m.project_id=? AND m.node_id=? AND m.required_date=?
                  AND NOT EXISTS (
                    SELECT 1 FROM pf_command_event e
                    WHERE e.domain='franchise' AND e.org_id=m.company_id AND e.aggregate_id=m.project_id
                      AND e.aggregate_type='fr-eng-project' AND e.command='eng-material-plan'
                      AND e.payload::jsonb->>'materialPlanId'=m.material_plan_id::text)
                """, Long.class, orgId, projectId, cmd.nodeId(), cmd.due());
        if (candidates.size() != 1 || StrUtil.isNotBlank(cmd.note())) {
            throw exception(ENGINEERING_INPUT_INVALID, "旧版计划缺少批次或备注留痕，请核对原材料计划");
        }
        long planId = candidates.get(0);
        Boolean adjusted = jdbcTemplate.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM pf_command_event e JOIN fr_eng_material m
                    ON m.company_id=e.org_id AND m.project_id=e.aggregate_id
                    AND m.id::text=e.payload::jsonb->>'materialId'
                    WHERE e.domain='franchise' AND e.org_id=? AND e.aggregate_id=?
                      AND e.aggregate_type='fr-eng-project' AND e.command='eng-material-adjust'
                      AND m.material_plan_id=?)
                """, Boolean.class, orgId, projectId, planId);
        if (Boolean.TRUE.equals(adjusted)) {
            throw exception(ENGINEERING_INPUT_INVALID, "旧版材料计划数量已有调整，请核对原计划");
        }
        List<PlanLine> saved = materials.selectByPlan(orgId, planId).stream()
                .sorted(Comparator.comparing(FrEngMaterialDO::getId))
                .map(m -> normalizedPlanLine(new PlanLine(m.getName(), m.getSpec(), m.getUnit(), m.getQuantity())))
                .toList();
        if (!saved.equals(lines)) throw exception(IDEMPOTENCY_KEY_REUSED);
        return planId;
    }

    private static Map<String, Object> legacyPlanPayload(PlanCommand cmd) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("nodeId", cmd.nodeId());
        m.put("due", cmd.due() == null ? null : cmd.due().toString());
        m.put("lineCount", cmd.lines() == null ? 0 : cmd.lines().size());
        return m;
    }

    // ===================== 需用数量调整（0=取消；边界 004） =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> adjust(PostSnapshot post, long materialId, AdjustCommand cmd, String idempotencyKey) {
        FrEngMaterialDO material = materials.selectById(materialId);
        if (material == null || material.getCompanyId() != post.orgId()) {
            throw exception(ENGINEERING_INPUT_INVALID, "材料不存在");
        }
        // 材料调整、到货和节点完成共用项目行锁；锁后重新读取，避免用等待前的旧数量继续写入。
        projects.lockById(material.getProjectId());
        material = materials.selectById(materialId);
        if (material == null || material.getCompanyId() != post.orgId()) {
            throw exception(ENGINEERING_INPUT_INVALID, "材料不存在");
        }
        FrEngProjectDO project = projectService.requireOwned(post, material.getProjectId(), "materials");
        // 供应条款与材料调整共享供应事项行锁；数量变化后的财务金额由 TERMS 权限的财务人员复核。
        jdbcTemplate.queryForList("SELECT id FROM fr_eng_supply WHERE company_id=? AND material_id=? FOR UPDATE",
                Long.class, post.orgId(), materialId);
        FrEngSupplyDO supply = supplies.selectByMaterial(post.orgId(), materialId);
        if (supply == null) {
            throw exception(ENGINEERING_INPUT_INVALID, "供应事项不存在");
        }
        // M07-T01/I02：replay 与 record 必须共用同一份规范化输入，避免重试摘要漂移。
        var canonical = new java.util.LinkedHashMap<String, Object>();
        canonical.put("materialId", materialId);
        canonical.put("quantity", cmd.quantity() == null ? null : cmd.quantity().toPlainString());
        canonical.put("reason", cmd.reason() == null ? "" : cmd.reason().trim());
        var replayed = commands.replayed(post, idempotencyKey, canonical);
        if (replayed.isPresent()) {
            return summary(post, material.getProjectId(), material.getMaterialPlanId());
        }
        if (StrUtil.isBlank(cmd.reason())) {
            throw exception(ENGINEERING_INPUT_INVALID, "请填写调整原因");
        }
        BigDecimal target = cmd.quantity();
        if (target == null || target.scale() > 3 || target.compareTo(new BigDecimal("10000000")) > 0
                || target.compareTo(BigDecimal.ZERO) < 0) {
            throw exception(ENGINEERING_INPUT_INVALID, "请填写有效需用数量");
        }
        BigDecimal previousQuantity = material.getQuantity();
        if (target.compareTo(previousQuantity) == 0) {
            throw exception(ENGINEERING_INPUT_INVALID, "调整后数量与原值相同");
        }
        // 已付款锁定（蓝本 paidOut：交财务在原付款事项处理）。
        requireNotPaid(post, supply);
        BigDecimal received = qualifiedMaterialQuantity(post, supply);
        if (target.add(new BigDecimal("0.0001")).compareTo(received) < 0) {
            throw exception0(MATERIAL_INVALID.getCode(), "{}合格实收{}，需用数量不能少于已收数量",
                    material.getName(), quantityWithUnit(material, received));
        }
        FrEngPlanNodeDO planNode = planNodes.selectById(material.getNodeId());
        if (planNode != null && FrEngPlanNodeDO.STATUS_DONE.equals(planNode.getStatus())
                && target.compareTo(previousQuantity) > 0) {
            throw exception0(MATERIAL_INVALID.getCode(), "本计划所属节点已完成，加大需用数量请先撤回节点完成");
        }

        Long payableBefore = null;
        Long payableAfter = null;
        if (supply.getPayableId() != null) {
            var payableRows = jdbcTemplate.queryForList(
                    "SELECT total_cents FROM fr_fin_payable WHERE id=? AND company_id=? AND NOT deleted",
                    supply.getPayableId(), post.orgId());
            if (!payableRows.isEmpty()) {
                payableBefore = ((Number) payableRows.get(0).get("total_cents")).longValue();
                payableAfter = payableBefore;
            }
        }
        // 工程数量调整只更新实物需求。已有应付时先进入待财务复核，采购条款由具备 TERMS 权限的财务人员重新确认。
        // 这里不改写财务应付金额，避免工程写权限直接改变付款上限。
        if (target.compareTo(BigDecimal.ZERO) > 0 && supply.getPayableId() != null) {
            payableAfter = payableBefore;
        }

        materials.updateById(new FrEngMaterialDO().setId(materialId).setQuantity(target)
                .setStatus(target.compareTo(BigDecimal.ZERO) == 0
                        ? FrEngMaterialDO.STATUS_CANCELLED : FrEngMaterialDO.STATUS_SUBMITTED));
        String nextSupplyStatus = target.compareTo(BigDecimal.ZERO) == 0
                ? FrEngSupplyDO.STATUS_CANCELLED : FrEngSupplyDO.STATUS_PENDING_TERMS;
        supplies.updateById(new FrEngSupplyDO().setId(supply.getId()).setQuantity(target).setStatus(nextSupplyStatus));

        jdbcTemplate.update("""
                INSERT INTO fr_eng_material_adjustment
                    (id,company_id,project_id,material_id,supply_id,from_quantity,to_quantity,reason,
                     payable_before_cents,payable_after_cents,author_user_id)
                VALUES (?,?,?,?,?,?,?,?,?,?,?)
                """, cn.hutool.core.util.IdUtil.getSnowflakeNextId(), post.orgId(), material.getProjectId(),
                materialId, supply.getId(), previousQuantity, target, StrUtil.trim(cmd.reason()),
                payableBefore, payableAfter, post.userId());

        commands.record(post, AGGREGATE, material.getProjectId(),
                projectService.bumpRevision(post, project),
                "eng-material-adjust", canonical, idempotencyKey);
        return summary(post, material.getProjectId(), material.getMaterialPlanId());
    }

    // ===================== 采购金额 terms（terms 码；经 PayablePort 生成 finance 应付） =====================

    private String lockTermsKey(PostSnapshot post,String idempotencyKey) {
        idempotencyKey=commands.requireIdempotencyKey(idempotencyKey);
        long lockKey=cn.iocoder.yudao.module.franchise.org.FranchiseCommandKeys.lockKey(
                new cn.iocoder.yudao.module.franchise.org.FranchiseCommandKeys.PostKeyScope("franchise",post.userId()),idempotencyKey);
        jdbcTemplate.queryForObject("SELECT 1 FROM (SELECT pg_advisory_xact_lock(?)) s",Integer.class,lockKey);
        return idempotencyKey;
    }

    /** Wait for an in-flight original; a miss must never perform the purchase or register another payable. */
    @Transactional(readOnly = true)
    public Map<String,Object> termsReceipt(PostSnapshot post,long supplyId,TermsCommand cmd,String key) {
        String original=lockTermsKey(post,key);
        var supply=supplies.selectById(supplyId);
        if(supply==null || supply.getCompanyId()!=post.orgId())
            throw exception(ENGINEERING_INPUT_INVALID,"供应事项不存在");
        var seen=commands.replayed(post,original,termsPayload(supplyId,cmd));
        if(seen.isPresent() && (!java.util.Set.of("eng-material-terms", "eng-material-terms-replay").contains(seen.get().getCommand())
                || !java.util.Objects.equals(seen.get().getAggregateId(),supply.getProjectId())))
            throw exception(IDEMPOTENCY_KEY_REUSED);
        return Map.of("supplyId",Long.toString(supplyId),"recorded",seen.isPresent());
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> terms(PostSnapshot post, long supplyId, TermsCommand cmd, String idempotencyKey) {
        idempotencyKey=lockTermsKey(post,idempotencyKey);
        // 与 adjust() 统一采用“项目行 → 供应事项行”的锁顺序，避免条款更新与数量调整互相等待。
        FrEngSupplyDO candidate = supplies.selectById(supplyId);
        if (candidate == null || candidate.getCompanyId() != post.orgId()) {
            throw exception(ENGINEERING_INPUT_INVALID, "供应事项不存在");
        }
        projects.lockById(candidate.getProjectId());
        jdbcTemplate.queryForList("SELECT id FROM fr_eng_supply WHERE id=? AND company_id=? FOR UPDATE",supplyId,post.orgId());
        FrEngSupplyDO supply = supplies.selectById(supplyId);
        if (supply == null || supply.getCompanyId() != post.orgId()
                || !java.util.Objects.equals(supply.getProjectId(), candidate.getProjectId())) {
            throw exception(ENGINEERING_INPUT_INVALID, "供应事项已变化，请重新加载后办理");
        }
        FrEngProjectDO project = projects.selectById(supply.getProjectId());
        if (project == null || project.getCompanyId() != post.orgId()) {
            throw exception(ENGINEERING_INPUT_INVALID, "工程不存在");
        }
        EngGuard.requireActionAllowed(projectService.closureOf(post, supply.getProjectId()), "material-terms");
        var replayed = commands.replayed(post, idempotencyKey, termsPayload(supplyId, cmd));
        if (replayed.isPresent()) {
            return supplyView(post, supply);
        }
        if (StrUtil.isBlank(cmd.supplier()) || cmd.unitPrice() == null || StrUtil.isBlank(cmd.basis())) {
            throw exception(ENGINEERING_INPUT_INVALID, "请填写实际供应方、单价与采购凭据");
        }
        long unitPrice = EngGuard.requirePositiveCents(cmd.unitPrice());
        long freight = cmd.freight() == null || cmd.freight().compareTo(BigDecimal.ZERO) == 0 ? 0
                : EngGuard.requirePositiveCents(cmd.freight());
        FrEngMaterialDO material = materials.selectById(supply.getMaterialId());
        if (material == null || FrEngMaterialDO.STATUS_CANCELLED.equals(material.getStatus())) {
            throw exception(ENGINEERING_INPUT_INVALID, "材料已取消，无需记录采购金额");
        }
        if (!java.util.Objects.equals(material.getCompanyId(), post.orgId())
                || !java.util.Objects.equals(material.getProjectId(), supply.getProjectId())
                || material.getQuantity().compareTo(supply.getQuantity()) != 0) {
            throw exception(ENGINEERING_INPUT_INVALID, "请复核采购数量及原供应事项");
        }
        // 先重放再核版本。旧页面只允许未经过调量、尚未核价的首次采购；历史同键回执不受影响。
        if (cmd.termsVersion() != null || cmd.expectedQuantity() != null) {
            long edits = adjustmentCounts(post.orgId(), project.getId()).getOrDefault(material.getId(), 0L);
            boolean pristineLegacy = "".equals(cmd.termsVersion()) && cmd.expectedQuantity() == null
                    && edits == 0 && supply.getTermsAt() == null && supply.getPayableId() == null;
            if (!pristineLegacy && (cmd.expectedQuantity() == null
                    || material.getQuantity().compareTo(cmd.expectedQuantity()) != 0
                    || !termsVersion(material, supply, edits).equals(cmd.termsVersion()))) {
                throw exception(ENGINEERING_INPUT_INVALID, "供应事项已变化，请复核采购数量和条款后再保存");
            }
        }
        // 已付款锁定：金额/凭据沿用原值（蓝本 :64）
        if (supply.getPayableId() != null && ledger.hasActivePayment(post, supply.getPayableId())) {
            boolean same = supply.getUnitPriceCents() != null && supply.getUnitPriceCents() == unitPrice
                    && supply.getFreightCents() != null && supply.getFreightCents() == freight
                    && cmd.supplier().equals(supply.getSupplier())
                    && StrUtil.nullToEmpty(cmd.basis()).equals(StrUtil.nullToEmpty(supply.getBasis()));
            if (!same) {
                throw exception0(MATERIAL_INVALID.getCode(), "已有付款，请沿用原采购金额和凭据，补证请在原付款事项办理");
            }
            commands.record(post, AGGREGATE, supply.getProjectId(),
                projectService.bumpRevision(post, projectService.requireProject(post, supply.getProjectId())),
                "eng-material-terms-replay",
                    termsPayload(supplyId, cmd), idempotencyKey);
            return supplyView(post, supply);
        }
        // 应付=单价×数量+运费（数量三位小数→分，HALF_UP）
        long amountCents = BigDecimal.valueOf(unitPrice).multiply(material.getQuantity())
                .setScale(0, java.math.RoundingMode.HALF_UP).longValueExact() + freight;
        String sourceRef = "engineering-payable:" + supply.getProjectId() + ":" + supplyId;
        var payableCommand=new EngineeringPayablePort.PayableCommand(
                supply.getProjectId(), sourceRef, StrUtil.trim(cmd.supplier()), amountCents, StrUtil.trim(cmd.basis()));
        long payableId;
        if(supply.getPayableId()==null) payableId=payables.registerPayable(post,payableCommand);
        else {
            payableId=supply.getPayableId();
            payables.updateUnpaid(post,payableId,payableCommand,"eng-terms:"+cn.hutool.crypto.digest.DigestUtil.sha256Hex(idempotencyKey));
        }
        supplies.update(new FrEngSupplyDO().setSupplier(StrUtil.trim(cmd.supplier())).setContact(StrUtil.nullToEmpty(cmd.contact()))
                .setUnitPriceCents(unitPrice).setFreightCents(freight)
                .setBasis(StrUtil.trim(cmd.basis())).setPayer(FrEngSupplyDO.PAYER_STORE)
                .setStatus(FrEngSupplyDO.STATUS_READY_FINANCE)
                .setTermsUserId(post.userId()).setTermsAt(java.time.OffsetDateTime.now())
                .setPayableId(payableId).setPaid(false),
                new com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper<FrEngSupplyDO>()
                        .eq(FrEngSupplyDO::getId, supplyId).eq(FrEngSupplyDO::getCompanyId, post.orgId())
                        .set(FrEngSupplyDO::getPromiseDate, cmd.promiseDate()));
        commands.record(post, AGGREGATE, supply.getProjectId(),
                projectService.bumpRevision(post, project),
                "eng-material-terms", termsPayload(supplyId, cmd), idempotencyKey);
        return supplyView(post, supplies.selectById(supplyId));
    }

    /** 质检处置中的编号兼容小程序字符串及整数输入。 */
    private static long resolutionId(Map<String, Object> resolution, String field) {
        try {
            return Long.parseLong(String.valueOf(resolution.get(field)).trim());
        } catch (NumberFormatException invalid) {
            throw exception(ENGINEERING_INPUT_INVALID, "质检处置缺少有效的批次或凭证");
        }
    }

    // 一次批量查询，数量改回原值时历史调整仍使旧版本失效，不以整个项目版本误伤同批其他材料。
    private Map<Long, Long> adjustmentCounts(long orgId, long projectId) {
        return jdbcTemplate.query("""
                SELECT material_id, count(*) FROM fr_eng_material_adjustment
                WHERE company_id=? AND project_id=? GROUP BY material_id
                """, rs -> {
            Map<Long, Long> result = new LinkedHashMap<>();
            while (rs.next()) result.put(rs.getLong(1),rs.getLong(2));
            return result;
        },orgId,projectId);
    }

    private static String termsVersion(FrEngMaterialDO material, FrEngSupplyDO supply, long edits) {
        return cn.hutool.crypto.digest.DigestUtil.sha256Hex(JsonUtils.toJsonString(java.util.Arrays.asList(
                material.getCompanyId(), material.getProjectId(), material.getId(), supply.getId(),
                material.getQuantity().stripTrailingZeros().toPlainString(), edits, supply.getStatus(),
                supply.getTermsAt() == null ? null : supply.getTermsAt().toInstant().toString(),
                supply.getSupplier(), supply.getUnitPriceCents(), supply.getFreightCents(),
                supply.getPromiseDate(), supply.getPayableId(), supply.getBasis())));
    }

    private static Map<String, Object> termsPayload(long supplyId, TermsCommand cmd) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("supplyId", supplyId);
        if (cmd.expectedQuantity()!=null || StrUtil.isNotBlank(cmd.termsVersion())) {
            m.put("expectedQuantity", cmd.expectedQuantity()==null ? null : cmd.expectedQuantity().stripTrailingZeros().toPlainString());
            m.put("termsVersion",cmd.termsVersion());
        }
        m.put("supplier", StrUtil.trim(cmd.supplier()));
        m.put("unitPrice", cmd.unitPrice() == null ? null : cmd.unitPrice().stripTrailingZeros().toPlainString());
        m.put("freight", cmd.freight() == null ? "0" : cmd.freight().stripTrailingZeros().toPlainString());
        m.put("basis",StrUtil.trim(cmd.basis()));
        m.put("contact",StrUtil.nullToEmpty(cmd.contact()));
        m.put("promiseDate",cmd.promiseDate()==null?null:cmd.promiseDate().toString());
        return m;
    }

    // ===================== 到货（流水唯一 005；◆质检/差异自动补发） =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> arrival(PostSnapshot post, long supplyId, ArrivalCommand cmd, String idempotencyKey) {
        FrEngSupplyDO supply = supplies.selectById(supplyId);
        if (supply == null || supply.getCompanyId() != post.orgId()) {
            throw exception(ENGINEERING_INPUT_INVALID, "供应事项不存在");
        }
        projects.lockById(supply.getProjectId());
        supply = supplies.selectById(supplyId);
        if (supply == null || supply.getCompanyId() != post.orgId()) {
            throw exception(ENGINEERING_INPUT_INVALID, "供应事项不存在");
        }
        projectService.requireOwned(post, supply.getProjectId(), "materials");
        // 分支判定+payload 归一先于重放：重放输入=落账输入，三形态同形（评审十三 P1-3）
        // 形态③：质检处置（对既有 REJECTED 行补「更换后合格」；顶层凭据/流水不适用）
        if (cmd.qualityResolution() != null && (cmd.actual() != null || cmd.parentReceiptId() != null)) {
            throw exception(ENGINEERING_INPUT_INVALID, "换货复验必须选择原批次，不能同时办理新到货或补发");
        }
        String command;
        Map<String, Object> legacy = new LinkedHashMap<>();
        if (cmd.qualityResolution() != null && cmd.parentReceiptId() == null && cmd.actual() == null) {
            command = "eng-supply-quality";
            legacy.put("receiptId", resolutionId(cmd.qualityResolution(), "receiptId"));
        } else if (cmd.parentReceiptId() != null) {
            command = "eng-reship-receive";
            legacy.put("receiptId", cmd.parentReceiptId());
            legacy.put("actual", EngGuard.requireQuantity(cmd.actual()).toPlainString());
        } else {
            command = "eng-supply-arrival";
            legacy.put("supplyId", supplyId);
            legacy.put("actual", EngGuard.requireQuantity(cmd.actual()).toPlainString());
            legacy.put("quality", StrUtil.blankToDefault(cmd.quality(), FrEngSupplyReceiptDO.QUALITY_OK));
        }
        var payload = new LinkedHashMap<>(legacy);
        payload.put("command", command);
        payload.put("supplyId", supplyId);
        if ("eng-supply-quality".equals(command)) {
            payload.put("fileAssetId", resolutionId(cmd.qualityResolution(), "fileAssetId"));
            payload.put("note", java.util.Objects.toString(cmd.qualityResolution().get("note"), ""));
        } else {
            payload.put("expected", cmd.expected() == null ? null : cmd.expected().stripTrailingZeros().toPlainString());
            payload.put("quality", StrUtil.blankToDefault(cmd.quality(), FrEngSupplyReceiptDO.QUALITY_OK));
            payload.put("transactionNo", StrUtil.trim(cmd.transactionNo()));
            payload.put("fileAssetId", cmd.fileAssetId());
            payload.put("occurredAt", cmd.occurredAt() == null ? null : cmd.occurredAt().toString());
            payload.put("note", StrUtil.nullToEmpty(cmd.note()));
        }
        var replayed = commands.replayed(post, idempotencyKey, payload, legacy);
        if (replayed.isPresent()) {
            var event = replayed.get();
            if (!command.equals(event.getCommand()) || !AGGREGATE.equals(event.getAggregateType())
                    || !supply.getProjectId().equals(event.getAggregateId())) {
                throw exception(IDEMPOTENCY_KEY_REUSED);
            }
            if (!JsonUtils.parseTree(event.getPayload()).has("command")) {
                EngLegacyArrival.verify(command, cmd, payload, event, supplyReceipts.selectBySupply(post.orgId(), supplyId),
                        jdbcTemplate);
            }
            return supplyView(post, supply);
        }
        LocalDate occurredAt = EngGuard.actualDate(cmd.occurredAt(), "收货日期不能晚于今天");
        if (cmd.qualityResolution() != null && cmd.parentReceiptId() == null && cmd.actual() == null) {
            // R3 P1-5：质检处置凭据无条件过域侧校验（Number/String 双形状解析——假 ID/跨组织/未 ACCEPTED/类型不符全拒）
            long resolutionAssetId = resolutionId(cmd.qualityResolution(), "fileAssetId");
            planService.requireValidAsset(post, resolutionAssetId,
                    java.util.Set.of("ENG_SITE_PHOTO"), "质检处置");
            FrEngSupplyReceiptDO receipt = requireReceipt(post, cmd.qualityResolution());
            if (!java.util.Objects.equals(receipt.getSupplyId(), supply.getId())) throw exception(ENGINEERING_INPUT_INVALID, "收货批次与供货单不符");
            resolveQuality(post, supply, receipt, cmd.qualityResolution());
            commands.record(post, AGGREGATE, supply.getProjectId(),
                projectService.bumpRevision(post, projectService.requireProject(post, supply.getProjectId())),
                "eng-supply-quality", payload, idempotencyKey);
            return supplyView(post, supply);
        }
        if (cmd.fileAssetId() == null || StrUtil.isBlank(cmd.transactionNo())) {
            throw exception(ENGINEERING_INPUT_INVALID, "请填写收货流水并留存到货凭据");
        }
        // M07-T04 批次#36：到货凭据资产域侧校验（假 ID/跨组织/未 ACCEPTED/类型不符全拒）
        planService.requireValidAsset(post, cmd.fileAssetId(),
                java.util.Set.of("ENG_SITE_PHOTO"), "到货");
        // 形态②：补发到货（parentReceiptId=RESHIP 行）
        if (cmd.parentReceiptId() != null) {
            FrEngSupplyReceiptDO reship = supplyReceipts.selectById(cmd.parentReceiptId());
            if (reship == null || reship.getCompanyId() != post.orgId()
                    || !FrEngSupplyReceiptDO.KIND_RESHIP.equals(reship.getKind())
                    || reship.getSupplyId() != supplyId || reship.getActualQuantity() != null) {
                throw exception(ENGINEERING_INPUT_INVALID, "补发记录不存在或已登记实收");
            }
            var balance = reshipBalances(supplyReceipts.selectBySupply(post.orgId(), supplyId)).get(reship.getParentReceiptId());
            if (balance == null) throw exception(ENGINEERING_INPUT_INVALID, "补发缺少原批依据，请核对原单");
            BigDecimal expected = balance.remaining();
            if (expected != null && expected.signum() <= 0) {
                throw exception(ENGINEERING_INPUT_INVALID, "该补发记录已随原批次更正结清，请刷新后重试");
            }
            BigDecimal actual = EngGuard.requireQuantity(cmd.actual());
            requireTxnFree(post, cmd.transactionNo());
            // 补发回填同样受计划量累计上限约束（评审十三 P3-3：此前经「更正+补发」链路可超计划）。
            // scale-3 定点数精确比较，不加容差——补发恰可补齐计划缺口（received+actual == quantity）必须放行
            FrEngMaterialDO reshipMaterial = materials.selectById(supply.getMaterialId());
            if (reshipMaterial != null) {
                BigDecimal received = qualifiedMaterialQuantity(post, supply);
                if (received.add(actual).compareTo(reshipMaterial.getQuantity()) > 0) {
                    throw overPlan(reshipMaterial, received, "补发登记，本次实到", actual);
                }
            }
            if (actual.compareTo(expected) > 0) throw exception(ENGINEERING_INPUT_INVALID, "实到超过原批待补数量，请核对原单");
            if (StrUtil.isNotBlank(cmd.quality()) && !FrEngSupplyReceiptDO.QUALITY_OK.equals(cmd.quality())
                    && !FrEngSupplyReceiptDO.QUALITY_REJECTED.equals(cmd.quality())) {
                throw exception(ENGINEERING_INPUT_INVALID, "请选择有效质量结论");
            }
            supplyReceipts.updateById(new FrEngSupplyReceiptDO().setId(reship.getId())
                    .setActualQuantity(actual)
                    .setQuality(StrUtil.blankToDefault(cmd.quality(), FrEngSupplyReceiptDO.QUALITY_OK))
                    .setTransactionNo(StrUtil.trim(cmd.transactionNo())).setOccurredAt(occurredAt)
                    .setFileAssetId(cmd.fileAssetId()).setNote(StrUtil.nullToEmpty(cmd.note())));
            // Physical shortages remain linked to the original delivery; failed quality is handled separately.
            if (expected != null) {
                BigDecimal outstanding = expected.subtract(actual);
                if (outstanding.signum() > 0) {
                    insertPendingReship(post, supply, reship.getParentReceiptId(), outstanding, occurredAt,
                            cmd.fileAssetId(), "本次补发未到齐，待补 " + outstanding.toPlainString());
                }
            }
            commands.record(post, AGGREGATE, supply.getProjectId(),
                projectService.bumpRevision(post, projectService.requireProject(post, supply.getProjectId())),
                "eng-reship-receive", payload, idempotencyKey);
            return supplyView(post, supply);
        }
        // 形态①：新收货（RECEIPT 行 + 差异自动 RESHIP）
        return newReceipt(post, supply, cmd, occurredAt, idempotencyKey, command, payload);
    }

    private FrEngSupplyReceiptDO requireReceipt(PostSnapshot post, Map<String, Object> resolution) {
        long receiptId = resolutionId(resolution, "receiptId");
        FrEngSupplyReceiptDO receipt = supplyReceipts.selectById(receiptId);
        if (receipt == null || receipt.getCompanyId() != post.orgId()
                || !FrEngSupplyReceiptDO.QUALITY_REJECTED.equals(receipt.getQuality())) {
            throw exception(ENGINEERING_INPUT_INVALID, "该批次无待处理质量异常");
        }
        return receipt;
    }

    private BigDecimal qualifiedMaterialQuantity(PostSnapshot post, FrEngSupplyDO supply) {
        return EngGuard.goodQuantity(supplyReceipts.selectByMaterial(post.orgId(), supply.getProjectId(), supply.getMaterialId()));
    }

    private static String quantityWithUnit(FrEngMaterialDO material, BigDecimal value) {
        return value.stripTrailingZeros().toPlainString() + StrUtil.nullToEmpty(material.getUnit());
    }

    private static ServiceException overPlan(FrEngMaterialDO material, BigDecimal received, String action, BigDecimal actual) {
        BigDecimal remaining = material.getQuantity().subtract(received).max(BigDecimal.ZERO);
        return exception0(MATERIAL_INVALID.getCode(), "{}{}，累计超过计划数量。计划{}，合格实收{}，剩余{}。",
                action, quantityWithUnit(material, actual), quantityWithUnit(material, material.getQuantity()),
                quantityWithUnit(material, received), quantityWithUnit(material, remaining));
    }

    private void resolveQuality(PostSnapshot post, FrEngSupplyDO supply, FrEngSupplyReceiptDO receipt,
                                Map<String, Object> resolution) {
        if (EngGuard.qualityPassed(receipt)) throw exception(ENGINEERING_INPUT_INVALID, "该批次已处置");
        var material = materials.selectById(supply.getMaterialId());
        if (material == null || FrEngMaterialDO.STATUS_CANCELLED.equals(material.getStatus())) {
            throw exception(ENGINEERING_INPUT_INVALID, "材料已取消，不能确认复验");
        }
        var qualified = qualifiedMaterialQuantity(post, supply);
        BigDecimal actual = EngGuard.requireQuantity(receipt.getActualQuantity());
        if (qualified.add(actual).compareTo(material.getQuantity()) > 0) {
            throw overPlan(material, qualified, "本次复验", actual);
        }
        String note = java.util.Objects.toString(resolution.get("note"), "");
        if (StrUtil.isBlank(note)) {
            throw exception(ENGINEERING_INPUT_INVALID, "请填写质检处置说明并留存凭据");
        }
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("result", "更换后合格");
        row.put("note", note);
        row.put("fileAssetId", resolutionId(resolution, "fileAssetId"));
        int updated = jdbcTemplate.update("UPDATE fr_eng_supply_receipt SET quality_resolution = CAST(? AS jsonb), "
                        + "update_time = now() WHERE id = ? AND company_id = ? AND quality_resolution->>'result' IS DISTINCT FROM '更换后合格'",
                cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(row),
                receipt.getId(), post.orgId());
        if (updated != 1) throw exception(ENGINEERING_INPUT_INVALID, "该批次已处置");
    }

    private Map<String, Object> newReceipt(PostSnapshot post, FrEngSupplyDO supply, ArrivalCommand cmd,
                                           LocalDate occurredAt, String idempotencyKey,
                                           String command, Map<String, Object> payload) {
        FrEngMaterialDO material = materials.selectById(supply.getMaterialId());
        if (material == null || FrEngMaterialDO.STATUS_CANCELLED.equals(material.getStatus())) {
            throw exception(ENGINEERING_INPUT_INVALID, "材料已取消，不能确认到货");
        }
        BigDecimal actual = EngGuard.requireQuantity(cmd.actual());
        String quality = StrUtil.blankToDefault(cmd.quality(), FrEngSupplyReceiptDO.QUALITY_OK);
        if (!FrEngSupplyReceiptDO.QUALITY_OK.equals(quality) && !FrEngSupplyReceiptDO.QUALITY_REJECTED.equals(quality)) {
            throw exception(ENGINEERING_INPUT_INVALID, "请选择有效质量结论");
        }
        // 已登记的流水可能正是计划已收齐的原因，应先提示查看原单。
        requireTxnFree(post, cmd.transactionNo());
        // 行锁（FOR UPDATE）串行化累计上限读-判-写（评审十三 P2-1：并发到货可越过计划量）
        var rows = supplyReceipts.selectByMaterial(post.orgId(), supply.getProjectId(), supply.getMaterialId());
        BigDecimal received = EngGuard.goodQuantity(rows);
        BigDecimal free = ordinaryArrivalLimit(material.getQuantity().subtract(received), rows, reshipBalances(rows));
        BigDecimal expected = cmd.expected() == null ? free : EngGuard.requireQuantity(cmd.expected());
        if (received.add(actual).compareTo(material.getQuantity().add(new BigDecimal("0.0001"))) > 0) {
            throw overPlan(material, received, "本次实到", actual);
        }
        if (expected.compareTo(free) > 0 || actual.compareTo(free) > 0) {
            throw exception(ENGINEERING_INPUT_INVALID, "本批超出可新收数量，补发或换货请在原批次登记");
        }
        if (actual.compareTo(expected) > 0) throw exception(ENGINEERING_INPUT_INVALID, "本批应到数量不能小于实到数量");
        FrEngSupplyReceiptDO receipt = new FrEngSupplyReceiptDO().setCompanyId(post.orgId())
                .setProjectId(supply.getProjectId()).setSupplyId(supply.getId())
                .setKind(FrEngSupplyReceiptDO.KIND_RECEIPT)
                .setTransactionNo(StrUtil.trim(cmd.transactionNo()))
                .setExpectedQuantity(expected).setActualQuantity(actual)
                .setQuality(quality).setOccurredAt(occurredAt).setFileAssetId(cmd.fileAssetId())
                .setNote(StrUtil.nullToEmpty(cmd.note())).setAuthorUserId(post.userId());
        long receiptId = cn.hutool.core.util.IdUtil.getSnowflakeNextId();
        jdbcTemplate.update("INSERT INTO fr_eng_supply_receipt (id, company_id, project_id, supply_id, "
                        + "kind, transaction_no, expected_quantity, actual_quantity, quality, occurred_at, "
                        + "file_asset_id, note, author_user_id, create_time, update_time) "
                        + "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,now(),now())",
                receiptId, post.orgId(), supply.getProjectId(),
                supply.getId(), FrEngSupplyReceiptDO.KIND_RECEIPT, StrUtil.trim(cmd.transactionNo()),
                expected, actual, quality, occurredAt, cmd.fileAssetId(),
                StrUtil.nullToEmpty(cmd.note()), post.userId());
        receipt.setId(receiptId); // 行由 jdbc 落库（jsonb 列禁 MP insert），补 id 供补发行挂靠
        // ◆差异自动补发行（数量=应到-实到，待补发到货回填 actual）
        if (expected.subtract(actual).compareTo(new BigDecimal("0.0001")) > 0) {
            insertPendingReship(post, supply, receipt.getId(), expected.subtract(actual), occurredAt,
                    cmd.fileAssetId(), "差异自动补发（应到" + expected + "，实到" + actual + "）");
        }
        commands.record(post, AGGREGATE, supply.getProjectId(),
                projectService.bumpRevision(post, projectService.requireProject(post, supply.getProjectId())),
                command, payload, idempotencyKey);
        return supplyView(post, supply);
    }

    private void insertPendingReship(PostSnapshot post, FrEngSupplyDO supply, long parentReceiptId,
                                     BigDecimal expected, LocalDate occurredAt, long fileAssetId, String note) {
        long reshipId = cn.hutool.core.util.IdUtil.getSnowflakeNextId();
        jdbcTemplate.update("INSERT INTO fr_eng_supply_receipt (id, company_id, project_id, supply_id, "
                        + "kind, parent_receipt_id, transaction_no, expected_quantity, occurred_at, "
                        + "file_asset_id, note, author_user_id, create_time, update_time) "
                        + "VALUES (?,?,?,?,?,?,?, ?,?,?,?, ?,now(),now())",
                reshipId, post.orgId(), supply.getProjectId(), supply.getId(),
                FrEngSupplyReceiptDO.KIND_RESHIP, parentReceiptId, "RESHIP-" + reshipId,
                expected, occurredAt, fileAssetId,
                note, post.userId());
    }

    // 仅处理同一原批次。待补发不是实收：数量清零后保留原占位 ID，不再展示或允许回填。
    private static boolean pendingReship(FrEngSupplyReceiptDO row) {
        return FrEngSupplyReceiptDO.KIND_RESHIP.equals(row.getKind()) && row.getActualQuantity() == null;
    }

    private static long originalId(FrEngSupplyReceiptDO row) {
        return FrEngSupplyReceiptDO.KIND_RESHIP.equals(row.getKind()) ? row.getParentReceiptId() : row.getId();
    }

    // 补发占原批短货，换货占原批拒收。两者不计入合格实收，也不能挤占下一批普通到货。
    private static BigDecimal ordinaryArrivalLimit(BigDecimal remaining, List<FrEngSupplyReceiptDO> rows,
                                                   Map<Long, ReshipBalance> balances) {
        BigDecimal free = remaining;
        for (var row : rows) {
            if (pendingReship(row) && !balances.containsKey(row.getParentReceiptId())) return BigDecimal.ZERO;
            if (row.getActualQuantity() != null && !EngGuard.qualityPassed(row)) {
                free = free.subtract(row.getActualQuantity());
            }
        }
        for (var balance : balances.values()) {
            if (balance.needsReview()) return BigDecimal.ZERO;
            free = free.subtract(balance.remaining());
        }
        return free.max(BigDecimal.ZERO);
    }

    private record ReshipBalance(BigDecimal target, BigDecimal delivered) {
        boolean needsReview() {
            return target == null;
        }

        boolean outstanding() {
            return !needsReview() && target.compareTo(delivered) > 0;
        }

        BigDecimal verifiedTarget() {
            if (needsReview()) throw exception(ENGINEERING_INPUT_INVALID, "旧版原批次应到数量不明确，请核对原到货单");
            return target;
        }

        BigDecimal remaining() {
            return verifiedTarget().subtract(delivered).max(BigDecimal.ZERO);
        }
    }

    // 同一供应单内先按原批次汇总实到（含未通过质检的实物），不把质量问题转换为重复补货。
    private Map<Long, ReshipBalance> reshipBalances(List<FrEngSupplyReceiptDO> rows) {
        Map<Long, BigDecimal> delivered = new LinkedHashMap<>();
        Map<Long, FrEngSupplyReceiptDO> originals = new LinkedHashMap<>();
        Map<Long, List<FrEngSupplyReceiptDO>> reships = new LinkedHashMap<>();
        for (var row : rows) {
            long original = originalId(row);
            if (row.getActualQuantity() != null) delivered.merge(original, row.getActualQuantity(), BigDecimal::add);
            if (FrEngSupplyReceiptDO.KIND_RECEIPT.equals(row.getKind())) {
                originals.put(original, row);
            } else {
                reships.computeIfAbsent(original, key -> new ArrayList<>()).add(row);
            }
        }
        Map<Long, ReshipBalance> balances = new LinkedHashMap<>();
        reships.forEach((id, children) -> {
            var root = originals.get(id);
            if (root == null) return;
            BigDecimal target = batchTarget(root, children);
            if (target == null) target = originalArrivalTarget(root);
            balances.put(id, new ReshipBalance(target, delivered.getOrDefault(id, BigDecimal.ZERO)));
        });
        return balances;
    }

    // 旧版把每一行应到覆盖成更正后的实到。沿原单/补发顺序累加更正前的实到，遇到
    // 第一张未改过的单据就用它的原应到作尾数。新版本的批次应到快照优先，不用重推。
    private static BigDecimal batchTarget(FrEngSupplyReceiptDO root, List<FrEngSupplyReceiptDO> reships) {
        if (root.getCorrections() == null) return root.getExpectedQuantity();
        var chain = new ArrayList<FrEngSupplyReceiptDO>(reships.size() + 1);
        chain.add(root);
        reships.stream().sorted(Comparator.comparing(FrEngSupplyReceiptDO::getId)).forEach(chain::add);
        BigDecimal originalDelivered = BigDecimal.ZERO;
        for (var row : chain) {
            var changes = row.getCorrections() == null ? null : JsonUtils.parseTree(row.getCorrections());
            if (changes == null || !changes.isArray() || changes.isEmpty()) {
                return row.getExpectedQuantity() == null ? null
                        : originalDelivered.add(row.getExpectedQuantity());
            }
            String target = changes.get(changes.size() - 1).path("batchExpected").asText("");
            if (target.matches("[0-9]+([.][0-9]+)?")) return new BigDecimal(target);
            String first = changes.get(0).path("from").asText("");
            if (!first.matches("[0-9]+([.][0-9]+)?")) return null;
            originalDelivered = originalDelivered.add(new BigDecimal(first));
        }
        return null;
    }

    private BigDecimal originalArrivalTarget(FrEngSupplyReceiptDO root) {
        // 全链更正时，末次补发实收可能大于该批欠量（但仍在计划量内）。只认原始、唯一的显式应到。
        List<String> events = jdbcTemplate.queryForList("""
                SELECT payload::jsonb->>'expected' FROM pf_command_event
                WHERE domain='franchise' AND org_id=? AND aggregate_type=? AND aggregate_id=?
                  AND command='eng-supply-arrival' AND payload::jsonb->>'supplyId'=?
                  AND payload::jsonb->>'transactionNo'=?
                LIMIT 2
                """, String.class, root.getCompanyId(), AGGREGATE, root.getProjectId(),
                root.getSupplyId().toString(), root.getTransactionNo());
        String raw = events.size() == 1 ? events.get(0) : null;
        if (raw == null || !raw.matches("[0-9]{1,9}([.][0-9]{1,3})?")) return null;
        BigDecimal expected = new BigDecimal(raw);
        return expected.signum() > 0 ? expected : null;
    }

    private void requireTxnFree(PostSnapshot post, String transactionNo) {
        boolean exists = supplyReceipts.selectList(
                        new com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper<FrEngSupplyReceiptDO>()
                                .eq(FrEngSupplyReceiptDO::getCompanyId, post.orgId())
                                .eq(FrEngSupplyReceiptDO::getTransactionNo, StrUtil.trim(transactionNo)))
                .size() > 0;
        if (exists) {
            throw exception(RECEIPT_DUPLICATE);
        }
    }

    // ===================== 实到更正（留痕 004 边界） =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> arrivalCorrection(PostSnapshot post, long receiptId,
                                                 ArrivalCorrectionCommand cmd, String idempotencyKey) {
        FrEngSupplyReceiptDO receipt = supplyReceipts.selectById(receiptId);
        if (receipt == null || receipt.getCompanyId() != post.orgId()) {
            throw exception(ENGINEERING_INPUT_INVALID, "到货记录不存在");
        }
        projects.lockById(receipt.getProjectId());
        // 计划上限属于整项材料，去向和补发仍按原供应单核对。两者共用锁后的同一份到货记录。
        FrEngSupplyDO supply = supplies.selectById(receipt.getSupplyId());
        if (supply == null || supply.getCompanyId() != post.orgId() || !supply.getProjectId().equals(receipt.getProjectId())) {
            throw exception(ENGINEERING_INPUT_INVALID, "供应事项不存在");
        }
        var materialReceipts = supplyReceipts.selectByMaterial(post.orgId(), supply.getProjectId(), supply.getMaterialId());
        var receipts = materialReceipts.stream().filter(row -> supply.getId().equals(row.getSupplyId())).toList();
        receipt = receipts.stream().filter(row -> row.getId() == receiptId).findFirst()
                .orElseThrow(() -> exception(ENGINEERING_INPUT_INVALID, "到货记录不存在"));
        FrEngMaterialDO material = materials.selectById(supply.getMaterialId());
        projectService.requireOwned(post, supply.getProjectId(), "materials");
        if (StrUtil.isBlank(cmd.reason()) || cmd.actual() == null || cmd.actual().scale() > 3
                || cmd.actual().compareTo(BigDecimal.ZERO) <= 0) {
            throw exception(ENGINEERING_INPUT_INVALID, "请填写更正原因与有效实到数量");
        }
        Map<String, Object> legacy = new LinkedHashMap<>();
        legacy.put("receiptId", receiptId);
        legacy.put("to", cmd.actual().toPlainString());
        var payload = new LinkedHashMap<>(legacy);
        payload.put("to", cmd.actual().stripTrailingZeros().toPlainString());
        payload.put("reason", cmd.reason());
        var replayed = commands.replayed(post, idempotencyKey, payload, legacy);
        if (replayed.isPresent()) {
            if (legacyMaterialEvent(replayed.get(), supply.getProjectId(), "eng-arrival-correct", "reason")) {
                var reasons = new java.util.HashSet<String>();
                if (receipt.getCorrections() != null) {
                    for (var row : JsonUtils.parseTree(receipt.getCorrections())) {
                        if (row.path("actorUserId").asLong() == post.userId()
                                && new BigDecimal(row.path("to").asText()).compareTo(cmd.actual()) == 0) {
                            reasons.add(row.path("reason").asText());
                        }
                    }
                }
                if (!reasons.contains(cmd.reason())) throw exception(IDEMPOTENCY_KEY_REUSED);
                if (reasons.size() > 1) throw exception(ENGINEERING_INPUT_INVALID, "该批次有多次同量更正，请核对历史原因");
            }
            return supplyView(post, supply);
        }
        if (receipt.getActualQuantity() == null) {
            throw exception(ENGINEERING_INPUT_INVALID, "这批货还未登记实收，请用确认到货");
        }
        BigDecimal q = cmd.actual();
        if (q.compareTo(receipt.getActualQuantity()) == 0) {
            throw exception(ENGINEERING_INPUT_INVALID, "更正后的数量与原记录相同");
        }
        boolean qualified = EngGuard.qualityPassed(receipt);
        if (qualified && q.compareTo(receipt.getActualQuantity()) < 0) {
            BigDecimal correctedGood = EngGuard.goodQuantity(receipts).subtract(receipt.getActualQuantity()).add(q);
            if (correctedGood.compareTo(movements.allocatedQuantity(post.orgId(), supply.getProjectId(), material.getId())) < 0) {
                throw exception0(MATERIAL_INVALID.getCode(), "更正后合格到货量低于已登记去向的数量，请核对领用、损耗、退料和调拨记录");
            }
        }
        // 单内沿用实到校验。跨单只累计合格实收，拒收批次在复验通过时再校验计划余量。
        BigDecimal others = materialReceipts.stream()
                .filter(r -> r.getId() != receiptId && r.getActualQuantity() != null)
                .filter(r -> supply.getId().equals(r.getSupplyId()) || (qualified && EngGuard.qualityPassed(r)))
                .map(FrEngSupplyReceiptDO::getActualQuantity).reduce(BigDecimal.ZERO, BigDecimal::add);
        BigDecimal correctedTotal = others.add(q);
        if (correctedTotal.compareTo(material.getQuantity()) > 0) {
            throw exception0(MATERIAL_INVALID.getCode(), "更正后累计到货超过计划数量。计划{}，其他批次实到{}，本批最多{}。",
                    quantityWithUnit(material, material.getQuantity()), quantityWithUnit(material, others),
                    quantityWithUnit(material, material.getQuantity().subtract(others).max(BigDecimal.ZERO)));
        }
        FrEngPlanNodeDO planNode = planNodes.selectById(material.getNodeId());
        if (planNode != null && FrEngPlanNodeDO.STATUS_DONE.equals(planNode.getStatus())
                && correctedTotal.compareTo(material.getQuantity()) < 0) {
            throw exception0(MATERIAL_INVALID.getCode(), "本计划所属节点已完成，到货改少前请先撤回节点完成");
        }
        long original = originalId(receipt);
        var balances = reshipBalances(materialReceipts);
        var balance = balances.get(original);
        // 普通原单虽无补发，也不能占用其他批次的短货、换货及尚未核实的余量。
        BigDecimal increase = q.subtract(receipt.getActualQuantity());
        if (balance == null && increase.signum() > 0) {
            BigDecimal remaining = material.getQuantity().subtract(EngGuard.goodQuantity(materialReceipts));
            BigDecimal free = ordinaryArrivalLimit(remaining,materialReceipts,balances);
            if (increase.compareTo(free) > 0) {
                if (balances.values().stream().anyMatch(ReshipBalance::needsReview)) {
                    throw exception(ENGINEERING_INPUT_INVALID, "其他原批应到数量不明确，请核对原到货单");
                }
                throw exception0(MATERIAL_INVALID.getCode(),"其他原批待补或换货已预留{}，本批最多{}，请核对原到货单",
                        quantityWithUnit(material,remaining.subtract(free).max(BigDecimal.ZERO)),
                        quantityWithUnit(material,receipt.getActualQuantity().add(free)));
            }
        }
        var change = new LinkedHashMap<String, Object>();
        change.put("from", receipt.getActualQuantity().toPlainString());
        change.put("to", q.toPlainString());
        change.put("reason", cmd.reason());
        change.put("date", EngGuard.actualDate(null).toString());
        change.put("actorUserId", post.userId());
        if (balance != null) {
            BigDecimal target=balance.verifiedTarget();
            // 旧超批只允许往回纠正；不能把其他批次仍在路上的数量借给本批。
            if (q.compareTo(receipt.getActualQuantity())>0
                    && balance.delivered().subtract(receipt.getActualQuantity()).add(q).compareTo(target)>0) {
                throw exception(ENGINEERING_INPUT_INVALID,"更正后超过原批应到数量，请核对原批到货单");
            }
            change.put("batchExpected", target.toPlainString());
            BigDecimal due = balance.target().subtract(balance.delivered()).add(receipt.getActualQuantity()).subtract(q)
                    .max(BigDecimal.ZERO);
            int pending = jdbcTemplate.update("""
                    UPDATE fr_eng_supply_receipt SET expected_quantity=?, update_time=now()
                    WHERE company_id=? AND project_id=? AND supply_id=? AND parent_receipt_id=?
                      AND kind='RESHIP' AND actual_quantity IS NULL
                    """, due, post.orgId(), supply.getProjectId(), supply.getId(), original);
            if (pending == 0 && due.signum() > 0) {
                insertPendingReship(post, supply, original, due, EngGuard.actualDate(null),
                        receipt.getFileAssetId(), "更正后原批次待补 " + due.toPlainString());
            }
        }
        String corrections = EngPlanService.JsonList.append(receipt.getCorrections(), change);
        // 普通单保持原有“实到=应到”更正契约；已拆补发的整批应到不随实到被覆盖。
        BigDecimal expected = balance == null ? q
                : receipt.getId() == original ? balance.target() : receipt.getExpectedQuantity();
        jdbcTemplate.update("UPDATE fr_eng_supply_receipt SET actual_quantity = ?, expected_quantity = ?, "
                + "corrections = CAST(? AS jsonb), update_time = now() WHERE id = ? AND company_id = ?",
                q, expected, corrections, receiptId, post.orgId());
        commands.record(post, AGGREGATE, supply.getProjectId(),
                projectService.bumpRevision(post, projectService.requireProject(post, supply.getProjectId())),
                "eng-arrival-correct", payload, idempotencyKey);
        return supplyView(post, supply);
    }

    // ===================== ◆材料去向 =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> movement(PostSnapshot post, long projectId, MovementCommand cmd, String idempotencyKey) {
        projectService.requireProject(post, projectId);
        FrEngProjectDO project = projects.lockById(projectId);
        projectService.requireOwned(post, projectId, "materials");
        // 数量先归一再统一 payload（重放输入=落账输入——评审十三 P1-3）
        BigDecimal q = EngGuard.requireQuantity(cmd.quantity());
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("materialId", cmd.materialId());
        payload.put("kind", cmd.kind());
        payload.put("quantity", q.toPlainString());
        var legacy = new LinkedHashMap<>(payload);
        payload.put("projectId", projectId);
        payload.put("note", StrUtil.trim(cmd.note()));
        payload.put("receiverUserId", cmd.receiverUserId());
        var replayed = commands.replayed(post, idempotencyKey, payload, legacy);
        if (replayed.isPresent()) {
            if (legacyMaterialEvent(replayed.get(), projectId, "eng-material-movement", "projectId")) {
                var candidates = movements.selectByProject(post.orgId(), projectId).stream()
                        .filter(row -> row.getMaterialId() == cmd.materialId() && row.getAuthorUserId() == post.userId()
                                && cmd.kind().equals(row.getKind()) && q.compareTo(row.getQuantity()) == 0).toList();
                long matches = candidates.stream()
                        .filter(row -> java.util.Objects.equals(row.getReceiverUserId(), cmd.receiverUserId())
                                && java.util.Objects.equals(row.getNote(), payload.get("note"))).count();
                if (matches == 0) throw exception(IDEMPOTENCY_KEY_REUSED);
                if (matches != candidates.size()) throw exception(ENGINEERING_INPUT_INVALID, "存在多笔相同数量的材料流转，请核对原单");
            }
            return summary(post, projectId, null);
        }
        FrEngMaterialDO material = materials.selectById(cmd.materialId());
        if (material == null || material.getCompanyId() != post.orgId()
                || material.getProjectId() != projectId) {
            throw exception(ENGINEERING_INPUT_INVALID, "材料需求不存在");
        }
        if (!List.of(FrEngMaterialMovementDO.KIND_CONSUME, FrEngMaterialMovementDO.KIND_DAMAGE,
                FrEngMaterialMovementDO.KIND_RETURN, FrEngMaterialMovementDO.KIND_SURPLUS_TRANSFER)
                .contains(cmd.kind()) || StrUtil.isBlank(cmd.note())) {
            throw exception(ENGINEERING_INPUT_INVALID, "请选择材料去向并说明用途或原因");
        }
        // 行锁串行化可分配量读-判-写（评审十三 P2-1）
        FrEngSupplyDO supply = supplies.selectByMaterial(post.orgId(), material.getId());
        BigDecimal good = EngGuard.goodQuantity(supplyReceipts.selectBySupply(post.orgId(), supply.getId()));
        BigDecimal used = movements.allocatedQuantity(post.orgId(), projectId, material.getId());
        if (q.compareTo(good.subtract(used)) > 0) {
            throw exception(ENGINEERING_INPUT_INVALID, "本批可分配材料不足，不能重复耗用或退料");
        }
        movements.insert(new FrEngMaterialMovementDO().setCompanyId(post.orgId()).setProjectId(projectId)
                .setMaterialId(material.getId()).setKind(cmd.kind()).setQuantity(q)
                .setSettlementStatus(FrEngMaterialMovementDO.KIND_RETURN.equals(cmd.kind())
                        ? "PENDING_SETTLE" : "REGISTERED")
                .setReceiverUserId(cmd.receiverUserId())
                .setNote(StrUtil.trim(cmd.note())).setAuthorUserId(post.userId()));
        // revision 走 bumpRevision：固定 0 会撞 pf_command_event 唯一约束，第二次登记必炸（评审十三 P1-2）
        commands.record(post, AGGREGATE, projectId, projectService.bumpRevision(post, project),
                "eng-material-movement", payload, idempotencyKey);
        return summary(post, projectId, null);
    }

    private static boolean legacyMaterialEvent(cn.iocoder.yudao.module.platform.command.dal.CommandEventDO event,
                                               long projectId, String command, String addedField) {
        if (!command.equals(event.getCommand()) || !AGGREGATE.equals(event.getAggregateType())
                || event.getAggregateId() != projectId) throw exception(IDEMPOTENCY_KEY_REUSED);
        return !JsonUtils.parseTree(event.getPayload()).has(addedField);
    }

    // ===================== 汇总（到货+付款派生态，蓝本 plans()） =====================


    /** Cross-project material queue. Its rows and three counts come from one scoped snapshot. */
    public Map<String, Object> materialPage(PostSnapshot post, String state, int page, int pageSize,
                                            String projectStatus, String keyword) {
        boolean all = "all".equals(state);
        if ((!all && !List.of("pending", "confirm", "received").contains(state))
                || page < 1 || pageSize < 1 || pageSize > 100) {
            throw exception(ENGINEERING_INPUT_INVALID, "材料状态或页码无效");
        }
        List<Object> args = new ArrayList<>();
        args.add(post.orgId());
        String conditions = "";
        if (!EngProjectService.isFinanceOrAbove(post)) {
            conditions += " AND (p.manager_user_id=? OR p.assigned_engineer_user_id=?)";
            args.add(post.userId());
            args.add(post.userId());
        }
        if (StrUtil.isNotBlank(projectStatus)) {
            conditions += " AND p.status=?";
            args.add(projectStatus);
        }
        if (StrUtil.isNotBlank(keyword)) {
            conditions += " " + """
                    AND (strpos(lower(p.name), lower(?)) > 0 OR strpos(lower(p.customer_name), lower(?)) > 0
                      OR strpos(lower(p.city), lower(?)) > 0 OR strpos(lower(m.name), lower(?)) > 0
                      OR strpos(lower(coalesce(m.spec, '')), lower(?)) > 0)
                    """;
            for (int i = 0; i < 5; i++) args.add(keyword.trim());
        }
        long offset = (page - 1L) * pageSize;
        args.add(all);
        args.add(state);
        args.add(all);
        args.add(state);
        args.add(pageSize);
        args.add(offset);
        var results = jdbcTemplate.queryForList("""
                WITH scoped AS (
                    SELECT s.id AS sort_id, s.company_id, p.id AS project_id, p.name AS "projectName",
                           m.material_plan_id::text AS "materialPlanId", m.id::text AS "materialId",
                           s.status <> 'CANCELLED' AS supply_active,
                           s.id::text AS "supplyId", m.name, m.spec, m.unit, m.quantity,
                           n.name AS "nodeName", n.start_date::text AS "nodeStartDate",
                           s.promise_date::text AS "expectedArrivalDate",
                           (s.payable_id IS NOT NULL AND s.status='PENDING_TERMS') AS "termsReviewPending",
                           coalesce(s.supplier, '') ~ '^[[:space:]]*$' AS missing_supplier,
                           coalesce(s.unit_price_cents, 0) <= 0 AS missing_unit_price,
                           coalesce(s.basis, '') ~ '^[[:space:]]*$' AS missing_basis
                    FROM fr_eng_supply s
                    JOIN fr_eng_project p ON p.id=s.project_id AND p.company_id=s.company_id
                    JOIN fr_eng_material m ON m.id=s.material_id AND m.project_id=p.id AND m.company_id=p.company_id
                    LEFT JOIN fr_eng_plan_node n ON n.id=m.node_id AND n.project_id=p.id AND n.company_id=p.company_id
                           AND n.status <> 'CANCELLED'
                    WHERE p.company_id=? AND m.status <> 'CANCELLED'
                """ + conditions + """
                ), receipt_totals AS (
                    SELECT r.supply_id,
                           sum(r.actual_quantity) FILTER (WHERE r.qualified) AS quantity,
                           bool_or(NOT r.qualified) AS quality_pending
                    FROM scoped s
                    JOIN (
                        SELECT supply_id, company_id, project_id, actual_quantity,
                               (coalesce(quality, '')='OK' OR strpos(coalesce(quality_resolution::text, ''), '"更换后合格"') > 0) AS qualified
                        FROM fr_eng_supply_receipt WHERE actual_quantity IS NOT NULL
                    ) r ON r.supply_id=s.sort_id AND r.company_id=s.company_id AND r.project_id=s.project_id
                    GROUP BY r.supply_id
                ), material_totals AS (
                    SELECT s.*, coalesce(sum(r.quantity) OVER (PARTITION BY s."materialId"), 0) AS received,
                           coalesce(bool_or(r.quality_pending) OVER (PARTITION BY s."materialId"), false) AS "qualityPending"
                    FROM scoped s LEFT JOIN receipt_totals r ON r.supply_id=s.sort_id
                ), classified AS (
                    SELECT s.*, greatest(s.quantity - s.received, 0) AS remaining,
                           CASE WHEN "termsReviewPending" OR missing_supplier OR missing_unit_price OR missing_basis THEN 'confirm'
                                WHEN s.received < s.quantity THEN 'pending'
                                WHEN s."qualityPending" THEN 'confirm' ELSE 'received' END AS "materialState"
                    FROM material_totals s WHERE s.supply_active
                ), counts AS (
                    SELECT count(*) FILTER (WHERE "materialState"='pending') AS pending,
                           count(*) FILTER (WHERE "materialState"='confirm') AS confirm,
                           count(*) FILTER (WHERE "materialState"='received') AS received_count,
                           coalesce(bit_xor(hashtextextended(to_jsonb(classified)::text, 0))
                               FILTER (WHERE ? OR "materialState"=?), 0)::text AS revision
                    FROM classified
                ), page AS (
                    SELECT * FROM classified WHERE ? OR "materialState"=?
                    ORDER BY "nodeStartDate" NULLS LAST, sort_id LIMIT ? OFFSET ?
                )
                SELECT counts.*, page.*, page.project_id::text AS "projectId"
                FROM counts LEFT JOIN page ON true ORDER BY page."nodeStartDate" NULLS LAST, page.sort_id
                """, args.toArray());
        var first = results.get(0);
        // The selected rows include their sort keys. Counts of all tabs also belong to the same snapshot.
        String revision = first.get("revision") + ":" + first.get("pending") + ":" + first.get("confirm")
                + ":" + first.get("received_count");
        var counts = Map.of("pending", (Long) first.get("pending"), "confirm", (Long) first.get("confirm"),
                "received", (Long) first.get("received_count"));
        List<Map<String, Object>> items = new ArrayList<>();
        for (var row : results) {
            if (row.get("supplyId") == null) continue;
            row.put("termsMissing", missingTerms(Boolean.TRUE.equals(row.remove("missing_supplier")),
                    Boolean.TRUE.equals(row.remove("missing_unit_price")), Boolean.TRUE.equals(row.remove("missing_basis"))));
            for (String internal : List.of("pending", "confirm", "received_count", "revision", "sort_id", "company_id", "project_id", "supply_active")) {
                row.remove(internal);
            }
            items.add(row);
        }
        long total = all ? counts.values().stream().mapToLong(Long::longValue).sum() : counts.get(state);
        return Map.of("items", items, "counts", counts, "revision", revision, "hasMore", total > offset + items.size());
    }

    private static List<String> missingTerms(boolean supplier, boolean unitPrice, boolean basis) {
        List<String> missing = new ArrayList<>(3);
        if (supplier) missing.add("SUPPLIER");
        if (unitPrice) missing.add("UNIT_PRICE");
        if (basis) missing.add("BASIS");
        return missing;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String, Object> summary(PostSnapshot post, long projectId, Long materialPlanId) {
        FrEngProjectDO project = projects.selectById(projectId);
        if (project == null || project.getCompanyId() != post.orgId()) {
            throw exception(ENGINEERING_INPUT_INVALID, "工程不存在");
        }
        List<FrEngMaterialDO> rows = materials.selectByProject(post.orgId(), projectId).stream()
                .filter(m -> materialPlanId == null || materialPlanId.equals(m.getMaterialPlanId())).toList();
        List<FrEngSupplyDO> supplyRows = supplies.selectByProject(post.orgId(), projectId);
        List<FrEngSupplyReceiptDO> receiptRows = supplyReceipts.selectByProject(post.orgId(), projectId);
        List<Long> payableIds = supplyRows.stream().map(FrEngSupplyDO::getPayableId)
                .filter(java.util.Objects::nonNull).distinct().toList();
        boolean finance = EngProjectService.isFinanceOrAbove(post);
        Map<Long, Long> paidByPayable = finance ? ledger.paidCentsByPayableIds(post, payableIds) : Map.of();
        Map<Long, Boolean> lockedByPayable = ledger.activePaymentsByPayableIds(post, payableIds);
        Map<Long, Long> totalsByPayable = new LinkedHashMap<>();
        boolean full = finance
                || post.userId() == project.getManagerUserId()
                || (project.getAssignedEngineerUserId() != null && post.userId() == project.getAssignedEngineerUserId());
        // 与财务使用同一次取消事件；工程负责人仅见待核标志，不下发金额、应付编号或操作令牌。
        Map<Long, Boolean> cancelledReviews = new LinkedHashMap<>();
        if (full && !payableIds.isEmpty()) {
            new org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate(jdbcTemplate).query(
                    "SELECT q.id,CASE WHEN :finance THEN q.total_cents END AS total_cents,"
                            + cn.iocoder.yudao.module.franchise.api.MaterialPayableReviewSql.MATERIAL_REVIEW_ID
                            + " IS NOT NULL AS pending FROM fr_fin_payable q WHERE q.company_id=:companyId"
                            + " AND q.project_id=:projectId AND q.id IN (:ids) AND NOT q.deleted AND q.status<>'已作废'",
                    Map.of("companyId",post.orgId(),"projectId",projectId,"finance",finance,"ids",payableIds), rs -> {
                        if (finance) totalsByPayable.put(rs.getLong("id"),rs.getLong("total_cents"));
                        cancelledReviews.put(rs.getLong("id"),rs.getBoolean("pending"));
                    });
        }
        Map<Long, Long> edits = finance && !rows.isEmpty() ? adjustmentCounts(post.orgId(), projectId) : Map.of();
        Map<Long, JsonNode> planDetails = full && !rows.isEmpty()
                ? planDetails(post, projectId, materialPlanId) : Map.of();

        Map<Long, List<FrEngSupplyReceiptDO>> bySupply = new LinkedHashMap<>();
        for (FrEngSupplyReceiptDO r : receiptRows) {
            bySupply.computeIfAbsent(r.getSupplyId(), k -> new ArrayList<>()).add(r);
        }
        Map<Long, List<FrEngMaterialMovementDO>> byMaterial = new LinkedHashMap<>();
        if (full) {
            movements.selectByProject(post.orgId(), projectId).stream()
                    .sorted(Comparator.comparing(FrEngMaterialMovementDO::getCreateTime)
                            .thenComparing(FrEngMaterialMovementDO::getId).reversed())
                    .forEach(row -> byMaterial.computeIfAbsent(row.getMaterialId(), k -> new ArrayList<>()).add(row));
        }
        Set<Long> settledReturns = full && byMaterial.values().stream().flatMap(List::stream)
                .anyMatch(row->FrEngMaterialMovementDO.KIND_RETURN.equals(row.getKind()))
                ? effectiveReturnSettlements(post,projectId) : Set.of();
        List<Map<String, Object>> plans = new ArrayList<>();
        Map<Long, List<Map<String, Object>>> planGroups = new LinkedHashMap<>();
        Map<Long, List<String>> usageAreasByPlan = new LinkedHashMap<>();
        Map<Long, FrEngSupplyDO> supplyByMaterial = new LinkedHashMap<>();
        // 到货缺口和质检与节点门禁共用整项材料的收货记录。去向、补发和凭据只取当前供应单。
        Map<Long, List<FrEngSupplyReceiptDO>> receiptsByMaterial = new LinkedHashMap<>();
        for (var supply : supplyRows) {
            supplyByMaterial.putIfAbsent(supply.getMaterialId(), supply);
            receiptsByMaterial.computeIfAbsent(supply.getMaterialId(), id -> new ArrayList<>())
                    .addAll(bySupply.getOrDefault(supply.getId(), List.of()));
        }
        for (FrEngMaterialDO m : rows) {
            usageAreasByPlan.computeIfAbsent(m.getMaterialPlanId(), id -> JsonUtils.parseArray(m.getUsageAreas(), String.class));
            FrEngSupplyDO s = supplyByMaterial.get(m.getId());
            List<FrEngSupplyReceiptDO> receipts = s == null ? List.of() : bySupply.getOrDefault(s.getId(), List.of());
            var gap = EngGuard.materialGap(m.getQuantity(), receiptsByMaterial.getOrDefault(m.getId(), List.of()));
            BigDecimal received = gap.qualified();
            BigDecimal remaining = gap.shortfall();
            boolean cancelled = FrEngMaterialDO.STATUS_CANCELLED.equals(m.getStatus())
                    || (s != null && FrEngSupplyDO.STATUS_CANCELLED.equals(s.getStatus()));
            Map<String, Object> line = new LinkedHashMap<>();
            line.put("materialId", m.getId());
            line.put("nodeId", String.valueOf(m.getNodeId()));
            line.put("name", m.getName());
            line.put("spec", m.getSpec());
            line.put("unit", m.getUnit());
            line.put("quantity", m.getQuantity());
            if (finance && s!=null && !cancelled) {
                line.put("termsVersion", termsVersion(m, s, edits.getOrDefault(m.getId(),0L)));
            }
            line.put("requiredDate", m.getRequiredDate());
            line.put("cancelled", cancelled);
            if (cancelled && s!=null && cancelledReviews.containsKey(s.getPayableId()))
                line.put("materialReviewPending",cancelledReviews.get(s.getPayableId()));
            line.put("termsLocked",s!=null && s.getPayableId()!=null && !Boolean.FALSE.equals(lockedByPayable.get(s.getPayableId())));
            line.put("termsReviewPending",s!=null && s.getPayableId()!=null
                    && FrEngSupplyDO.STATUS_PENDING_TERMS.equals(s.getStatus()));
            line.put("received", received);
            line.put("remaining", cancelled ? BigDecimal.ZERO : remaining);
            boolean qualityPending = !cancelled && gap.qualityPending();
            line.put("qualityPending", qualityPending);
            if (full) {
                List<String> missing = missingTerms(s == null || StrUtil.isBlank(s.getSupplier()),
                        s == null || s.getUnitPriceCents() == null || s.getUnitPriceCents() <= 0,
                        s == null || StrUtil.isBlank(s.getBasis()));
                line.put("termsMissing", missing);
                line.put("materialState", cancelled || s == null ? null
                        : Boolean.TRUE.equals(line.get("termsReviewPending")) || !missing.isEmpty() ? "confirm" : remaining.signum() > 0 ? "pending" : qualityPending ? "confirm" : "received");
                line.put("expectedArrivalDate", s == null ? null : s.getPromiseDate());
                var history = byMaterial.getOrDefault(m.getId(), List.of());
                BigDecimal allocated = BigDecimal.ZERO;
                BigDecimal consumed = BigDecimal.ZERO;
                for (var movement : history) {
                    allocated = allocated.add(movement.getQuantity());
                    if (FrEngMaterialMovementDO.KIND_CONSUME.equals(movement.getKind())) {
                        consumed = consumed.add(movement.getQuantity());
                    }
                }
                line.put("consumedQuantity", consumed);
                BigDecimal supplyReceived = EngGuard.goodQuantity(receipts);
                line.put("availableQuantity", supplyReceived.subtract(allocated).max(BigDecimal.ZERO));
                line.put("allocationShortfallQuantity", allocated.subtract(supplyReceived).max(BigDecimal.ZERO));
                line.put("movements", history.stream().map(row -> movementView(row, settledReturns)).toList());
                var allReceipts = receiptsByMaterial.getOrDefault(m.getId(), List.of());
                var balances = reshipBalances(allReceipts);
                line.put("ordinaryArrivalLimit", cancelled ? BigDecimal.ZERO : ordinaryArrivalLimit(remaining, allReceipts, balances));
                line.put("reshipReviewRequired", balances.values().stream().anyMatch(ReshipBalance::needsReview));
                line.put("pendingReships", receipts.stream()
                        .filter(EngMaterialService::pendingReship)
                        .filter(r -> !balances.containsKey(r.getParentReceiptId())
                                || balances.get(r.getParentReceiptId()).outstanding())
                        .map(r -> {
                            Map<String, Object> pending = new LinkedHashMap<>();
                            pending.put("id", r.getId().toString());
                            pending.put("parentReceiptId", r.getParentReceiptId() == null ? null : r.getParentReceiptId().toString());
                            var balance = balances.get(r.getParentReceiptId());
                            pending.put("expectedQuantity", balance == null ? r.getExpectedQuantity() : balance.remaining());
                            return pending;
                        }).toList());
                // 这里是实收历史。待补发行只影响剩余量提示，不是实收、质检或可更正记录。
                line.put("receipts", receipts.stream().filter(r -> r.getActualQuantity() != null).map(r -> {
                    Map<String, Object> receipt = new LinkedHashMap<>();
                    receipt.put("id", String.valueOf(r.getId()));
                    receipt.put("actualQuantity", r.getActualQuantity());
                    receipt.put("quality", r.getQuality());
                    receipt.put("qualified", EngGuard.qualityPassed(r));
                    receipt.put("occurredAt", r.getOccurredAt());
                    receipt.put("transactionNo", r.getTransactionNo());
                    receipt.put("fileAssetId", r.getFileAssetId());
                    receipt.put("corrections", r.getCorrections());
                    return receipt;
                }).toList());
                line.put("supplyId", s == null ? null : s.getId());
            }
            if (finance) {
                Long payableId = s == null ? null : s.getPayableId();
                long total = s == null || s.getUnitPriceCents() == null || s.getUnitPriceCents() == 0 ? 0
                        : BigDecimal.valueOf(s.getUnitPriceCents()).multiply(m.getQuantity())
                                .setScale(0, java.math.RoundingMode.HALF_UP).longValueExact()
                                + (s.getFreightCents() == null ? 0 : s.getFreightCents());
                if (payableId != null) total = totalsByPayable.getOrDefault(payableId, total);
                long paid = payableId == null ? 0 : paidByPayable.getOrDefault(payableId, 0L);
                line.put("paymentStatus", cancelled ? "已取消"
                        : Boolean.TRUE.equals(line.get("termsReviewPending")) ? "待财务重新确认采购金额"
                        : total == 0 ? "待记录采购金额" : paid >= total ? "已付清" : paid > 0 ? "部分已付" : "待付款");
                line.put("payableId",s==null || s.getPayableId()==null?null:String.valueOf(s.getPayableId()));
                line.put("supplier", s == null ? "" : StrUtil.nullToEmpty(s.getSupplier()));
                line.put("totalCents", total);
                line.put("paidCents", paid);
                line.put("remainingCents", Math.max(0, total - paid));
            }
            planGroups.computeIfAbsent(m.getMaterialPlanId(), k -> new ArrayList<>()).add(line);
        }
        for (Map.Entry<Long, List<Map<String, Object>>> group : planGroups.entrySet()) {
            List<Map<String, Object>> lines = group.getValue();
            List<Map<String, Object>> active = lines.stream()
                    .filter(l -> !Boolean.TRUE.equals(l.get("cancelled"))).toList();
            String arrival = active.isEmpty() ? "已取消"
                    : active.stream().anyMatch(l -> Boolean.TRUE.equals(l.get("qualityPending"))) ? "待质检处置"
                    : active.stream().allMatch(l -> ((BigDecimal) l.get("remaining")).compareTo(BigDecimal.ZERO) == 0)
                    ? "已验收齐全"
                    : active.stream().anyMatch(l -> ((BigDecimal) l.get("received")).compareTo(BigDecimal.ZERO) > 0)
                    ? "部分到货" : "待到货";
            Map<String, Object> plan = new LinkedHashMap<>();
            plan.put("materialPlanId", group.getKey());
            plan.put("usageAreas", usageAreasByPlan.get(group.getKey()));
            JsonNode details = planDetails.get(group.getKey());
            if (details != null) {
                String note = details.path("note").asText();
                if (StrUtil.isNotBlank(note)) plan.put("note", note);
                List<String> photoIds = new ArrayList<>();
                details.path("photoAssetIds").forEach(photo -> photoIds.add(photo.asText()));
                if (!photoIds.isEmpty()) plan.put("photoAssetIds", photoIds);
            }
            plan.put("lines", lines);
            plan.put("arrival", arrival);
            if (finance) {
                long total = lines.stream().mapToLong(l -> l.get("totalCents") == null ? 0
                        : (long) l.get("totalCents")).sum();
                long paid = lines.stream().mapToLong(l -> l.get("paidCents") == null ? 0
                        : (long) l.get("paidCents")).sum();
                plan.put("totalCents", total);
                plan.put("paidCents", paid);
                plan.put("remainingCents", Math.max(0, total - paid));
            }
            plans.add(plan);
        }
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("projectId", projectId);
        view.put("supportsUsageAreas", true);
        view.put("supportsPlanPhotos", true);
        view.put("plans", plans);
        return view;
    }

    private Map<Long, JsonNode> planDetails(PostSnapshot post, long projectId, Long materialPlanId) {
        Map<Long, JsonNode> result = new LinkedHashMap<>();
        jdbcTemplate.query("""
                SELECT payload FROM pf_command_event
                WHERE domain='franchise' AND org_id=? AND aggregate_type=? AND aggregate_id=?
                  AND command='eng-material-plan' AND payload::jsonb->>'materialPlanId' IS NOT NULL
                  AND (CAST(? AS text) IS NULL OR payload::jsonb->>'materialPlanId'=?)
                """,
                rs -> {
                    JsonNode snapshot = JsonUtils.parseTree(rs.getString("payload"));
                    result.put(snapshot.path("materialPlanId").asLong(), snapshot);
                }, post.orgId(), AGGREGATE, projectId,
                materialPlanId == null ? null : materialPlanId.toString(),
                materialPlanId == null ? null : materialPlanId.toString());
        return result;
    }

    private Set<Long> effectiveReturnSettlements(PostSnapshot post,long projectId) {
        if (materialReturnSettlements==null) return Set.of();
        try {
            return java.util.Objects.requireNonNullElse(materialReturnSettlements.effectiveSettlements(post,projectId),Set.of());
        } catch (org.springframework.dao.DataAccessException unavailable) {
            // Unknown finance state must not turn into an engineering settlement claim.
            org.slf4j.LoggerFactory.getLogger(EngMaterialService.class).warn("Material return settlement status unavailable");
            return Set.of();
        }
    }

    private static Map<String, Object> movementView(FrEngMaterialMovementDO movement, Set<Long> settledReturns) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", movement.getId().toString());
        row.put("kind", movement.getKind());
        row.put("quantity", movement.getQuantity());
        row.put("settlementStatus", movement.getSettlementStatus());
        if (FrEngMaterialMovementDO.KIND_RETURN.equals(movement.getKind()) && settledReturns.contains(movement.getId()))
            row.put("financeSettlementStatus", "SETTLED");
        row.put("note", movement.getNote());
        row.put("authorUserId", movement.getAuthorUserId().toString());
        row.put("receiverUserId", movement.getReceiverUserId() == null ? null : movement.getReceiverUserId().toString());
        row.put("occurredAt", movement.getCreateTime());
        return row;
    }

    Map<String, Object> supplyView(PostSnapshot post, FrEngSupplyDO supply) {
        FrEngMaterialDO material = materials.selectById(supply.getMaterialId());
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("supplyId", supply.getId());
        view.put("materialId", supply.getMaterialId());
        view.put("materialName", material == null ? null : material.getName());
        view.put("status", supply.getStatus());
        FrEngProjectDO project=projects.selectById(supply.getProjectId());
        if(project!=null && project.getCompanyId()==post.orgId() && (EngProjectService.isFinanceOrAbove(post)
                || post.userId()==project.getManagerUserId()
                || (project.getAssignedEngineerUserId()!=null && post.userId()==project.getAssignedEngineerUserId()))) {
            view.put("payableId",supply.getPayableId()==null?null:String.valueOf(supply.getPayableId()));
        }
        view.put("paid", supply.getPayableId() != null
                && ledger.paidCents(post, supply.getPayableId()) > 0);
        view.put("termsLocked",supply.getPayableId()!=null && ledger.hasActivePayment(post,supply.getPayableId()));
        view.put("termsReviewPending",supply.getPayableId()!=null
                && FrEngSupplyDO.STATUS_PENDING_TERMS.equals(supply.getStatus()));
        var receipts = supplyReceipts.selectBySupply(post.orgId(), supply.getId());
        var balances = reshipBalances(receipts);
        view.put("reshipReviewRequired", balances.values().stream().anyMatch(ReshipBalance::needsReview));
        view.put("receipts", receipts.stream()
                .filter(r -> !pendingReship(r) || !balances.containsKey(r.getParentReceiptId())
                        || balances.get(r.getParentReceiptId()).outstanding())
                .map(r -> {
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("id", r.getId());
                    row.put("kind", r.getKind());
                    row.put("parentReceiptId", r.getParentReceiptId());
                    row.put("transactionNo", r.getTransactionNo());
                    var balance = balances.get(originalId(r));
                    BigDecimal expected = r.getExpectedQuantity();
                    if (balance != null) {
                        if (balance.needsReview()) expected = null;
                        else if (pendingReship(r)) expected = balance.remaining();
                        else if (FrEngSupplyReceiptDO.KIND_RECEIPT.equals(r.getKind())) expected = balance.target();
                    }
                    row.put("expectedQuantity", expected);
                    row.put("actualQuantity", r.getActualQuantity());
                    row.put("quality", r.getQuality());
                    row.put("qualityResolution", r.getQualityResolution());
                    row.put("occurredAt", r.getOccurredAt());
                    row.put("corrections", r.getCorrections());
                    return row;
                }).toList());
        return view;
    }

    private void requireNotPaid(PostSnapshot post, FrEngSupplyDO supply) {
        if (supply.getPayableId() != null && ledger.hasActivePayment(post, supply.getPayableId())) {
            throw exception0(MATERIAL_INVALID.getCode(), "已有付款，请由财务在原付款事项处理");
        }
    }
}
