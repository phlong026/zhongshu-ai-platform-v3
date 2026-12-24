package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.hutool.core.util.StrUtil;
import cn.iocoder.yudao.module.franchise.api.BusinessReceiptPort;
import cn.iocoder.yudao.module.franchise.api.ContractCashSql;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngClosureDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngCollectionDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngCollectionMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngCollectionTermDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngCollectionTermMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectDO;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.IDEMPOTENCY_KEY_REUSED;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.*;

/**
 * 两期收款（D-8）：开工准备即固化约定（START/TOPPING 两行）；登记（collect 码）——
 * **收款侧前置：TOPPING 期收款须封顶节点已完成**（蓝本 :60 方向）；本期累计≤应收 006；
 * 流水全公司唯一；经 BusinessReceiptPort 写通 finance（sourceRef=engineering:{projectId}:{stage}:{collectionId}，
 * 多笔累计制下以本域行 id 作唯一成分）+ 本域留痕（登记即已核算，C4）。
 */
@Service
public class EngCollectionService {

    private static final ZoneId COLLECTION_BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");

    public static final String AGGREGATE = "fr-eng-project";

    private final EngProjectService projectService;
    private final FrEngPlanNodeMapper planNodes;
    private final FrEngCollectionTermMapper collectionTerms;
    private final FrEngCollectionMapper collections;
    private final FranchiseCommands commands;
    private final org.springframework.jdbc.core.JdbcTemplate jdbcTemplate;
    private final cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort unifiedStages;
    private final cn.iocoder.yudao.module.franchise.api.SaleContractQueryPort saleContracts;
    private final EngPlanService planService; // M07-T04 批次#36：收款凭据域侧校验复用（同包 package-visible）
    private final BusinessReceiptPort businessReceipts;

    public EngCollectionService(EngProjectService projectService, FrEngPlanNodeMapper planNodes,
                                FrEngCollectionTermMapper collectionTerms, FrEngCollectionMapper collections,
                                FranchiseCommands commands, BusinessReceiptPort businessReceipts,
                                org.springframework.jdbc.core.JdbcTemplate jdbcTemplate,
                                cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort unifiedStages,
                                cn.iocoder.yudao.module.franchise.api.SaleContractQueryPort saleContracts,
                                EngPlanService planService) {
        this.projectService = projectService;
        this.planNodes = planNodes;
        this.collectionTerms = collectionTerms;
        this.collections = collections;
        this.commands = commands;
        this.businessReceipts = businessReceipts;
        this.jdbcTemplate = jdbcTemplate;
        this.unifiedStages = unifiedStages;
        this.saleContracts = saleContracts;
        this.planService = planService;
    }

    /** Use the same business day for engineering declarations and collections regardless of server time zone. */
    static LocalDate resolveCollectionDate(LocalDate requestedDate, Clock clock) {
        LocalDate today = LocalDate.now(clock.withZone(COLLECTION_BUSINESS_ZONE));
        if (requestedDate == null) return today;
        if (requestedDate.isAfter(today)) {
            throw exception(ENGINEERING_INPUT_INVALID, "收款日期不能晚于今天");
        }
        return requestedDate;
    }

    public record CollectCommand(String stage, BigDecimal amount, String transactionNo,
                                 LocalDate occurredAt, Long fileAssetId, Long stageId, Long planVersion,
                                 String method) {
        public CollectCommand(String stage,BigDecimal amount,String transactionNo,LocalDate occurredAt,
                              Long fileAssetId,Long stageId,Long planVersion) {
            this(stage,amount,transactionNo,occurredAt,fileAssetId,stageId,planVersion,"bank");
        }
        public CollectCommand(String stage,BigDecimal amount,String transactionNo,LocalDate occurredAt,Long fileAssetId) {
            this(stage,amount,transactionNo,occurredAt,fileAssetId,null,null,"bank");
        }
    }

    // ===================== 汇总（两期 expected/confirmed/remaining/due） =====================

    public List<Map<String, Object>> summary(PostSnapshot post, long projectId) {
        return summary(post, projectId, false);
    }

