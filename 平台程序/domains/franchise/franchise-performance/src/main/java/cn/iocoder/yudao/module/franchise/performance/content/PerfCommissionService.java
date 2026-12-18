package cn.iocoder.yudao.module.franchise.performance.content;

import cn.hutool.core.util.StrUtil;
import cn.iocoder.yudao.module.franchise.api.PerformancePayablePort;
import cn.iocoder.yudao.module.franchise.api.CommissionPaymentReviewPort;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort;
import cn.iocoder.yudao.module.franchise.performance.dal.FrPerfCommissionPolicyDO;
import cn.iocoder.yudao.module.franchise.performance.dal.FrPerfCommissionPolicyMapper;
import cn.iocoder.yudao.module.franchise.performance.dal.FrPerfCommissionReleaseDO;
import cn.iocoder.yudao.module.franchise.performance.dal.FrPerfCommissionReleaseMapper;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.*;

/**
 * 回款提成（3.9 / D-6）：policy（严格 boss；对半下取整两列；**已有 release 后整行锁定 004**，
 * 无 release 修改=version+1）→ release（finance 族；净实收足额 007；经 PayablePort 生成 finance 应付，
 * agreementRef=perf-commission:{policyId}:v{version} 兜底标识）→ reconcile（严格 boss；收款变化人工核对）。
 * 净实收（F14）：required=fr_eng_collection_term 该 stage 约定；received=fr_eng_collection 该 stage
 * 合计−fr_fin_refund（关联已核实）；对账状态机五态（F15）。
 */
@Service
public class PerfCommissionService implements CommissionPaymentReviewPort {
    private static final Pattern REFUNDED_CONTRACT_STAGE = Pattern.compile(
            "(?<stageKey>required:(?<required>[1-9][0-9]{0,18})\\|unified:[1-9][0-9]{0,18}:(?:SIGN_AFTER|BASE_DONE|CAP_DONE):)"
                    + "(?<net>0|[1-9][0-9]{0,18})\\|refunded:(?<refund>[1-9][0-9]{0,18})");

    public static final String AGGREGATE = "fr-perf-commission";

    private final FrPerfCommissionPolicyMapper policies;
    private final FrPerfCommissionReleaseMapper releases;
    @jakarta.annotation.Resource
    private org.springframework.beans.factory.ObjectProvider<ContractCommissionService> contractCommissions;
    private final PerformancePayablePort payables;
    private final FranchiseCommands commands;
    private final cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort unifiedStages;
    private final JdbcTemplate jdbc;
    private final cn.iocoder.yudao.module.platform.org.SystemDirectory systemDirectory;

    public PerfCommissionService(FrPerfCommissionPolicyMapper policies,
                                 FrPerfCommissionReleaseMapper releases,
                                 PerformancePayablePort payables, FranchiseCommands commands,
                                 JdbcTemplate jdbc,
                                 cn.iocoder.yudao.module.platform.org.SystemDirectory systemDirectory,
            cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort unifiedStages) {
        this.policies = policies;
        this.releases = releases;
        this.payables = payables;
        this.commands = commands;
        this.unifiedStages = unifiedStages;
        this.jdbc = jdbc;
        this.systemDirectory = systemDirectory;
    }