    public List<Map<String, Object>> summary(PostSnapshot post, long projectId, boolean verifiedReceivable) {
        FrEngProjectDO project = projectService.requireProject(post, projectId);
        List<FrEngCollectionTermDO> terms = collectionTerms.selectByProject(post.orgId(), projectId);
        List<FrEngPlanNodeDO> nodes = planNodes.selectByProject(post.orgId(), projectId);
        boolean full = canViewProjectAmounts(post,project);
        List<Map<String, Object>> stages = new ArrayList<>();
        // 统一合同沿用统一实收账；存量工程按原收款单与已核实退款读净额。
        Long unifiedContractId = project.getSaleContractId() != null ? project.getSaleContractId()
                : project.getCustomerId() == null ? null : unifiedStages.activeContractId(post, project.getCustomerId());
        // An agreement migrated to a formal contract must not return as a legacy collection when it was voided.
        if ((project.getSaleContractId() != null || unifiedContractId == null)
                && hasVoidedSignedAgreement(post.orgId(), project.getSaleContractId(), project.getCustomerId())) {
            return List.of();
        }
        var balances = unifiedContractId == null ? List.<cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.StageBalance>of()
                : unifiedStages.stageBalances(post, unifiedContractId);
        var pending = full && unifiedContractId!=null && balances!=null && balances.stream().anyMatch(b->b.stageId()!=null)
                ? pendingByStage(jdbcTemplate,post.orgId(),unifiedContractId) : Map.<Long,Long>of();
        var currentStages = balances == null || balances.isEmpty() ? List.of(FrEngCollectionTermDO.STAGE_SIGN_AFTER,
                FrEngCollectionTermDO.STAGE_BASE_DONE, FrEngCollectionTermDO.STAGE_CAP_DONE)
                : balances.stream().map(cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.StageBalance::stage).toList();
        var legacy = unifiedContractId == null && full && verifiedReceivable
                ? legacyTerms(jdbcTemplate,post.orgId(), projectId) : Map.<String,LegacyTerm>of();
        var legacyCollected = unifiedContractId == null && full && !verifiedReceivable
                ? legacyCollectionNet(post.orgId(), projectId) : Map.<String,Long>of();
        if (unifiedContractId == null && full && verifiedReceivable && terms.stream().anyMatch(t -> t.getAmountCents() > 0)) {
            // Use each actual term once, including pre-migration START/TOPPING. A superseded
            // agreement must not fall back to a fully unpaid placeholder.
            currentStages = new ArrayList<>(legacy.keySet());
        }
        LocalDate today = LocalDate.now(COLLECTION_BUSINESS_ZONE);
        var delivery = unifiedContractId != null && balances != null && balances.stream().anyMatch(b -> b.afterDelivery())
                ? EngPaymentDates.formalDelivery(jdbcTemplate, post.orgId(), projectId, unifiedContractId, today) : null;
        for (String stageCode : currentStages) {
            String stage = unifiedContractId == null ? legacyTermStage(terms, stageCode) : stageCode;
            var current = balances == null ? null : balances.stream().filter(b -> stage.equals(b.stage())).findFirst().orElse(null);
            LegacyTerm agreement = legacy.get(stage);
            boolean review = agreement != null && agreement.needsReview();
            long expected = current != null ? current.expectedCents() : agreement != null ? agreement.expected()
                    : terms.stream().filter(t -> stage.equals(t.getStage())).mapToLong(FrEngCollectionTermDO::getAmountCents).findFirst().orElse(0L);
            long confirmed = current != null ? current.collectedCents() : unifiedContractId != null
                    ? unifiedStages.stageCollectedCents(post, unifiedContractId, stage)
                    : agreement != null ? agreement.confirmed() : legacyCollected.getOrDefault(stage, 0L);
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("stage", stage);
            if (full) {
                if (agreement != null) {
                    row.put("engineeringAgreement", true);
                    row.put("agreementTermId", agreement.termId());
                    row.put("legacyDeliveryPending", agreement.deliveryPending());
                }
                if (review) {
                    // Only opted-in clients receive this format; the established face amount is still known.
                    row.put("expectedCents", expected);
                    row.put("engineeringAgreementNeedsReview", true);
                    row.put("agreementExpectedCents", expected);
                } else {
                    row.put("expectedCents", expected);
                    row.put("confirmedCents", confirmed);
                    row.put("remainingCents", Math.max(0, expected - confirmed));
                }
            }
            var balance=current!=null?current:new cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.StageBalance(stage,expected,confirmed);
            if(current!=null) {
                row.put("stageId",current.stageId());row.put("label",current.label());
                row.put("trigger",current.trigger());row.put("nodeIndex",current.nodeIndex());row.put("planVersion",current.planVersion());
                row.put("afterDelivery", current.afterDelivery());
                if(full && current.stageId()!=null) row.put("pendingCents",pending.getOrDefault(current.stageId(),0L));
            } else row.put("label",stageLabel(stage) + (review ? " · 原收据待核" : ""));
            boolean workEvent=EngPaymentDates.formalWorkEvent(balance);
            var due = workEvent?EngPaymentDates.formalWorkDate(jdbcTemplate,post.orgId(),projectId,unifiedContractId,balance.planVersion(),balance.trigger(),today)
                    :EngPaymentDates.due(balance,nodes,delivery);
            row.put("due",due);
            row.put("waitingForWork",workEvent?due==null:EngPaymentDates.waitingForWork(balance,nodes));
            if (balance.afterDelivery() || EngPaymentDates.futureFixedDate(balance,today))
                row.put("dunningNotDue",balance.afterDelivery()?EngPaymentDates.deliveryTermNotDue(balance,due,today):true);
            row.put("purpose",purposeOf(stage));
            stages.add(row);
        }
        return stages;
    }

    public static Map<Long,Long> pendingByStage(org.springframework.jdbc.core.JdbcTemplate jdbc,long org,long contract) {
        return jdbc.query(ContractCashSql.PENDING_BY_STAGE,rs->{
            Map<Long,Long> amounts=new java.util.HashMap<>();
            while(rs.next()) amounts.put(rs.getLong("stage_id"),rs.getLong("amount"));
            return amounts;
        },org,contract);
    }

    private boolean hasVoidedSignedAgreement(long companyId, Long linkedContractId, Long customerId) {
        Long linkedId = linkedContractId != null ? linkedContractId : customerId;
        if (linkedId == null) return false;
        // The identity predicate is chosen in code; ID and organization are always bound.
        String identity = linkedContractId != null ? "c.id=?" : "c.customer_id=?";
        LocalDate cutoff = LocalDate.now(COLLECTION_BUSINESS_ZONE);
        return Boolean.TRUE.equals(jdbcTemplate.queryForObject("""
                SELECT EXISTS (
                    SELECT 1 FROM fr_sale_contract c
                    JOIN LATERAL (
                        SELECT e.revision,e.occurred_at FROM pf_command_event e
                        WHERE e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
                          AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-void'
                        ORDER BY e.revision LIMIT 1
                    ) v ON true
                    WHERE c.company_id=? AND NOT c.deleted AND c.status='VOIDED'
                      AND c.signed_date<=? AND (v.occurred_at AT TIME ZONE 'Asia/Shanghai')::date<=?
                      AND EXISTS (SELECT 1 FROM pf_command_event e
                          WHERE e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
                            AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-sign'
                            AND e.revision<v.revision)
                      AND
                """ + identity + ")", Boolean.class, companyId, cutoff, cutoff, linkedId));
    }

    private static String legacyTermStage(List<FrEngCollectionTermDO> terms, String stage) {
        String alias = switch (stage) {
            case FrEngCollectionTermDO.STAGE_SIGN_AFTER -> FrEngCollectionTermDO.STAGE_START;
            case FrEngCollectionTermDO.STAGE_CAP_DONE -> FrEngCollectionTermDO.STAGE_TOPPING;
            default -> stage;
        };
        return terms.stream().noneMatch(t -> stage.equals(t.getStage()))
                && terms.stream().anyMatch(t -> alias.equals(t.getStage())) ? alias : stage;
    }

    public record LegacyTerm(String termId, long expected, long confirmed, boolean needsReview, boolean deliveryPending) {}

    private static final String PROJECT_CASH_READ_SCOPE = """
                WITH cfg AS (SELECT ?::bigint org,?::date today),
                agreement_projects AS (SELECT org company_id,?::bigint id FROM cfg)
                """;
    // The compatibility response and the prior delivery hint use the original whole-receipt display.
    // Neither is evidence of a verified legacy balance.
    private static final String LEGACY_COLLECTION_NET = """
                legacy_collection_net AS (
                  SELECT x.stage,COALESCE(sum(CASE WHEN x.receipt_id IS NULL THEN x.amount_cents
                    ELSE r.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f
                      WHERE f.company_id=r.company_id AND f.receipt_id=r.id AND f.status='已核实'
                        AND f.replaced_by_id IS NULL AND NOT f.deleted AND f.date<=d.today),0)
                    END),0) AS collected
                  FROM fr_eng_collection x JOIN agreement_projects p ON x.company_id=p.company_id AND x.project_id=p.id
                  CROSS JOIN cfg d
                  LEFT JOIN fr_fin_receipt r ON r.company_id=x.company_id AND r.id=x.receipt_id
                    AND r.status='已登记' AND NOT r.deleted AND r.received_date<=d.today
                  WHERE x.occurred_at<=d.today GROUP BY x.stage
                )
                """;

    private Map<String, Long> legacyCollectionNet(long companyId, long projectId) {
        String sql = PROJECT_CASH_READ_SCOPE + ", " + LEGACY_COLLECTION_NET
                + " SELECT stage,collected FROM legacy_collection_net";
        return jdbcTemplate.query(sql, rs -> {
            Map<String, Long> values = new LinkedHashMap<>();
            while (rs.next()) values.put(rs.getString("stage"), rs.getLong("collected"));
            return values;
        }, companyId, LocalDate.now(COLLECTION_BUSINESS_ZONE), projectId);
    }