    // ===================== 策略（严格 boss） =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> policy(PostSnapshot post, long projectId, long totalCents, long signAfterCents,
                                      long baseDoneCents, long capDoneCents, long assigneeUserId,
                                      String assigneeName, String evidenceRef, String note,
                                      String idempotencyKey) {
        if (!"boss".equals(post.roleCode())) {
            throw exception(PERFORMANCE_FORBIDDEN); // 严格 boss（owner 可看不可改）
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("projectId", projectId);
        payload.put("totalCents", totalCents);
        payload.put("signAfterCents", signAfterCents);
        payload.put("baseDoneCents", baseDoneCents);
        payload.put("capDoneCents", capDoneCents);
        payload.put("assigneeUserId", assigneeUserId);
        payload.put("assigneeName", StrUtil.nullToEmpty(assigneeName));
        payload.put("evidenceRef", StrUtil.nullToEmpty(evidenceRef));
        payload.put("note", StrUtil.nullToEmpty(note));
        // R2 P1-11：跨升级重放兼容——replayed 对哈希不符会抛错，不能两形状串行比对。
        // 改为直接探测该键已有事件（同键即存量重放/新首次判定依据）：事件存在=重放返回既有；
        // 不存在=新请求走 canonical 比对。同键异内容拒绝语义由 canonical 哈希保留。
        // R5 P1：重放检查改 commandLog 裸查 + 载荷哈希自比对——跨升级旧形状/新形状事件统一按
        // 「键存在且载荷哈希一致→重放返回既有；键存在但哈希不一致→抛 IDEMPOTENCY_KEY_REUSED
        // （同键异内容拒绝语义保留）；键不存在→新请求继续 canonical 流程」。
        // 裸查键=scopedKey 同款格式（franchise:{userId}:{maxLength(80)}）。
        try {
            var prior = jdbc.queryForMap(
                    "SELECT aggregate_id, payload_hash FROM pf_command_event "
                            + "WHERE domain = ? AND idempotency_key = ? LIMIT 1",
                    FranchiseRoles.DOMAIN, scopedProbeKey(post, idempotencyKey));
            String incomingHash = cn.hutool.crypto.digest.DigestUtil.sha256Hex(
                    cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(payload));
            if (!incomingHash.equals(String.valueOf(prior.get("payload_hash")))) {
                throw exception(cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.IDEMPOTENCY_KEY_REUSED);
            }
            return row(post, projectId);
        } catch (org.springframework.dao.EmptyResultDataAccessException ignored) {
            // 无存量事件：新请求继续 canonical 流程
        }
        if (totalCents <= 0 || totalCents > 10_000_000_000L || assigneeUserId <= 0
                || StrUtil.isBlank(evidenceRef) || (StrUtil.isBlank(note) && !evidenceRef.stripLeading().startsWith("{"))) {
            throw exception(PERF_INPUT_INVALID, "请填写提成总额、在岗归属人、凭据与说明");
        }
        var proof=resolveVoucher(post,evidenceRef,note);
        ContractCommissionService.excludeContractRule(jdbc,post.orgId(),projectId);
        FrPerfCommissionPolicyDO current = policies.selectByProject(post.orgId(), projectId);
        // R2 P2-17：policy 行锁前置（硬锁检查与 release 竞争窗口互斥——先锁再查 release）
        if (current != null) {
            jdbc.queryForMap("SELECT id FROM fr_perf_commission_policy WHERE id = ? FOR UPDATE", current.getId());
            current = policies.selectById(current.getId()); // 锁内重读
            if (!releases.selectByPolicy(post.orgId(), current.getId()).isEmpty()) {
                throw exception(COMMISSION_POLICY_LOCKED); // 硬锁（蓝本 :77）
            }
        }
        // P1-5：归属人须本组织在岗（职务真源+姓名服务端快照——客户端名不进 finance recipient）
        var member = requireActiveMember(post, assigneeUserId);
        // P1-5：项目须归属当前组织
        java.util.List<Long> projectOrgs = jdbc.queryForList(
                "SELECT company_id FROM fr_eng_project WHERE id = ?", Long.class, projectId);
        if (projectOrgs.isEmpty() || projectOrgs.get(0) == null || projectOrgs.get(0) != post.orgId()) {
            throw exception(PERF_INPUT_INVALID, "工程不存在或不属于当前组织"); // R2 P2-7：零行稳定返回 001
        }
        // M10-T07/R1 P1-3：显式三期（签约后/基础完成后/封顶后，Σ=total，各期≥0）——
        // 不自动二分（违反「不自动改比例/发放次数」；baseDone 兼容默认 0 时由调用方传 signAfter=total）
        long signAfter = signAfterCents;
        long baseDone = baseDoneCents;
        long topping = capDoneCents;
        if (signAfter==0 && baseDone==0 && topping==0 && evidenceRef.stripLeading().startsWith("{")) {
            if(proof.installments()==null) throw exception(PERF_INPUT_INVALID,"请在员工网页「经营看板 → 旧版提成凭据」填写三期金额，使用规则保存凭据码");
            signAfter=proof.installments()[0];
            baseDone=proof.installments()[1];
            topping=proof.installments()[2];
        }
        if (signAfter < 0 || baseDone < 0 || topping < 0) {
            throw exception(PERF_INPUT_INVALID, "三期提成金额须为不小于 0 的数字");
        }
        if (signAfter + baseDone + topping != totalCents) {
            throw exception(PERF_INPUT_INVALID, "三期提成之和必须等于提成总额");
        }
        long policyRowId;
        if (current == null) {
            policyRowId = cn.hutool.core.util.IdUtil.getSnowflakeNextId();
            jdbc.update("INSERT INTO fr_perf_commission_policy (id, company_id, project_id, total_cents, "
                    + "assignee_user_id, assignee_name, start_cents, topping_cents, base_done_cents, version, "
                    + "evidence_ref, note, author_user_id, create_time, update_time) "
                    + "VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,now(),now())",
                    policyRowId, post.orgId(), projectId, totalCents, assigneeUserId,
                    member.name(), signAfter, topping, baseDone,
                    proof.id(), proof.note(), post.userId());
        } else {
            String history = JsonUtil.append(current.getHistory(), Map.of(
                    "version", current.getVersion(), "totalCents", current.getTotalCents(),
                    "assigneeUserId", current.getAssigneeUserId(),
                    "at", String.valueOf(java.time.OffsetDateTime.now())));
            policies.updateById(new FrPerfCommissionPolicyDO().setId(current.getId())
                    .setTotalCents(totalCents).setAssigneeUserId(assigneeUserId)
                    .setAssigneeName(member.name())
                    .setStartCents(signAfter).setToppingCents(topping).setBaseDoneCents(baseDone)
                    .setVersion(current.getVersion() + 1)
                    .setEvidenceRef(proof.id()).setNote(proof.note()));
            JsonUtil.updateJsonb(jdbc, "fr_perf_commission_policy", Map.of("history", history),
                    current.getId(), post.orgId());
            policyRowId = current.getId();
        }
        // P1-1：record revision=实际落库版本（新建=1、升版=version+1，与重放路径同源）
        FrPerfCommissionPolicyDO saved = policies.selectByProject(post.orgId(), projectId);
        commands.record(post, AGGREGATE, policyRowId,
                saved == null ? 1 : saved.getVersion(), "perf-commission-policy", payload, idempotencyKey);
        return row(post, projectId);
    }

    // ===================== 生成应付（finance 族） =====================

    /** M10-T07：三期归一（SIGN_AFTER/BASE_DONE/CAP_DONE 精确匹配；存量 START/TOPPING 显式映射；未知拒绝） */
    private static String requireStage(String stage) {
        return switch (stage == null ? "" : stage) {
            case FrPerfCommissionReleaseDO.STAGE_SIGN_AFTER -> FrPerfCommissionReleaseDO.STAGE_SIGN_AFTER;
            case FrPerfCommissionReleaseDO.STAGE_BASE_DONE -> FrPerfCommissionReleaseDO.STAGE_BASE_DONE;
            case FrPerfCommissionReleaseDO.STAGE_CAP_DONE -> FrPerfCommissionReleaseDO.STAGE_CAP_DONE;
            case FrPerfCommissionReleaseDO.STAGE_START -> FrPerfCommissionReleaseDO.STAGE_SIGN_AFTER; // 存量显式映射
            case FrPerfCommissionReleaseDO.STAGE_TOPPING -> FrPerfCommissionReleaseDO.STAGE_CAP_DONE; // 存量显式映射
            default -> throw exception(PERF_INPUT_INVALID, "stage 须为 签约后/基础完成后/封顶后（或存量 START/TOPPING）");
        };
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> release(PostSnapshot post, long projectId, String stage, String idempotencyKey) {
        PerfSupport.requireFinance(post); // P1-4：服务层 finance 族校验
        String stageKey = requireStage(stage);
        Map<String, Object> payload = Map.of("projectId", projectId, "stage", stageKey);
        var replayed = commands.replayed(post, idempotencyKey, payload);
        if (replayed.isPresent()) {
            return row(post, projectId);
        }
        FrPerfCommissionPolicyDO policy = requirePolicy(post, projectId);
        FrPerfCommissionReleaseDO existing = releases.selectByProjectAndStage(post.orgId(), projectId, stageKey);
        if (existing != null) {
            return row(post, projectId); // 幂等：已有应付直接返回
        }
        StageFacts facts = stageFacts(post, projectId, stageKey);
        if (!facts.eligible) {
            throw exception(COMMISSION_NOT_ELIGIBLE,
                    stageLabel(stageKey));
        }
        // M10-T07：三期提成金额按 release stage 取对应期约定（BASE_DONE=新增期；其余沿用存量两列）
        long amountCents = FrPerfCommissionReleaseDO.STAGE_BASE_DONE.equals(stageKey)
                ? policy.getBaseDoneCents()
                : (FrPerfCommissionReleaseDO.STAGE_SIGN_AFTER.equals(stageKey)
                        || FrPerfCommissionReleaseDO.STAGE_START.equals(stageKey)
                        ? policy.getStartCents() : policy.getToppingCents());
        if (amountCents <= 0) {
            throw exception(COMMISSION_NOT_ELIGIBLE, "该期提成未约定（0=未约定），不能生成应付");
        }
        String sourceRef = projectId + ":" + stageKey.toLowerCase();
        // P2-7 兜底标识：财务侧可识别提成应付+规则版本
        long payableId = payables.registerPayable(post, new PerformancePayablePort.PayableCommand(
                projectId, sourceRef, policy.getAssigneeName(), amountCents,
                "perf-commission:" + policy.getId() + ":v" + policy.getVersion(),
                stageLabel(stageKey) + "足额到账后提成"));
        long relId = cn.hutool.core.util.IdUtil.getSnowflakeNextId();
        jdbc.update("INSERT INTO fr_perf_commission_release (id, company_id, policy_id, project_id, stage, "
                        + "payable_id, policy_version, receipt_signature, receipt_ids, release_user_id, "
                        + "release_at, create_time, update_time) VALUES (?,?,?,?,?,?,?,?,CAST(? AS jsonb),?,?,now(),now())",
                relId, post.orgId(), policy.getId(), projectId, stageKey, payableId, policy.getVersion(),
                facts.signature, cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(facts.receiptIds),
                post.userId(), java.time.OffsetDateTime.now());
        commands.record(post, AGGREGATE, relId,
                PerfSupport.nextAggregateRevision(jdbc, AGGREGATE, relId), "perf-commission-release", payload, idempotencyKey);
        return row(post, projectId);
    }

    // ===================== 人工核对（严格 boss） =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> reconcile(PostSnapshot post, long projectId, String stage,
                                         String evidenceRef, String note, String idempotencyKey) {
        if (!"boss".equals(post.roleCode())) {
            throw exception(PERFORMANCE_FORBIDDEN);
        }
        String stageKey = requireStage(stage); // R2 P2-19：reconcile 同样严格校验
        var replayed = commands.replayed(post, idempotencyKey, Map.of("projectId", projectId, "stage", stageKey,
                "evidenceRef", StrUtil.nullToEmpty(evidenceRef), "note", StrUtil.nullToEmpty(note)));
        if (replayed.isPresent()) {
            return row(post, projectId);
        }
        FrPerfCommissionPolicyDO currentPolicy = requirePolicy(post, projectId);
        // R2 P2-17：release 行锁——并发核对在锁内重读，JSON 数组追加不丢失
        jdbc.queryForMap("SELECT id FROM fr_perf_commission_release WHERE project_id = ? AND stage = ? "
                + "AND company_id = ? FOR UPDATE", projectId, stageKey, post.orgId());
        FrPerfCommissionReleaseDO rel = releases.selectByProjectAndStage(post.orgId(), projectId, stageKey);
        if (rel == null) {
            throw exception(COMMISSION_RELEASE_INVALID);
        }
        StageFacts facts = stageFacts(post, projectId, stageKey);
        // M10-T05：已付留痕核对路径——已付>0 时即使净额不足（退款/冲正后）也可独立异常留痕核对
        //（「实际已付即使 reviewDue/超正常余额也可独立异常留痕，不绕有效账上限；无自动扣薪/追回」）；
        // 未释放/已释放未付且净额不足 → 仍拒绝（待足额后核对）
        PaymentBalance balance = paymentBalance(rel);
        long paidForStage = balance.net();
        if (!facts.eligible && balance.gross() <= 0) {
            throw exception(COMMISSION_NOT_ELIGIBLE,
                    "退款、冲正或更正后净实收仍未足额，" + ("START".equals(stageKey) ? "开工款" : "封顶款"));
        }
        if (StrUtil.isBlank(evidenceRef) || (StrUtil.isBlank(note) && !evidenceRef.stripLeading().startsWith("{"))) {
            throw exception(PERF_INPUT_INVALID, "请上传人工核对依据并填写说明");
        }
        long agreed = policyAmountOf(rel);
        String reviewedPaid = lastReviewedPaid(rel);
        // 旧页面也可能提交另一幂等键。在行锁内确认同一笔已付清提成是否已经办结。
        if (Long.toString(paidForStage).equals(reviewedPaid)
                && (paidForStage == agreed || balance.appliedReturn() > 0)
                && !reviewDue(currentPolicy, rel, facts, agreed, balance, reviewedPaid)) {
            return row(post, projectId);
        }
        Map<String, Object> record = new LinkedHashMap<>();
        var proof=resolveVoucher(post,evidenceRef,note);
        record.put("previousReceiptSignature", rel.getReceiptSignature());
        record.put("receiptSignature", facts.signature);
        record.put("evidenceRef", proof.id());
        record.put("note", proof.note());
        record.put("actorUserId", post.userId());
        record.put("at", String.valueOf(java.time.OffsetDateTime.now()));
        // M10-T05：已付留痕核对记录差额（正=少付待补、负=超付异常；无自动扣薪——仅立账展示）
        // R2 P1-1 修正：差额口径=提成义务两侧（paidForStage=提成已付 vs amount=提成应付）——
        // 此前混用 facts.received（客户阶段净收款，8 万级）与提成已付（千元级）导致差额 -79000 误记；
        // 阶段净收款作为到账事实单列，不进差额
        record.put("paidCents", paidForStage);
        record.put("grossPaidCents", balance.gross());
        record.put("appliedPaymentReturnCents", balance.appliedReturn());
        record.put("commissionAmountCents", agreed);
        record.put("diffCents", paidForStage - agreed);
        record.put("stageNetCollectedCents", facts.received);
        record.put("stageRequiredCents", facts.required);
        record.put("collectionShortfallCents", Math.max(0, facts.required - facts.received));
        JsonUtil.updateJsonb(jdbc, "fr_perf_commission_release", Map.of(
                "receipt_ids", cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(facts.receiptIds),
                "reconciliations", JsonUtil.append(rel.getReconciliations(), record)),
                rel.getId(), post.orgId());
        jdbc.update("UPDATE fr_perf_commission_release SET receipt_signature = ? WHERE id = ? AND company_id = ?",
                facts.signature, rel.getId(), post.orgId());
        commands.record(post, AGGREGATE, rel.getId(),
                PerfSupport.nextAggregateRevision(jdbc, AGGREGATE, rel.getId()), "perf-commission-reconcile",
                Map.of("projectId", projectId, "stage", stageKey,
                        "evidenceRef", StrUtil.nullToEmpty(evidenceRef), "note", StrUtil.nullToEmpty(note)),
                idempotencyKey);
        return row(post, projectId);
    }

    // ===================== 净实收与对账视图 =====================

    @jakarta.annotation.Resource private cn.iocoder.yudao.module.franchise.api.AssetAccessPort assets;
    @jakarta.annotation.Resource private cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort serviceAccounts;

    record Voucher(String id, String note, long[] installments) {}
    private static final java.util.regex.Pattern LEGACY_PROOF = java.util.regex.Pattern.compile(
            "\\s*\\[凭据#([1-9][0-9]{0,18})(?: 分期 ([0-9]{1,11})/([0-9]{1,11})/([0-9]{1,11}))?\\]$");
    private static final String LEGACY_HELP="请更新小程序，或登录员工网页，在「经营看板 → 旧版提成凭据」上传文件，把生成的凭据码粘贴到小程序的依据说明末尾，再提交。";

    static Voucher parseVoucher(String reference, String note) {
        long[] installments=null;
        if(reference!=null && reference.stripLeading().startsWith("{")) {
            var marker=LEGACY_PROOF.matcher(StrUtil.nullToEmpty(note).trim());
            if (!marker.find()) throw exception(PERF_INPUT_INVALID,LEGACY_HELP);
            reference=marker.group(1);
            if(marker.group(2)!=null) installments=new long[]{Long.parseLong(marker.group(2)),Long.parseLong(marker.group(3)),Long.parseLong(marker.group(4))};
            note=note.trim().substring(0,marker.start()).trim();
            if (note.isEmpty()) throw exception(PERF_INPUT_INVALID,"请在凭据码前填写本次办理说明");
        }
        long id;
        try { id=Long.parseLong(reference); }
        catch(NumberFormatException error) { throw exception(PERF_INPUT_INVALID,"请上传有效的提成凭据"); }
        if (id <= 0 || note == null || note.isBlank()) throw exception(PERF_INPUT_INVALID,"请上传有效的提成凭据并填写说明");
        return new Voucher(Long.toString(id), note.trim(), installments);
    }

    private Voucher resolveVoucher(PostSnapshot post, String reference, String note) {
        var voucher = parseVoucher(reference, note);
        var actor=new cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor(post.orgId(),
                serviceAccounts.requireServiceAccount(post.orgId()),post.userId(),post.postId());
        if(!assets.validateReference(actor,Long.parseLong(voucher.id()),java.util.Set.of("FIN_VOUCHER")))
            throw exception(PERF_INPUT_INVALID,"请上传当前组织可用的财务凭据");
        return voucher;
    }

    record StageFacts(String stage, long required, long received, boolean eligible,
                      String signature, List<Long> receiptIds) {
    }

    /** F14：required=约定；received=fr_eng_collection 该期合计−关联已核实退款 */
    /**
     * M10-T07/R1 P1-4：提成资格走统一实收账读侧——有统一合同时期累计经 UnifiedStageAccountPort
     * （销售端统一收款计入，净口径）；无合同回退工程留痕行（存量兼容）。
     * 「销售工程共享收款只算一次」的结构保证=统一账单源（工程留痕行不参与资格累计）。
     */
    StageFacts stageFacts(PostSnapshot post, long projectId, String stage) {
        String engStage = switch (stage) {
            case FrPerfCommissionReleaseDO.STAGE_BASE_DONE -> "BASE_DONE";
            case FrPerfCommissionReleaseDO.STAGE_CAP_DONE -> "CAP_DONE";
            default -> "SIGN_AFTER";
        };
        List<Long> termRows = jdbc.queryForList(
                "SELECT amount_cents FROM fr_eng_collection_term WHERE company_id = ? AND project_id = ? AND stage = ?",
                Long.class, post.orgId(), projectId, engStage);
        long required = termRows.isEmpty() ? 0 : termRows.get(0);
        Long contractId = jdbc.queryForObject("SELECT " + UnifiedStageAccountPort.PROJECT_CONTRACT
                + " FROM fr_eng_project p WHERE p.company_id=? AND p.id=?", Long.class, post.orgId(), projectId);
        long received;
        List<Long> receiptIds = new ArrayList<>();
        List<String> signatureParts = new ArrayList<>();
        if (contractId != null) {
            var balance = unifiedStages.stageBalances(post, contractId).stream()
                    .filter(row -> engStage.equals(row.stage())).findFirst();
            required = balance.map(row -> row.expectedCents()).orElse(0L);
            received = balance.map(row -> row.collectedCents()).orElse(0L);
            signatureParts.add("required:" + required);
            signatureParts.add("unified:" + contractId + ":" + engStage + ":" + received);
            // 补收会恢复原净额，仍须以累计退款区分两次足额到账。无退款沿用历史签名。
            long refunded = balance.map(row -> row.refundedCents()).orElse(0L);
            if (refunded > 0) {
                signatureParts.add("refunded:" + refunded);
            }
        } else {
            signatureParts.add("required:" + required);
            List<Map<String, Object>> collectionRows = jdbc.queryForList(
                    "SELECT id, amount_cents, receipt_id FROM fr_eng_collection "
                            + "WHERE company_id = ? AND project_id = ? AND stage = ? ORDER BY id",
                    post.orgId(), projectId, engStage);
            received = 0;
            for (Map<String, Object> row : collectionRows) {
                long amount = ((Number) row.get("amount_cents")).longValue();
                long receiptId = row.get("receipt_id") == null ? 0 : ((Number) row.get("receipt_id")).longValue();
                long refunded = 0;
                if (receiptId > 0) {
                    refunded = jdbc.queryForObject(
                            "SELECT COALESCE(SUM(amount_cents), 0) FROM fr_fin_refund "
                                    + "WHERE receipt_id = ? AND status = '已核实' AND replaced_by_id IS NULL",
                            Long.class, receiptId);
                }
                received += Math.max(0, amount - refunded);
                if (receiptId > 0) {
                    receiptIds.add(receiptId);
                }
                signatureParts.add("c:" + row.get("id") + ":" + amount + ":" + refunded);
            }
        }
        boolean eligible = required > 0 && received >= required;
        return new StageFacts(stage, required, received, eligible,
                String.join("|", signatureParts), receiptIds);
    }

    /**
     * 兼容旧版按数据库物理返回顺序保存的工程收款签名。
     *
     * <p>仅对 {@code required:<n>|c:<id>:<amount>:<refunded>} 已知格式做集合等价；
     * 统一合同及未知格式保守按原文比较，避免放宽历史对账语义。
     */
    static boolean sameStageSignature(String current, String released) {
        if (Objects.equals(current, released)) {
            return true;
        }
        EngineeringSignature currentEngineering = parseEngineeringSignature(current);
        EngineeringSignature releasedEngineering = parseEngineeringSignature(released);
        return currentEngineering != null && currentEngineering.equals(releasedEngineering);
    }

    private static EngineeringSignature parseEngineeringSignature(String signature) {
        if (signature == null) {
            return null;
        }
        String[] parts = signature.split("\\|", -1);
        if (parts.length == 0 || !parts[0].startsWith("required:")) {
            return null;
        }
        try {
            Long required = parseCanonicalDecimal(parts[0].substring("required:".length()), false);
            if (required == null) {
                return null;
            }
            List<CollectionSignature> collections = new ArrayList<>(Math.max(0, parts.length - 1));
            for (int i = 1; i < parts.length; i++) {
                String[] collection = parts[i].split(":", -1);
                if (collection.length != 4 || !"c".equals(collection[0])) {
                    return null;
                }
                Long id = parseCanonicalDecimal(collection[1], true);
                Long amount = parseCanonicalDecimal(collection[2], true);
                Long refunded = parseCanonicalDecimal(collection[3], false);
                if (id == null || amount == null || refunded == null) {
                    return null;
                }
                collections.add(new CollectionSignature(id, amount, refunded));
            }
            collections.sort(Comparator.comparingLong(CollectionSignature::id)
                    .thenComparingLong(CollectionSignature::amount)
                    .thenComparingLong(CollectionSignature::refunded));
            return new EngineeringSignature(required, List.copyOf(collections));
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    private static Long parseCanonicalDecimal(String value, boolean positive) {
        long parsed = Long.parseLong(value);
        if (!Long.toString(parsed).equals(value) || (positive ? parsed <= 0 : parsed < 0)) {
            return null;
        }
        return parsed;
    }

    private record EngineeringSignature(long required, List<CollectionSignature> collections) {
    }

    private record CollectionSignature(long id, long amount, long refunded) {
    }

    /** 对账行（F15 五态状态机+paid/outstanding；paid 读 finance 已核实付款） */
    public List<Map<String, Object>> rows(PostSnapshot post) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (FrPerfCommissionPolicyDO policy : policies.selectAll(post.orgId())) {
            out.add(row(post, policy.getProjectId()));
        }
        return out;
    }

    /** 仅投影当前老板可以办理的阶段。项目和期次构成一个稳定的待办编号。 */
    public List<TodoItem> reviewTodos(PostSnapshot post) {
        if (!"boss".equals(post.roleCode())) return List.of();
        List<TodoItem> items = new ArrayList<>();
        String query = CommissionReleaseFacts.selectSql()
                + "WHERE r.company_id = ? AND p.id IS NOT NULL AND project.id IS NOT NULL "
                + "ORDER BY r.project_id, r.stage";
        jdbc.query(query, (java.sql.ResultSet row) -> {
            long required = row.getLong("fact_required");
            boolean eligible = required > 0 && row.getLong("fact_received") >= required;
            long paid = row.getLong("paid_cents");
            if (!eligible && row.getLong("gross_paid_cents") == 0) return;
            String stage = requireStage(row.getString("stage"));
            long agreed = stageAmountOf(row.getLong("start_cents"), row.getLong("base_done_cents"),
                    row.getLong("topping_cents"), stage);
            String current = row.getString("fact_signature");
            String saved = row.getString("receipt_signature");
            boolean versionChanged = !Objects.equals(row.getObject("policy_version"), row.getObject("current_version"));
            boolean receiptChanged = needsReceiptReview(eligible, current, saved, agreed, paid, row.getString("reviewed_paid"))
                    && !(eligible && LegacyCommissionReview.covers(current, saved, row.getString("legacy_review")));
            long appliedReturn = row.getLong("applied_return_cents");
            String reviewedReturn = row.getString("reviewed_return");
            String reviewedPaid = row.getString("reviewed_paid");
            boolean paymentChanged = needsPaymentReview(agreed, paid, appliedReturn, reviewedPaid, reviewedReturn);
            boolean exactReturnReview = reviewedPaymentReturn(paid, appliedReturn, reviewedPaid, reviewedReturn)
                    && sameStageSignature(current, saved);
            if (!versionChanged && !paymentChanged && (!receiptChanged || exactReturnReview)) return;
            long projectId = row.getLong("project_id");
            String title = "核对" + stageLabel(stage) + " · " + Objects.requireNonNullElse(row.getString("project_name"), "项目 " + projectId);
            items.add(new TodoItem("fr-perf", "commission-review:" + projectId + ":" + stage, title,
                    "待核对", null, true, null, "/pages/admin/commission/index?id=" + projectId + "&reviewStage=" + stage, null));
        }, post.orgId());
        return items;
    }

    private record PaymentBalance(long gross, long net, long appliedReturn) {}

    private PaymentBalance paymentBalance(FrPerfCommissionReleaseDO release) {
        if (release == null || release.getPayableId() == null) return new PaymentBalance(0, 0, 0);
        return jdbc.queryForObject(CommissionReleaseFacts.paymentTotals("pm.company_id=? AND pm.payable_id=?"),
                (rs, n) -> new PaymentBalance(rs.getLong("gross_paid_cents"), rs.getLong("paid_cents"),
                        rs.getLong("applied_return_cents")), release.getCompanyId(), release.getPayableId());
    }

    static boolean needsPaymentReview(long agreed, long paid, long appliedReturn, String reviewedPaid, String reviewedReturn) {
        return agreed > 0 && paid < agreed && appliedReturn > 0
                && !reviewedPaymentReturn(paid, appliedReturn, reviewedPaid, reviewedReturn);
    }

    static boolean reviewedPaymentReturn(long paid, long appliedReturn, String reviewedPaid, String reviewedReturn) {
        return appliedReturn > 0 && Long.toString(paid).equals(reviewedPaid)
                && Long.toString(appliedReturn).equals(reviewedReturn);
    }

    private static String lastReviewedPaid(FrPerfCommissionReleaseDO release) {
        if (release == null) return null;
        var history = JsonUtil.parseList(release.getReconciliations());
        return history.isEmpty() ? null : Objects.toString(history.get(history.size() - 1).get("paidCents"), null);
    }

    private boolean reviewDue(FrPerfCommissionPolicyDO policy, FrPerfCommissionReleaseDO release,
                                     StageFacts facts, long agreed, PaymentBalance balance, String reviewedPaid) {
        if (release == null) return false;
        if (!Objects.equals(release.getPolicyVersion(), policy.getVersion())) return true;
        var history = JsonUtil.parseList(release.getReconciliations());
        String reviewedReturn = history.isEmpty() ? null
                : Objects.toString(history.get(history.size() - 1).get("appliedPaymentReturnCents"), null);
        if (needsPaymentReview(agreed, balance.net(), balance.appliedReturn(), reviewedPaid, reviewedReturn)) return true;
        if (reviewedPaymentReturn(balance.net(), balance.appliedReturn(), reviewedPaid, reviewedReturn)
                && sameStageSignature(facts.signature, release.getReceiptSignature())) return false;
        return needsReceiptReview(facts.eligible, facts.signature, release.getReceiptSignature(), agreed, balance.net(), reviewedPaid)
                && !legacyReviewCovers(facts, release);
    }

    Map<String, Object> row(PostSnapshot post, long projectId) {
        FrPerfCommissionPolicyDO policy = policies.selectByProject(post.orgId(), projectId);
        if (policy == null) {
            return Map.of("projectId", String.valueOf(projectId), "exists", false);
        }
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("projectId", String.valueOf(projectId));
        view.put("exists", true);
        view.put("policyId", String.valueOf(policy.getId()));
        view.put("totalCents", policy.getTotalCents());
        view.put("assigneeUserId", policy.getAssigneeUserId());
        view.put("assigneeName", policy.getAssigneeName());
        view.put("evidenceRef", policy.getEvidenceRef());
        view.put("version", policy.getVersion());
        List<Map<String, Object>> stages = new ArrayList<>();
        for (String stage : List.of(FrPerfCommissionReleaseDO.STAGE_SIGN_AFTER, FrPerfCommissionReleaseDO.STAGE_BASE_DONE,
                FrPerfCommissionReleaseDO.STAGE_CAP_DONE)) {
            StageFacts facts = stageFacts(post, projectId, stage);
            FrPerfCommissionReleaseDO rel = releases.selectByProjectAndStage(post.orgId(), projectId, stage);
            long amount = FrPerfCommissionReleaseDO.STAGE_BASE_DONE.equals(stage)
                    ? policy.getBaseDoneCents()
                    : (FrPerfCommissionReleaseDO.STAGE_SIGN_AFTER.equals(stage)
                            ? policy.getStartCents() : policy.getToppingCents());
            PaymentBalance balance = paymentBalance(rel);
            long paid = balance.net();
            String reviewedPaid = lastReviewedPaid(rel);
            boolean reviewDue = reviewDue(policy, rel, facts, amount, balance, reviewedPaid);
            String status;
            if (amount <= 0) {
                status = "未约定"; // R2 P2-9：0=未约定期优先显示（无 release、金额及已付均为零时不显示已付清）
            } else if (reviewDue) {
                status = "待人工核对";
            } else if (paid >= amount) {
                status = "已付清";
            } else if (rel != null) {
                status = "待付款";
            } else if (facts.eligible) {
                status = "可生成应付";
            } else {
                status = "待足额到账";
            }
            // M10-T05：退款后提成分状态三桶派生（权威 16：无自动扣薪/追回——三分状态仅展示与核对入口）
            // ①未释放：rel==null，签名变化即重算 eligible（stageFacts 实时计算已承载）
            // ②已释放未付：rel!=null && paid<amount && reviewDue → 待人工核对（含差额）
            // ③已付：paid>0 → 已付留付款并核差额（差额=amount-paid，负值=超付，独立异常留痕走 reconcile）
            String refundImpact;
            if (rel == null) {
                refundImpact = "NOT_RELEASED_RECALC"; // 未释放重算：eligible 由 stageFacts 实时净口径派生
            } else if (balance.gross() > 0) {
                long paidDiff = amount - paid; // 正=少付差额，负=超付差额
                refundImpact = paidDiff == 0 ? "PAID_MATCHED" : "PAID_DIFF_PENDING"; // 已付留痕+核差额
            } else {
                refundImpact = "RELEASED_UNPAID_REVIEW"; // 已释放未付待核对
            }
            long paidDiffCents = paid - amount; // 负=少付、正=超付（M10-T05 差额核对立账展示）
            Map<String, Object> stageView = new LinkedHashMap<>();
            stageView.put("refundImpact", refundImpact); // M10-T05：退款后分状态（NOT_RELEASED_RECALC/RELEASED_UNPAID_REVIEW/PAID_MATCHED/PAID_DIFF_PENDING）
            stageView.put("paidDiffCents", paidDiffCents); // 已付-应收差额（正=超付，负=少付）
            stageView.put("stage", stage);
            stageView.put("label", stageLabel(stage));
            stageView.put("amountCents", amount);
            stageView.put("requiredCents", facts.required);
            stageView.put("receivedCents", facts.received);
            stageView.put("eligible", facts.eligible);
            stageView.put("payableId", rel == null || rel.getPayableId() == null ? null : String.valueOf(rel.getPayableId()));
            stageView.put("paidCents", paid);
            stageView.put("grossPaidCents", balance.gross());
            stageView.put("appliedPaymentReturnCents", balance.appliedReturn());
            stageView.put("outstandingCents", Math.max(0, amount - paid));
            stageView.put("reviewDue", reviewDue);
            stageView.put("settledReviewCurrent", amount > 0 && paid == amount && !reviewDue
                    && Long.toString(paid).equals(reviewedPaid));
            stageView.put("reconciliations", rel == null ? null : rel.getReconciliations());
            stageView.put("status", status);
            stages.add(stageView);
        }
        view.put("stages", stages);
        return view;
    }

    private boolean needsReview(StageFacts facts, FrPerfCommissionReleaseDO release, Integer policyVersion) {
        if (!facts.eligible || !Objects.equals(release.getPolicyVersion(), policyVersion)) return true;
        String saved = release.getReceiptSignature();
        if (sameStageSignature(facts.signature, saved)) return false;
        return !legacyReviewCovers(facts, release);
    }

    private boolean legacyReviewCovers(StageFacts facts, FrPerfCommissionReleaseDO release) {
        String saved = release.getReceiptSignature();
        if (!facts.eligible || !LegacyCommissionReview.possible(facts.signature, saved)) return false;
        String proof = jdbc.queryForObject("SELECT (" + LegacyCommissionReview.EVIDENCE
                        + ") FROM fr_perf_commission_release r WHERE r.company_id=? AND r.id=?",
                String.class, release.getCompanyId(), release.getId());
        return LegacyCommissionReview.covers(facts.signature, saved, proof);
    }

    @Override
    public boolean reservesStoreRate(PostSnapshot post,long projectId) {
        return StoreCommissionFacts.reservesProject(jdbc,post.orgId(),projectId);
    }

    @Override
    @Transactional
    public void requirePayable(PostSnapshot post, long payableId) {
        var release = releases.lockByPayable(post.orgId(), payableId);
        if (release == null) {
            var contracts=contractCommissions==null?null:contractCommissions.getIfAvailable();
            if (contracts==null) throw exception(COMMISSION_RELEASE_INVALID);
            contracts.requirePayable(post,payableId);
            return;
        }
        var policy = requirePolicy(post, release.getProjectId());
        String stage = requireStage(release.getStage());
        // Serialise with finance refund registration, including refunds on engineering-only receipts.
        jdbc.queryForList("""
            SELECT f.id FROM fr_fin_receipt f WHERE f.company_id=? AND f.id IN (
                SELECT c.receipt_id FROM fr_eng_collection c WHERE c.company_id=? AND c.project_id=? AND c.stage=?
                UNION ALL SELECT sr.receipt_id FROM fr_eng_project p JOIN fr_sale_payment_stage s
                ON s.company_id=p.company_id AND s.contract_id=
            """ + UnifiedStageAccountPort.PROJECT_CONTRACT + """
                JOIN fr_sale_stage_receipt sr ON sr.stage_id=s.id AND sr.company_id=s.company_id
                WHERE p.company_id=? AND p.id=? AND s.stage=?
            ) ORDER BY f.id FOR UPDATE
            """, Long.class, post.orgId(), post.orgId(), release.getProjectId(), stage,
                post.orgId(), release.getProjectId(), stage);
        if (needsReview(stageFacts(post, release.getProjectId(), stage), release, policy.getVersion())) {
            throw exception(COMMISSION_NOT_ELIGIBLE, "回款或提成规则已变化，请先由老板核对原应付");
        }
    }

    static boolean needsReceiptReview(boolean eligible, String current, String recorded,
                                      long agreed, long paid, String lastReviewedPaid) {
        boolean reviewedInFull = agreed > 0 && paid == agreed && Long.toString(paid).equals(lastReviewedPaid);
        if (sameStageSignature(current, recorded)) {
            return !eligible && !reviewedInFull;
        }
        return !reviewedInFull || !onlyRepaidShortfall(current, recorded);
    }

    // 以老板核对时的事实为基准。补收不覆盖它，后续退款仍能与原记录比较。
    private static boolean onlyRepaidShortfall(String current, String recorded) {
        if (current == null || recorded == null) return false;
        var before = REFUNDED_CONTRACT_STAGE.matcher(recorded);
        var after = REFUNDED_CONTRACT_STAGE.matcher(current);
        try {
            if (before.matches()) {
                if (!after.matches() || !before.group("stageKey").equals(after.group("stageKey"))
                        || !before.group("refund").equals(after.group("refund"))) return false;
                long previousNet = Long.parseLong(before.group("net"));
                long currentNet = Long.parseLong(after.group("net"));
                return previousNet < currentNet && currentNet <= Long.parseLong(before.group("required"));
            }
            // 无统一合同的工程期次：原分笔（含退款）须完整保留，新增分笔只能是正向收款。
            var previous = parseEngineeringSignature(recorded);
            var latest = parseEngineeringSignature(current);
            if (previous == null || latest == null || previous.required() != latest.required()) return false;
            var retained = Set.copyOf(latest.collections());
            var original = Set.copyOf(previous.collections());
            if (retained.size() <= original.size() || !retained.containsAll(original)
                    || original.stream().noneMatch(c -> c.refunded() > 0)) return false;
            long net = 0;
            for (var receipt : retained) {
                if (!original.contains(receipt) && receipt.refunded() > 0) return false;
                net = Math.addExact(net, Math.max(0, receipt.amount() - receipt.refunded()));
            }
            return net <= latest.required();
        } catch (ArithmeticException | NumberFormatException invalidAmount) {
            return false;
        }
    }

    /** P1-5：归属人本组织在岗校验（SystemDirectory 真源） */
    private cn.iocoder.yudao.module.platform.org.SystemDirectory.UserBrief requireActiveMember(
            PostSnapshot post, long userId) {
        var briefs = systemDirectory.usersByIds(java.util.List.of(userId));
        var brief = briefs == null || briefs.isEmpty() ? null : briefs.get(0);
        if (brief == null || !brief.active()) {
            throw exception(PERF_INPUT_INVALID, "提成归属人不存在或已停用，请重新选择");
        }
        return brief;
    }

    private FrPerfCommissionPolicyDO requirePolicy(PostSnapshot post, long projectId) {
        FrPerfCommissionPolicyDO policy = policies.selectByProject(post.orgId(), projectId);
        if (policy == null) {
            throw exception(PERF_INPUT_INVALID, "请先由老板确认本项目提成总额及归属人");
        }
        return policy;
    }
    /** R3 P1-11：存量重放探测键（与 FranchiseCommands.scopedKey 同款格式：domain:{userId}:{maxLength(80)}） */
    private static String scopedProbeKey(PostSnapshot post, String idempotencyKey) {
        String key = idempotencyKey == null ? "" : idempotencyKey.trim();
        return "franchise:" + post.userId() + ":" + cn.hutool.core.util.StrUtil.maxLength(key, 80);
    }

    /** R2 P1-1：按 release 行取提成应付约定额（同义务差额比较用） */
    private long policyAmountOf(FrPerfCommissionReleaseDO rel) {
        return stageAmountOf(policies.selectById(rel.getPolicyId()), rel.getStage());
    }

    /**
     * 三期阶段约定额（P1 尾批③：对账视图与绩效导出共用同一映射，避免两处 switch 漂移）。
     * 存量 START/TOPPING 显式映射到签约后/封顶后；{@code null} 或 0 = 未约定。
     */
    static long stageAmountOf(FrPerfCommissionPolicyDO policy, String stage) {
        return policy == null ? 0
                : stageAmountOf(policy.getStartCents(), policy.getBaseDoneCents(),
                        policy.getToppingCents(), stage);
    }

    /** 同上，直接传三期金额（导出流式查询免构造 DO；与 DO 重载共享同一 switch）。 */
    static long stageAmountOf(Long startCents, Long baseDoneCents, Long toppingCents, String stage) {
        long start = startCents == null ? 0 : startCents;
        long baseDone = baseDoneCents == null ? 0 : baseDoneCents;
        long topping = toppingCents == null ? 0 : toppingCents;
        return switch (stage) {
            case FrPerfCommissionReleaseDO.STAGE_BASE_DONE -> baseDone;
            case FrPerfCommissionReleaseDO.STAGE_SIGN_AFTER, FrPerfCommissionReleaseDO.STAGE_START -> start;
            default -> topping;
        };
    }

    /** M10-T07 三期显示文案 */
    static String stageLabel(String stage) {
        return switch (stage) {
            case FrPerfCommissionReleaseDO.STAGE_SIGN_AFTER -> "签约后期提成";
            case FrPerfCommissionReleaseDO.STAGE_BASE_DONE -> "基础完成后期提成";
            case FrPerfCommissionReleaseDO.STAGE_CAP_DONE -> "封顶后期提成";
            case FrPerfCommissionReleaseDO.STAGE_START -> "开工款";
            case FrPerfCommissionReleaseDO.STAGE_TOPPING -> "封顶款";
            default -> stage;
        };
    }

}