    public static Map<String, LegacyTerm> legacyTerms(org.springframework.jdbc.core.JdbcTemplate jdbcTemplate, long companyId, long projectId) {
        String sql = PROJECT_CASH_READ_SCOPE + ", " + ContractCashSql.ATTRIBUTION
                + ", " + ContractCashSql.ENGINEERING_AGREEMENTS
                + ", " + LEGACY_COLLECTION_NET + """
                SELECT t.id::text,t.stage,t.expected_cents,t.confirmed_cents,t.needs_review,
                       t.expected_cents>COALESCE(h.collected,0) delivery_pending
                FROM engineering_agreed_remaining t LEFT JOIN legacy_collection_net h ON h.stage=t.stage
                ORDER BY CASE t.stage WHEN 'START' THEN 1 WHEN 'SIGN_AFTER' THEN 1 WHEN 'BASE_DONE' THEN 2 ELSE 3 END,t.id
                """;
        return jdbcTemplate.query(sql, rs -> {
            Map<String, LegacyTerm> values = new LinkedHashMap<>();
            while (rs.next()) {
                values.put(rs.getString("stage"), new LegacyTerm(rs.getString("id"), rs.getLong("expected_cents"),
                        rs.getLong("confirmed_cents"), rs.getBoolean("needs_review"), rs.getBoolean("delivery_pending")));
            }
            return values;
        }, companyId, LocalDate.now(COLLECTION_BUSINESS_ZONE), projectId);
    }

    /** Only a verified owner reading a retained roof receipt needs this hint. The command rechecks under lock. */
    public Map<String,Object> toppingReopen(PostSnapshot post, long projectId, List<Map<String,Object>> records) {
        if (!"store".equals(post.orgType()) || !java.util.Set.of("engineer","project-manager").contains(post.roleCode())
                || records.stream().noneMatch(r -> "CAP_DONE".equals(r.get("stage")) || "TOPPING".equals(r.get("stage"))))
            return Map.of();
        var project = projectService.requireProject(post, projectId);
        if (!canViewProjectAmounts(post, project)) return Map.of();
        var nodes = planNodes.selectByProject(post.orgId(), projectId).stream()
                .filter(n -> FrEngPlanNodeDO.MILESTONE_TOPPING.equals(n.getMilestone())
                        && FrEngPlanNodeDO.STATUS_DONE.equals(n.getStatus())).toList();
        if (nodes.size() != 1) return Map.of();
        var node = nodes.get(0);
        var block = planService.toppingBlock(post, project, node, false);
        return Map.of("projectId",Long.toString(projectId),"nodeId",node.getId().toString(),
                "userId",Long.toString(post.userId()),"postId",Long.toString(post.postId()),
                "cleared",block == null,"reason",block == null ? "" : block);
    }

    public List<Map<String,Object>> declarations(PostSnapshot post,long projectId) {
        var project=projectService.requireProject(post,projectId);
        if (!canViewProjectAmounts(post,project)) return List.of();
        var declared=jdbcTemplate.queryForList("""
                SELECT d.id::text AS id,COALESCE(current_stage.stage,s.stage) AS stage,
                    COALESCE(r.amount_cents,d.amount_cents) AS "amountCents",
                    COALESCE(r.received_date,d.received_date)::text AS "receivedDate",
                    d.transaction_no AS "transactionNo",d.method AS method,d.status,d.return_reason AS "returnReason",d.receipt_id::text AS "receiptId",
                    s.stage AS "originalStage",d.amount_cents AS "originalAmountCents",d.received_date::text AS "originalReceivedDate"
                FROM fr_sale_collection_declaration d JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id
                LEFT JOIN fr_fin_receipt r ON r.id=d.receipt_id AND r.company_id=d.company_id
                LEFT JOIN fr_sale_stage_receipt sr ON sr.receipt_id=r.id AND sr.company_id=d.company_id
                LEFT JOIN fr_sale_payment_stage current_stage ON current_stage.id=sr.stage_id
                    AND current_stage.company_id=sr.company_id AND current_stage.contract_id=sr.contract_id
                WHERE d.company_id=? AND EXISTS (
                    SELECT 1 FROM pf_command_event e WHERE e.domain='franchise' AND e.aggregate_type='fr-eng-project'
                    AND e.command='eng-collection-declare' AND e.org_id=d.company_id AND e.aggregate_id=d.id
                    AND e.payload::jsonb->>'projectId'=?)
                ORDER BY COALESCE(r.received_date,d.received_date) DESC,d.id DESC
                """,post.orgId(),Long.toString(projectId));
        if (!"store".equals(post.orgType()) || !java.util.Set.of("engineer","project-manager").contains(post.roleCode())
                || !canViewProjectAmounts(post,project)) return declared;
        var ready=jdbcTemplate.queryForList(cn.iocoder.yudao.module.franchise.api.EngineeringDeclarationSource.RETURNED
                +" AND p.id=?",post.orgId(),post.userId(),projectId);
        var byId=new java.util.HashMap<String,Map<String,Object>>();
        for (var row:ready) byId.put(String.valueOf(row.get("id")),row);
        for (var row:declared) {
            var original=byId.get(row.get("id"));
            if (original==null || !"RETURNED".equals(row.get("status"))
                    || !java.util.Objects.equals(row.get("stage"),original.get("stage"))) continue;
            row.put("replacementStageId",original.get("stageId"));
            row.put("replacementPlanVersion",original.get("planVersion"));
            row.put("canResubmit",true);
        }
        return declared;
    }

    public List<Map<String, Object>> list(PostSnapshot post, long projectId) {
        FrEngProjectDO project = projectService.requireProject(post, projectId);
        boolean full = canViewProjectAmounts(post,project);
        // 原工程留痕用于幂等和追溯；列表当前金额、日期、归属期次以财务原收据为准。
        return jdbcTemplate.query("""
                SELECT c.*,COALESCE(s.stage,c.stage) AS current_stage,
                    COALESCE(r.amount_cents,c.amount_cents) AS current_amount_cents,
                    COALESCE(r.received_date,c.occurred_at) AS current_date,
                    r.method AS current_method
                FROM fr_eng_collection c
                LEFT JOIN fr_fin_receipt r ON r.id=c.receipt_id AND r.company_id=c.company_id
                LEFT JOIN fr_sale_stage_receipt sr ON sr.receipt_id=r.id AND sr.company_id=c.company_id
                LEFT JOIN fr_sale_payment_stage s ON s.id=sr.stage_id AND s.company_id=sr.company_id AND s.contract_id=sr.contract_id
                WHERE c.company_id=? AND c.project_id=?
                ORDER BY COALESCE(r.received_date,c.occurred_at),c.id
                """, (rs, n) -> {
            Map<String, Object> row = new LinkedHashMap<>();
            String stage = rs.getString("current_stage");
            row.put("id", rs.getLong("id"));
            row.put("stage", stage);
            row.put("purpose", stage.equals(rs.getString("stage")) ? rs.getString("purpose") : purposeOf(stage));
            row.put("occurredAt", rs.getObject("current_date", LocalDate.class));
            row.put("registrarUserId", rs.getLong("registrar_user_id"));
            if (full) {
                row.put("transactionNo", rs.getString("transaction_no"));
                row.put("method", rs.getString("current_method"));
                row.put("amountCents", rs.getLong("current_amount_cents"));
                row.put("fileAssetId", rs.getObject("file_asset_id", Long.class));
                row.put("receiptId", rs.getObject("receipt_id", Long.class));
                row.put("originalStage", rs.getString("stage"));
                row.put("originalAmountCents", rs.getLong("amount_cents"));
                row.put("originalOccurredAt", rs.getObject("occurred_at", LocalDate.class));
            }
            return row;
        }, post.orgId(), projectId);
    }

    // ===================== 登记（TOPPING 前置在收款侧 + 累计门禁 + 写通） =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> register(PostSnapshot post, long projectId, CollectCommand cmd, String idempotencyKey) {
        return register(post,projectId,cmd,idempotencyKey,null);
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String,Object> resubmit(PostSnapshot post,long projectId,long originalId,CollectCommand cmd,String idempotencyKey) {
        if (originalId<=0 || cmd.stageId()==null || cmd.stageId()<=0 || cmd.planVersion()==null || cmd.planVersion()<=0
                || !"store".equals(post.orgType()) || !java.util.Set.of("engineer","project-manager").contains(post.roleCode()))
            throw exception(ENGINEERING_INPUT_INVALID,"原到账申报已变更或无权重提");
        var result=new LinkedHashMap<>(register(post,projectId,cmd,idempotencyKey,originalId));
        result.put("replacementDeclarationId",Long.toString(originalId));
        return result;
    }

    private Map<String,Object> register(PostSnapshot post,long projectId,CollectCommand cmd,String idempotencyKey,Long originalId) {
        // A concurrent request may have recorded this receipt while we waited for the project.
        jdbcTemplate.queryForList("SELECT id FROM fr_eng_project WHERE company_id=? AND id=? FOR UPDATE",
                Long.class, post.orgId(), projectId);
        FrEngProjectDO project = projectService.requireProject(post, projectId);
        boolean declaration="engineer".equals(post.roleCode()) || "project-manager".equals(post.roleCode());
        if (declaration) EngGuard.requireOwner(project,post.userId());
        else if (!java.util.Set.of("finance","finance-lead").contains(post.roleCode())) throw exception(ENGINEERING_INPUT_INVALID,"无权办理工程收款");
        EngGuard.requireActionAllowed(projectService.closureOf(post, projectId), "collect");
        // Normalize every business fact before replay lookup. Keep the old payload only as a
        // compatibility fingerprint; legacy hits are accepted only after checking the persisted row.
        String stageRaw = cmd.stage() == null ? "" : cmd.stage().trim();
        String stage;
        if (FrEngCollectionTermDO.STAGE_TOPPING.equals(stageRaw)) {
            stage = FrEngCollectionTermDO.STAGE_CAP_DONE;
        } else if (java.util.Set.of("SIGN_AFTER","BASE_DONE","CAP_DONE","tail").contains(stageRaw)
                || stageRaw.matches("STAGE_[0-9]+")) {
            stage = stageRaw;
        } else throw exception(ENGINEERING_INPUT_INVALID,"收款节点不合法，请刷新合同付款计划");

        String method = cmd.method() == null ? "" : cmd.method().trim();
        if (!java.util.Set.of("bank", "cash", "other").contains(method)) {
            throw exception(ENGINEERING_INPUT_INVALID, "请选择有效的收款方式");
        }
        String rawTransactionNo = StrUtil.trim(cmd.transactionNo());
        final String transactionNo = StrUtil.isBlank(rawTransactionNo) ? null : rawTransactionNo;
        if ("bank".equals(method) && transactionNo == null) {
            throw exception(ENGINEERING_INPUT_INVALID, "银行转账请填写银行流水号");
        }
        if (cmd.fileAssetId() == null) {
            throw exception(ENGINEERING_INPUT_INVALID, "请上传本笔实际到账凭据");
        }
        LocalDate date = resolveCollectionDate(cmd.occurredAt(), Clock.systemUTC());
        long amount = EngGuard.requirePositiveCents(cmd.amount());

        Map<String, Object> legacyPayload = new LinkedHashMap<>();
        legacyPayload.put("stage", cmd.stage());
        legacyPayload.put("amount", cmd.amount() == null ? null : cmd.amount().toPlainString());
        legacyPayload.put("transactionNo", cmd.transactionNo());
        // Only bank transfers may use the pre-method command fingerprint during upgrade replay.
        if (!"bank".equals(method)) legacyPayload.put("method", method);

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("projectId", projectId);
        payload.put("stage", stage);
        payload.put("amountCents", amount);
        payload.put("transactionNo", transactionNo);
        payload.put("method", method);
        // A missing date is part of the original request; the server's default day is not.
        payload.put("occurredAt", cmd.occurredAt() == null ? null : date.toString());
        payload.put("fileAssetId", cmd.fileAssetId());
        payload.put("dateProvided", cmd.occurredAt() != null);
        if (declaration) {
            payload.put("stageId",cmd.stageId()); payload.put("planVersion",cmd.planVersion());
        }

        String replayCommand = declaration ? "eng-collection-declare" : "eng-collect";
        if (originalId!=null) payload.put("replacementDeclarationId",originalId);
        var replayed = originalId!=null ? commands.replayed(post,idempotencyKey,payload)
                : commands.replayed(post, idempotencyKey, payload, legacyPayload, event -> {
            // The previous version fingerprinted the resolved day. Recover only from a matching
            // recorded collection, never from today's default or another project's receipt.
            if (!AGGREGATE.equals(event.getAggregateType())
                    || !replayCommand.equals(event.getCommand())) {
                return null;
            }
            var original = cn.iocoder.yudao.framework.common.util.json.JsonUtils.parseTree(event.getPayload());
            if (!original.has("projectId")) return null;
            boolean recordedMethod = original.has("method");
            if (recordedMethod && !method.equals(original.path("method").asText())) return null;
            if (!recordedMethod && !"bank".equals(method)) return null;
            Map<String, Object> recordedPayload = new LinkedHashMap<>(payload);
            // The previous full payload included project/date/evidence facts but predated the
            // explicit method field. Only a bank request can safely inherit that historical default.
            if (!recordedMethod) recordedPayload.remove("method");
            if (!original.has("dateProvided")) recordedPayload.remove("dateProvided");
            if (!original.has("dateProvided") && cmd.occurredAt() == null) {
                // Older fingerprints stored the server-resolved day even when the caller omitted it.
                var day = event.getOccurredAt().atZoneSameInstant(java.time.ZoneId.systemDefault()).toLocalDate();
                recordedPayload.put("occurredAt", day.toString());
            }
            return recordedPayload;
        });
        if (replayed.isPresent()) {
            var event = replayed.get();
            if (declaration && AGGREGATE.equals(event.getAggregateType()) && "eng-collection-declare".equals(event.getCommand())) {
                return Map.of("receiptId",0,"declarationId",event.getAggregateId(),"stageStatus","PENDING_CONFIRMATION","replayed",true);
            }
            if (!AGGREGATE.equals(event.getAggregateType()) || !"eng-collect".equals(event.getCommand())) {
                throw exception(IDEMPOTENCY_KEY_REUSED);
            }
            // A legacy fingerprint did not contain project/date/evidence. Verify these facts against
            // the immutable collection row before accepting an upgrade-era retry.
            FrEngCollectionDO prior = collections.selectById(event.getAggregateId());
            if (prior == null
                    || !java.util.Objects.equals(prior.getProjectId(), projectId)
                    || !java.util.Objects.equals(prior.getStage(), stage)
                    || !java.util.Objects.equals(prior.getAmountCents(), amount)
                    || !java.util.Objects.equals(prior.getTransactionNo(), transactionNo)
                    || !java.util.Objects.equals(prior.getFileAssetId(), cmd.fileAssetId())
                    || (cmd.occurredAt() != null && !java.util.Objects.equals(prior.getOccurredAt(), date))) {
                throw exception(IDEMPOTENCY_KEY_REUSED);
            }
            return Map.of("collectionId", prior.getId(),
                    "receiptId", prior.getReceiptId() == null ? 0 : prior.getReceiptId(), "replayed", true);
        }
        // M07-T04 批次#36：收款凭据资产域侧校验（填了即验——假 ID/跨组织/未 ACCEPTED/类型不符全拒；
        // 与 prepare/start/deliver 同款 requireValidAsset，十动作资产链收口）
        if (declaration) planService.requireOwnCollectionProof(post,cmd.fileAssetId());
        else if (cmd.fileAssetId() != null) {
            // R2 P1-2：收款凭据允许 FIN_VOUCHER（finance 岗在 FIN_VOUCHER 通道白名单内——ENG 类通道
            // 角色矩阵排除 finance，签票阶段即 403；v3 侧 collect 同步改传 FIN_VOUCHER）
            planService.requireValidAsset(post, cmd.fileAssetId(),
                    java.util.Set.of("ENG_SITE_PHOTO", "ENG_DRAWING", "FIN_VOUCHER"), "收款");
        }
        // M07-T06/I05（R1 P1-1）：统一实收账——工程收款写通销售统一合同期次（资金事实唯一在
        // fr_fin_receipt + fr_sale_stage_receipt），本域 fr_eng_collection 行仅作留痕引用统一 receiptId，
        // 不参与余额累计；收款余额与资金门禁通过统一合同期次端口读取。
        // 期次归一：三枚举精确匹配；存量旧值 TOPPING 显式映射 CAP_DONE（v3 接线随 M07-T02）；
        // 其它未知值显式拒绝（不得静默错期入账——R1 P2-8）。

        // 门禁（R2 P1-3 与销售域对齐）：仅 CAP_DONE 保留封顶节点门禁（与 CAP_DONE 触发语义精确对应）；
        // BASE_DONE 不设节点门禁——「任意非封顶 DONE 即可触发」被 R1 判过松，而项目无基础里程碑，
        // 与销售域 BASE_DONE 收款语义保持一致（无节点门禁）；「基础完成留痕」由 M07-T04 现场记录链
        // 承接并登记执行记录。SIGN_AFTER 无节点门禁。
        if (FrEngCollectionTermDO.STAGE_CAP_DONE.equals(stage)
                && !EngGuard.toppingDone(planNodesForGate(post, projectId))) {
            throw exception(ENGINEERING_INPUT_INVALID, "请先完成主体封顶");
        }
        // M07-T06/I05（R1 P1-1）：统一链收款——资金事实唯一在 fr_fin_receipt + fr_sale_stage_receipt
        //（限额/幂等/审计/财务登记全在 sales 统一侧，本域不再自建财务收据镜像）；
        // 无活跃统一合同 → 拒绝（I05 规则从严：同一甲方建房必须有统一合同才能收款）
        // R2 P1-2：以工程档案冻结的合同身份为准（prepare 已冻结；未冻结回退当前活跃）——
        // 冻结 A、当前活跃 B（客户作废重签）时拒绝收款并提示重新对账，防止款项错期入账
        Long frozenContractId = jdbcTemplate.queryForObject(
                "SELECT sale_contract_id FROM fr_eng_project WHERE id = ?", Long.class, projectId);
        Long activeContractId = project.getCustomerId() == null ? null
                : unifiedStages.activeContractId(post, project.getCustomerId());
        Long contractId = frozenContractId != null ? frozenContractId : activeContractId;
        if (contractId == null) {
            throw exception(ENGINEERING_INPUT_INVALID, "请先签订统一建房合同（统一实收账收款前提）");
        }
        // The unified stage read locks the contract until this registration commits. Recheck the
        // customer's active contract under that same lock before accepting a branch's payment.
        var balances=unifiedStages.stageBalances(post,contractId);
        if (project.getCustomerId()!=null && !java.util.Objects.equals(contractId,unifiedStages.activeContractId(post,project.getCustomerId()))) {
            throw exception(ENGINEERING_INPUT_INVALID,
                    "统一建房合同已变更（作废重签），请先重新核对合同付款计划");
        }
        if(balances!=null && !balances.isEmpty() && balances.stream().noneMatch(b->stage.equals(b.stage())))
            throw exception(ENGINEERING_INPUT_INVALID,"合同付款节点不存在或已调整，请刷新后重试");
        if (declaration && (balances==null || balances.stream().noneMatch(b -> stage.equals(b.stage())
                && java.util.Objects.equals(b.stageId(),cmd.stageId()) && b.planVersion()!=null
                && java.util.Objects.equals(b.planVersion().longValue(),cmd.planVersion())))) throw exception(ENGINEERING_INPUT_INVALID,"付款计划已有变化，请刷新核对本期");
        if (declaration && balances.stream().noneMatch(b -> stage.equals(b.stage())
                && amount<=b.expectedCents()-b.collectedCents())) throw exception(ENGINEERING_INPUT_INVALID,"本次登记超过该期余款，请刷新核对");
        var unified = unifiedStages.collectStage(post, contractId, stage,
                new cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.CollectInput(
                        amount, method, transactionNo, date, cmd.fileAssetId(),declaration?idempotencyKey:null,
                        originalId==null ? null : new cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.EngineeringReplacement(
                                originalId,projectId,cmd.stageId(),cmd.planVersion())));
        if (declaration) {
            if (!"PENDING_CONFIRMATION".equals(unified.stageStatus()) || unified.declarationId()==null)
                throw new IllegalStateException("工程收款申报未返回待核实原单");
            if (unified.replayed() && !Boolean.TRUE.equals(jdbcTemplate.queryForObject("""
                    SELECT EXISTS(SELECT 1 FROM pf_command_event WHERE domain='franchise' AND aggregate_type=?
                    AND aggregate_id=? AND command='eng-collection-declare' AND org_id=? AND payload::jsonb->>'projectId'=?)
                    """,Boolean.class,AGGREGATE,unified.declarationId(),post.orgId(),Long.toString(projectId)))) {
                throw exception(ENGINEERING_INPUT_INVALID,"这笔流水已提交，请核对本工程原单");
            }
            commands.record(post,AGGREGATE,unified.declarationId(),com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),
                    "eng-collection-declare",payload,idempotencyKey);
            return Map.of("receiptId",0,"declarationId",unified.declarationId(),"stageStatus",unified.stageStatus(),"replayed",unified.replayed());
        }
        // 工程留痕行：引用统一 receiptId（不参与余额累计——读侧经统一端口）
        FrEngCollectionDO collection = new FrEngCollectionDO().setCompanyId(post.orgId())
                .setProjectId(projectId).setStage(stage).setAmountCents(amount)
                .setTransactionNo(transactionNo).setOccurredAt(date)
                .setFileAssetId(cmd.fileAssetId())
                .setPurpose(purposeOf(stage))
                .setRegistrarUserId(post.userId());
        collections.insert(collection);
        collections.updateById(new FrEngCollectionDO().setId(collection.getId()).setReceiptId(unified.receiptId()));
        commands.record(post, AGGREGATE, collection.getId(),
                projectService.bumpRevision(post, project),
                "eng-collect", payload, idempotencyKey);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("collectionId", collection.getId());
        view.put("receiptId", unified.receiptId());
        view.put("replayed", unified.replayed());
        return view;
    }
    /** M07-T06 三期门禁用节点读取 */
    private List<FrEngPlanNodeDO> planNodesForGate(PostSnapshot post, long projectId) {
        return planNodes.selectByProject(post.orgId(), projectId);
    }

    static boolean canViewProjectAmounts(PostSnapshot post,FrEngProjectDO project) {
        return EngProjectService.isFinanceOrAbove(post) || (java.util.Set.of("engineer","project-manager").contains(post.roleCode())
                && (java.util.Objects.equals(project.getManagerUserId(),post.userId())
                || java.util.Objects.equals(project.getAssignedEngineerUserId(),post.userId())));
    }

    private static String purposeOf(String stage) {
        return switch (stage) {
            case FrEngCollectionTermDO.STAGE_BASE_DONE -> FrEngCollectionDO.PURPOSE_BASE_DONE;
            case FrEngCollectionTermDO.STAGE_CAP_DONE,FrEngCollectionTermDO.STAGE_TOPPING -> FrEngCollectionDO.PURPOSE_TOPPING;
            case FrEngCollectionTermDO.STAGE_SIGN_AFTER,FrEngCollectionTermDO.STAGE_START -> FrEngCollectionDO.PURPOSE_START;
            default -> "工程进度款";
        };
    }

    private static String stageLabel(String stage) {
        return switch (stage) {
            case FrEngCollectionTermDO.STAGE_SIGN_AFTER -> "签约后";
            case FrEngCollectionTermDO.STAGE_BASE_DONE -> "基础完成后";
            case FrEngCollectionTermDO.STAGE_CAP_DONE -> "封顶后";
            case FrEngCollectionTermDO.STAGE_START -> "开工款";
            case FrEngCollectionTermDO.STAGE_TOPPING -> "封顶款";
            default -> stage;
        };
    }

}
