package cn.iocoder.yudao.module.franchise.sales;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.sales.dal.*;
import cn.iocoder.yudao.module.franchise.api.BusinessReceiptPort;
import cn.iocoder.yudao.module.franchise.api.EngineeringDeclarationSource;
import cn.iocoder.yudao.module.franchise.api.ContractCashSql;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort;
import cn.iocoder.yudao.module.franchise.api.AssetAccessPort;
import cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort;
import cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort.ServiceAccountInactiveException;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommandKeys;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.command.dal.CommandEventDO;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.Map;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.IDEMPOTENCY_KEY_REUSED;
import static cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO.STATUS_SIGNED;
import static cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO.STATUS_VOIDED;
import static cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO.STATUS_WAIT_SIGN;
import static cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageDO.STATUS_PAID;
import static cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageDO.STATUS_PENDING;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.CONTRACT_DUPLICATE;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.REFERENCE_INVALID;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.CONTRACT_NOT_SIGNED;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.CONTRACT_PENDING_DECLARATION;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.CONTRACT_LINKED_PROJECT;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.DECLARATION_VOIDED_CONTRACT;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.STAGE_ALREADY_PAID;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.STAGE_AMOUNT_EXCEED;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.STAGE_AMOUNT_INVALID;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.STAGE_BUSINESS_DATE_FUTURE;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.STAGE_BUSINESS_DATE_REQUIRED;

/**
 * 合同签约/回款（B5/B6/B7 任务，Codex 八轮评审定稿）：
 * 创建即生成两期计划（零尾款不生成 tail）；collect 统一锁序（客户端键 advisory lock → 合同锁 → stage 锁）
 * + 幂等三层（客户端键 token=完整摘要 / 阶段 pay_fingerprint 持久化指纹 / finance source_ref 唯一索引+完整内容比对）；
 * business 收款经 BusinessReceiptPort 内部专用入口（手工 REST 不放宽）；PAID 重放优先（VOIDED 后同内容重放成功）。
 */
@Slf4j
@Service
public class SaleContractService {

    /**
     * M06-T04 三期合同命令：三期金额由合同约定（不设固定比例），Σ三期=totalCents；
     * baseDoneCents/capDoneCents 允许 0=未约定（期行照建，余额自然为 0）。
     */
    public static final long INITIAL_CONTRACT_REVISION = 1L;

    public record ContractCommand(long customerId, long totalCents, long signAfterCents,
                                  long baseDoneCents, long capDoneCents,
                                  LocalDate signedDate, Long assetId, Long requirementId,
                                  java.util.List<PaymentPlanRules.Input> paymentStages) {
        public ContractCommand(long customerId, long totalCents, long signAfterCents, long baseDoneCents,
                               long capDoneCents, LocalDate signedDate, Long assetId, Long requirementId) {
            this(customerId, totalCents, signAfterCents, baseDoneCents, capDoneCents,
                    signedDate, assetId, requirementId, null);
        }
    }

    public record PaymentPlanCommand(long totalCents, java.util.List<PaymentPlanRules.Input> stages,
                                     Long revision, String reason) {}
    private record LegacyContractCommand(long customerId,long totalCents,long signAfterCents,long baseDoneCents,
                                         long capDoneCents,LocalDate signedDate,Long assetId,Long requirementId) {}

    public record SignCommand(LocalDate signedDate, Long assetId) {
    }

    public record EvidenceCommand(LocalDate signedDate, Long assetId, String reason, Long revision) { }

    /**
     * M06-T04 分笔核销命令：amountCents 为本笔金额（可小于期约定额；Σ分笔 ≤ 期额）。
     */
    public record CollectCommand(long amountCents, String method, String transactionNo, LocalDate receivedDate,Long voucherFileId,String accountName) {
        public CollectCommand(long amountCents,String method,String transactionNo,LocalDate receivedDate){this(amountCents,method,transactionNo,receivedDate,null,null);}
    }
    public record DeclarationConfirmation(String accountName, String method) { }

    private final SaleContractMapper contracts;
    private final SalePaymentStageMapper stages;
    private final SaleStageReceiptMapper stageReceipts;
    private final SaleRequirementService requirements;
    private final BusinessReceiptPort businessReceipts;
    private final AssetAccessPort assets;
    private final StoreServiceAccountPort serviceAccounts;
    private final FranchiseCommands commands;
    private final SalesAccess access;
    private final TransactionTemplate txTemplate;
    private final JdbcTemplate jdbcTemplate;
    @jakarta.annotation.Resource
    private SystemDirectory systemDirectory;
    @org.springframework.beans.factory.annotation.Autowired
    private org.springframework.beans.factory.ObjectProvider<cn.iocoder.yudao.module.franchise.api.AssetEvidenceQueryPort> evidence;

    public SaleContractService(SaleContractMapper contracts, SalePaymentStageMapper stages,
                               SaleStageReceiptMapper stageReceipts,
                               SaleRequirementService requirements, BusinessReceiptPort businessReceipts,
                               AssetAccessPort assets, StoreServiceAccountPort serviceAccounts,
                               FranchiseCommands commands, SalesAccess access,
                               PlatformTransactionManager transactionManager, DataSource dataSource) {
        this.contracts = contracts;
        this.stages = stages;
        this.stageReceipts = stageReceipts;
        this.requirements = requirements;
        this.businessReceipts = businessReceipts;
        this.assets = assets;
        this.serviceAccounts = serviceAccounts;
        this.commands = commands;
        this.access = access;
        this.txTemplate = new TransactionTemplate(transactionManager);
        this.jdbcTemplate = new JdbcTemplate(dataSource);
    }

    /** 合同已签且未作废；作废后 PAID 重放优先（不要求 SIGNED） */
    private SaleContractDO requireSIGNED(SaleContractDO contract) {
        if (contract == null) {
            throw exception(CONTRACT_NOT_SIGNED);
        }
        if (!STATUS_SIGNED.equals(contract.getStatus())) {
            throw exception(CONTRACT_NOT_SIGNED);
        }
        return contract;
    }

    // ========== 创建（WAIT_SIGN + 两期计划） ==========

    @Transactional(rollbackFor = Exception.class)
    public SaleContractDO create(PostSnapshot post, ContractCommand cmd, String idempotencyKey) {
        access.requireOrgCustomer(post, cmd.customerId());
        keyGuard(post, idempotencyKey);
        var customPlan = cmd.paymentStages() == null ? null : PaymentPlanRules.normalize(cmd.totalCents(), cmd.paymentStages());
        if (customPlan != null && customPlan.stream().anyMatch(s -> s.stageId() != null)) {
            throw PaymentPlanRules.invalid("新合同付款节点不应指定已有编号");
        }
        // M06-T04：三期金额校验——Σ三期=合同总额；签订后必须>0，其余期≥0（0=未约定，不发明固定比例）
        if (customPlan == null && (cmd.totalCents() <= 0 || cmd.signAfterCents() <= 0
                || cmd.baseDoneCents() < 0 || cmd.capDoneCents() < 0
                || cmd.signAfterCents() + cmd.baseDoneCents() + cmd.capDoneCents() != cmd.totalCents()
                || cmd.totalCents() > SaleQuoteMath.MAX_AMOUNT)) {
            throw exception(CONTRACT_DUPLICATE); // 金额非法复用合同码段——由 AC 断言区分（金额校验独立见下）
        }
        requirements.requireOfCustomer(cmd.customerId(), cmd.requirementId());
        validateAsset(post, cmd.assetId());
        var input = baseInput("contract-create", cmd.customerId(), cmd);
        // 幂等重放先于有效合同检查（S1-21：原顺序「先查 006 再查重放」使响应丢失后的原键重试
        // 恒撞 CONTRACT_DUPLICATE，永远到不了重放分支）
        Object legacyInput = cmd.paymentStages()==null ? baseInput("contract-create",cmd.customerId(),
                new LegacyContractCommand(cmd.customerId(),cmd.totalCents(),cmd.signAfterCents(),cmd.baseDoneCents(),
                        cmd.capDoneCents(),cmd.signedDate(),cmd.assetId(),cmd.requirementId())) : null;
        var replayed = commands.replayed(post, idempotencyKey, input, legacyInput);
        if (replayed.isPresent()) {
            return contracts.selectById(replayed.get().getAggregateId());
        }
        var existing = contracts.selectActiveByCustomer(cmd.customerId());
        if (existing != null) {
            throw exception(CONTRACT_DUPLICATE);
        }
        SaleContractDO contract = new SaleContractDO()
                .setCompanyId(post.orgId()).setCustomerId(cmd.customerId())
                .setTotalCents(cmd.totalCents()).setFirstCents(customPlan == null ? cmd.signAfterCents() : beforeStart(customPlan))
                .setPaymentPlanVersion(1)
                .setPaymentPlanMode(customPlan == null ? "LEGACY" : "CUSTOM")
                .setSignedDate(cmd.signedDate()).setAssetId(cmd.assetId())
                .setStatus(STATUS_WAIT_SIGN).setRevision(INITIAL_CONTRACT_REVISION).setRequirementId(cmd.requirementId())
                .setAuthorUserId(post.userId());
        contracts.insert(contract);
        if (customPlan == null) createStages(post, contract, cmd);
        else for (var stage : customPlan) insertPlanStage(contract, stage, 1);
        snapshotPlan(post, contract.getId(), 1, 1, "合同付款计划登记");
        commands.record(post, "fr-sale-contract", contract.getId(), 1, "sale-contract-create", input, idempotencyKey);
        return contract;
    }

    /** M06-T04：三期期行全建（0=未约定），期额唯一事实；Σ期=合同总额由 create 校验保证 */
    private void createStages(PostSnapshot post, SaleContractDO contract, ContractCommand cmd) {
        insertStage(contract, SalePaymentStageDO.STAGE_SIGN_AFTER, cmd.signAfterCents());
        insertStage(contract, SalePaymentStageDO.STAGE_BASE_DONE, cmd.baseDoneCents());
        insertStage(contract, SalePaymentStageDO.STAGE_CAP_DONE, cmd.capDoneCents());
    }

    private void insertStage(SaleContractDO contract, String stage, long amountCents) {
        int sequence = "SIGN_AFTER".equals(stage) ? 1 : "BASE_DONE".equals(stage) ? 2 : 3;
        stages.insert(new SalePaymentStageDO()
                .setCompanyId(contract.getCompanyId()).setCustomerId(contract.getCustomerId())
                .setContractId(contract.getId()).setStage(stage).setAmountCents(amountCents)
                .setLabel(stageLabel(stage)).setSequence(sequence).setPlanVersion(1)
                .setTriggerType("SIGN_AFTER".equals(stage) ? "BEFORE_START"
                        : "BASE_DONE".equals(stage) ? "LEGACY_BASE_DONE" : "LEGACY_TOPPING")
                .setStatus(STATUS_PENDING).setDeleted(false));
    }

    private static long beforeStart(java.util.List<PaymentPlanRules.Stage> plan) {
        return plan.stream().filter(s -> "BEFORE_START".equals(s.trigger()) || "ON_SIGN".equals(s.trigger()))
                .mapToLong(PaymentPlanRules.Stage::amountCents).sum();
    }

    private void insertPlanStage(SaleContractDO contract, PaymentPlanRules.Stage stage, int version) {
        long id = IdWorker.getId();
        stages.insert(new SalePaymentStageDO().setId(id).setCompanyId(contract.getCompanyId())
                .setCustomerId(contract.getCustomerId()).setContractId(contract.getId()).setStage("STAGE_" + id)
                .setLabel(stage.label()).setSequence(stage.sequence()).setAmountCents(stage.amountCents())
                .setRatioBps(stage.ratioBps()).setDueDate(stage.dueDate()).setTriggerType(stage.trigger())
                .setTriggerNodeIndex(stage.nodeIndex()).setAfterDelivery(stage.afterDelivery())
                .setPlanVersion(version).setStatus(STATUS_PENDING).setDeleted(false));
    }

    /** Keeps the stable stage ID/key. Receipts, declarations and refunds never move to a new node. */
    @Transactional(rollbackFor = Exception.class)
    public SaleContractDO replacePaymentPlan(PostSnapshot post, long contractId, PaymentPlanCommand cmd, String key) {
        keyGuard(post, key);
        requirePlanContract(post,contractId,false);
        SaleContractDO contract = lockContract(post, contractId);
        var input = baseInput("contract-payment-plan", contract.getCustomerId(), cmd, contractId, cmd.revision());
        if (commands.replayed(post, key, input).isPresent()) return contracts.selectById(contractId);
        if (!STATUS_WAIT_SIGN.equals(contract.getStatus())) {
            if (STATUS_VOIDED.equals(contract.getStatus())) throw PaymentPlanRules.invalid("已作废合同不能变更付款计划");
            throw signedPlanLocked();
        }
        if (cmd.revision() == null || !cmd.revision().equals(contract.getRevision())) {
            throw exception(cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT);
        }
        if (cmd.reason() == null || cmd.reason().isBlank() || cmd.reason().length() > 500) {
            throw PaymentPlanRules.invalid("请填写付款计划调整原因（不超过 500 字）");
        }
        var plan = PaymentPlanRules.normalize(cmd.totalCents(), cmd.stages());
        var old = stages.selectByContract(contractId).stream().filter(s -> !Boolean.TRUE.equals(s.getDeleted()))
                .collect(java.util.stream.Collectors.toMap(SalePaymentStageDO::getId, java.util.function.Function.identity()));
        var retained = new java.util.HashSet<Long>();
        for (var row : plan) {
            if (row.stageId() != null) {
                var previous = old.get(row.stageId());
                if (previous == null || previous.getCompanyId() != post.orgId()) throw exception(REFERENCE_INVALID);
                if ("ON_FINISH".equals(row.trigger()) && !row.afterDelivery()
                        && !("ON_FINISH".equals(previous.getTriggerType()) && Boolean.FALSE.equals(previous.getAfterDelivery()))) {
                    throw PaymentPlanRules.invalid("工程完工约定只能保留在原合同节点");
                }
                if (row.trigger().startsWith("LEGACY_") && !("BASE_DONE".equals(previous.getStage()) && "LEGACY_BASE_DONE".equals(row.trigger()))
                        && !("CAP_DONE".equals(previous.getStage()) && "LEGACY_TOPPING".equals(row.trigger()))) {
                    throw PaymentPlanRules.invalid("历史到期条件只能保留在原合同节点");
                }
                if (row.amountCents() < stageCollectedInTx(row.stageId(),post.orgId())) throw PaymentPlanRules.invalid("节点金额不能小于已确认净收款，请先处理退款");
                retained.add(row.stageId());
            }
        }
        for (var removed : old.values()) if (!retained.contains(removed.getId())) {
            long references = jdbcTemplate.queryForObject("""
                SELECT (SELECT count(*) FROM fr_sale_stage_receipt WHERE stage_id=?)
                     + (SELECT count(*) FROM fr_sale_collection_declaration WHERE stage_id=?)
                """, Long.class, removed.getId(), removed.getId());
            if (references > 0) throw PaymentPlanRules.invalid("已有收款或到账登记的付款节点不能删除，请保留原节点编号");
        }
        int version = contract.getPaymentPlanVersion() + 1;
        long revision = contract.getRevision() + 1;
        LocalDate effectiveOn = LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        for (var previous : old.values()) {
            jdbcTemplate.update("""
                INSERT INTO fr_sale_stage_before_change(company_id,stage_id,contract_revision,effective_on,amount_cents,due_date,deleted)
                VALUES(?,?,?,?,?,?,false)
                """,post.orgId(),previous.getId(),revision,effectiveOn,previous.getAmountCents(),previous.getDueDate());
            if (!retained.contains(previous.getId())) {
                jdbcTemplate.update("UPDATE fr_sale_payment_stage SET deleted=true,plan_version=? WHERE id=? AND company_id=?", version, previous.getId(),post.orgId());
            }
        }
        for (var row : plan) {
            if (row.stageId() == null) {
                insertPlanStage(contract, row, version);
                jdbcTemplate.update("""
                    INSERT INTO fr_sale_stage_before_change(company_id,stage_id,contract_revision,effective_on,amount_cents,deleted)
                    SELECT company_id,id,?,?,0,true FROM fr_sale_payment_stage
                    WHERE contract_id=? AND company_id=? AND plan_version=? AND sequence=? AND NOT deleted
                    """,revision,effectiveOn,contractId,post.orgId(),version,row.sequence());
            } else {
                long net = stageCollectedInTx(row.stageId(),post.orgId());
                jdbcTemplate.update("""
                    UPDATE fr_sale_payment_stage SET label=?,sequence=?,amount_cents=?,ratio_bps=?,due_date=?,
                      trigger_type=?,trigger_node_index=?,plan_version=?,status=?,after_delivery=?
                    WHERE id=? AND company_id=? AND contract_id=? AND NOT deleted
                    """,row.label(),row.sequence(),row.amountCents(),row.ratioBps(),row.dueDate(),row.trigger(),row.nodeIndex(),version,
                        net >= row.amountCents() ? "SETTLED" : net > 0 ? "OPEN" : "PENDING",row.afterDelivery(),row.stageId(),post.orgId(),contractId);
            }
        }
        contracts.updateById(new SaleContractDO().setId(contractId).setTotalCents(cmd.totalCents())
                .setFirstCents(beforeStart(plan)).setPaymentPlanVersion(version).setPaymentPlanMode("CUSTOM").setRevision(revision));
        snapshotPlan(post, contractId, version, revision, cmd.reason());
        commands.record(post,"fr-sale-contract",contractId,revision,"sale-contract-payment-plan",input,key);
        return contracts.selectById(contractId);
    }

    private void snapshotPlan(PostSnapshot post, long contractId, int version, long revision, String reason) {
        jdbcTemplate.update("""
            INSERT INTO fr_sale_payment_plan_version(contract_id,company_id,version,contract_revision,total_cents,stages,reason,actor_user_id)
            SELECT c.id,c.company_id,?,?,c.total_cents,
                COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.sequence,s.id) FROM fr_sale_payment_stage s
                    WHERE s.contract_id=c.id AND s.company_id=c.company_id AND NOT s.deleted),'[]'::jsonb),?,?
            FROM fr_sale_contract c WHERE c.id=? AND c.company_id=?
            """,version,revision,reason,post.userId(),contractId,post.orgId());
    }

    public java.util.List<Map<String,Object>> paymentPlanHistory(PostSnapshot post, long contractId) {
        requirePlanContract(post,contractId,true);
        var rows = jdbcTemplate.queryForList("""
            SELECT version,contract_revision,total_cents,stages::text AS stages,reason,actor_user_id,created_at
            FROM fr_sale_payment_plan_version WHERE contract_id=? AND company_id=? ORDER BY version DESC
            """,contractId,post.orgId());
        rows.forEach(row -> row.put("stages",cn.iocoder.yudao.framework.common.util.json.JsonUtils.parseObject(
                String.valueOf(row.get("stages")),java.util.List.class)));
        return rows;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String,Object> paymentPlanDetail(PostSnapshot post,long contractId) {
        requirePlanContract(post,contractId,true);
        var contract=lockContract(post,contractId);
        var result=new LinkedHashMap<String,Object>();
        result.put("contract",contract);
        // Use the same lock as collection commands so terms and confirmed cash are consistent.
        result.put("stages",stageSummary(post,contractId));
        result.put("customerName",customerName(contract));
        result.put("canEdit",STATUS_WAIT_SIGN.equals(contract.getStatus()) && !"owner".equals(post.roleCode()));
        return result;
    }

    private SaleContractDO requirePlanContract(PostSnapshot post,long contractId,boolean readOnly) {
        boolean allowed=java.util.Set.of("boss","sales","sales-lead","finance","finance-lead").contains(post.roleCode())
                || (readOnly && "owner".equals(post.roleCode()));
        if (!"store".equals(post.orgType()) || !allowed) {
            throw exception(REFERENCE_INVALID);
        }
        var contract=contracts.selectById(contractId);
        if(contract==null || contract.getCompanyId()!=post.orgId()) throw exception(REFERENCE_INVALID);
        // Finance has a narrow contract read; it does not gain general CRM customer permissions.
        if(!java.util.Set.of("finance","finance-lead").contains(post.roleCode())) access.requireOrgCustomer(post,contract.getCustomerId());
        return contract;
    }

    /** 合同列表（组织内协作：经 SalesAccess 校验客户组织一致） */
    public java.util.List<SaleContractDO> listByCustomer(PostSnapshot post, long customerId) {
        access.requireOrgCustomer(post, customerId);
        return contracts.selectByCustomer(customerId);
    }

    // ========== 签订 / 作废 ==========

    @Transactional(rollbackFor = Exception.class)
    public SaleContractDO sign(PostSnapshot post, long contractId, SignCommand cmd, Long revision, String idempotencyKey) {
        signKeyGuard(post, idempotencyKey);
        SaleContractDO contract = lockContract(post, contractId);
        requireEvidenceScope(post, contract);
        // 指纹含 contractId+revision（S1-23：作废重签场景下同客户异合同的 sign/void 命令不得共享指纹）
        var input = baseInput("contract-sign", contract.getCustomerId(), cmd, contractId, revision);
        var replayed = commands.replayed(post, idempotencyKey, input);
        if (replayed.isPresent()) {
            return contracts.selectById(replayed.get().getAggregateId());
        }
        if (!STATUS_WAIT_SIGN.equals(contract.getStatus())) {
            throw new cn.iocoder.yudao.framework.common.exception.ServiceException(409,
                    STATUS_SIGNED.equals(contract.getStatus()) ? "合同已签约，资料更正请使用签约凭证补录" : "已作废合同不能签约");
        }
        if (revision == null || !java.util.Objects.equals(revision, contract.getRevision())) { // Long 引用比较越界即恒真（评审基线强制清单 #12）
            throw exception(cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT);
        }
        LocalDate date = cmd == null || cmd.signedDate() == null ? contract.getSignedDate() : cmd.signedDate();
        Long asset = cmd == null || cmd.assetId() == null ? contract.getAssetId() : cmd.assetId();
        requireSignedEvidence(post, date, asset);
        var agreed=stages.selectByContract(contractId).stream().filter(row -> !Boolean.TRUE.equals(row.getDeleted())).toList();
        if (agreed.stream().mapToLong(SalePaymentStageDO::getAmountCents).sum()!=contract.getTotalCents()
                || agreed.stream().anyMatch(row -> row.getAmountCents()>0 && !cn.iocoder.yudao.module.franchise.api.SaleContractQueryPort.hasAgreedDueCondition(
                        row.getTriggerType(),row.getTriggerNodeIndex(),row.getDueDate()))) {
            throw PaymentPlanRules.invalid("签约前请核对分期总额，并为各期约定付款日期或工程节点");
        }
        contract.setSignedDate(date).setAssetId(asset);
        contract.setStatus(STATUS_SIGNED);
        RevisionsUpdate(contract);
        commands.record(post, "fr-sale-contract", contract.getId(), contract.getRevision(),
                "sale-contract-sign", input, idempotencyKey);
        return contract;
    }

    /** Restores real evidence on old SIGNED rows without replaying signing or rebuilding the payment plan. */
    @Transactional(rollbackFor = Exception.class)
    public SaleContractDO supplementEvidence(PostSnapshot post, long contractId, EvidenceCommand cmd, String key) {
        signKeyGuard(post, key);
        SaleContractDO contract = lockContract(post, contractId); requireEvidenceScope(post, contract);
        if (cmd == null || cmd.reason() == null || cmd.reason().isBlank() || cmd.reason().trim().length() > 500)
            throw evidenceInvalid("请填写凭证补录或更正原因（不超过500字）");
        var normalized = new EvidenceCommand(cmd.signedDate(), cmd.assetId(), cmd.reason().trim(), cmd.revision());
        var input = baseInput("contract-evidence", contract.getCustomerId(), normalized, contractId, cmd.revision());
        if (commands.replayed(post, key, input).isPresent()) return contracts.selectById(contractId);
        if (!STATUS_SIGNED.equals(contract.getStatus())) throw new cn.iocoder.yudao.framework.common.exception.ServiceException(409, "仅已签约合同可补录签约凭证");
        if (cmd.revision() == null || !cmd.revision().equals(contract.getRevision()))
            throw exception(cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT);
        requireSignedEvidence(post, cmd.signedDate(), cmd.assetId());
        Map<String, Object> previous = new LinkedHashMap<>();
        previous.put("signedDate", contract.getSignedDate() == null ? null : contract.getSignedDate().toString());
        previous.put("assetId", contract.getAssetId() == null ? null : contract.getAssetId().toString());
        long priorRevision = contract.getRevision();
        contract.setSignedDate(cmd.signedDate()).setAssetId(cmd.assetId()); RevisionsUpdate(contract);
        jdbcTemplate.update("""
                INSERT INTO fr_sale_contract_evidence_event(id,company_id,contract_id,revision,previous_revision,
                    before_evidence,after_evidence,reason,actor_user_id,actor_post_id)
                VALUES(?,?,?,?,?,CAST(? AS jsonb),CAST(? AS jsonb),?,?,?)
                """,IdWorker.getId(),post.orgId(),contractId,contract.getRevision(),priorRevision,
                cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(previous),
                cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(Map.of("signedDate",cmd.signedDate().toString(),"assetId",cmd.assetId().toString())),
                normalized.reason(),post.userId(),post.postId());
        commands.record(post,"fr-sale-contract",contractId,contract.getRevision(),"sale-contract-evidence",input,key);
        return contract;
    }

    @Transactional(rollbackFor = Exception.class)
    public AssetAccessPort.DownloadUrlView evidenceDownload(PostSnapshot post, long contractId, long assetId) {
        SaleContractDO contract = lockContract(post, contractId); requireEvidenceScope(post, contract);
        if (assetId <= 0 || !java.util.Objects.equals(contract.getAssetId(), assetId)) throw exception(REFERENCE_INVALID);
        requireAcceptedEvidence(post, assetId);
        long account = serviceAccounts.requireServiceAccount(post.orgId());
        var ticket = assets.createContractDownloadUrl(new AssetAccessPort.Actor(post.orgId(), account, post.userId(), post.postId()), contractId, assetId);
        commands.record(post,"fr-contract-evidence-read",contractId,IdWorker.getId(),"contract-evidence-download",
                Map.of("contractId",contractId,"assetId",assetId),"contract-download:"+java.util.UUID.randomUUID());
        return ticket;
    }

    private void requireSignedEvidence(PostSnapshot post, LocalDate date, Long asset) {
        if (date == null || date.isAfter(LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")))) throw evidenceInvalid("请填写不晚于今天的实际签约日期");
        if (asset == null || asset <= 0) throw evidenceInvalid("请上传已签合同凭证");
        requireAcceptedEvidence(post, asset);
    }
    private void requireAcceptedEvidence(PostSnapshot post, long asset) {
        validateAsset(post, asset);
        var verifier = evidence == null ? null : evidence.getIfAvailable();
        Long tenant = cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder.getTenantId();
        if (tenant == null || verifier == null || !java.util.Objects.equals(verifier.acceptedOwners(tenant, java.util.Set.of(asset),
                java.util.Set.of("CONTRACT_ATTACHMENT")).get(asset), post.orgId()))
            throw evidenceInvalid("合同附件未通过验收或已失效，请重新上传有效合同凭证");
    }
    private void requireEvidenceScope(PostSnapshot post, SaleContractDO contract) {
        access.requireOrgCustomer(post, contract.getCustomerId());
        Long tenant = cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder.getTenantId();
        if (tenant == null || !Boolean.TRUE.equals(jdbcTemplate.queryForObject("SELECT EXISTS(SELECT 1 FROM system_dept d JOIN pf_org_unit o ON o.dept_id=d.id"
                + " JOIN fr_sale_contract c ON c.company_id=d.id AND NOT c.deleted"
                + " WHERE d.id=? AND d.tenant_id=? AND d.status=0 AND d.deleted=0 AND o.kind='ORG' AND o.status='ACTIVE' AND c.id=?)", Boolean.class, post.orgId(), tenant, contract.getId())))
            throw exception(REFERENCE_INVALID);
    }
    private void signKeyGuard(PostSnapshot post, String key) {
        String normalized = commands.requireIdempotencyKey(key);
        jdbcTemplate.queryForObject("SELECT pg_advisory_xact_lock(?)", Object.class,
                FranchiseCommandKeys.lockKey(new FranchiseCommandKeys.PostKeyScope("franchise",post.userId()),normalized));
    }
    private static RuntimeException evidenceInvalid(String message) {
        return new cn.iocoder.yudao.framework.common.exception.ServiceException(400,message);
    }

    @Transactional(rollbackFor = Exception.class)
    public SaleContractDO void_(PostSnapshot post, long contractId, String reason, Long revision, String idempotencyKey) {
        SaleContractDO contract = lockContract(post, contractId);
        var input = baseInput("contract-void", contract.getCustomerId(),
                Map.of("reason", reason == null ? "" : reason), contractId, revision);
        var replayed = commands.replayed(post, idempotencyKey, input);
        if (replayed.isPresent()) {
            return contracts.selectById(replayed.get().getAggregateId());
        }
        if (STATUS_VOIDED.equals(contract.getStatus())) {
            commands.record(post, "fr-sale-contract", contract.getId(), contract.getRevision(),
                    "sale-contract-void", input, idempotencyKey);
            return contract;
        }
        if (revision == null || !java.util.Objects.equals(revision, contract.getRevision())) { // Long 引用比较越界即恒真（评审基线强制清单 #12）
            throw exception(cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT);
        }
        // All sales and engineering declarations take this contract lock before insertion. Read pending
        // facts without locking their rows: finance may hold one and be waiting on this same contract.
        if (Boolean.TRUE.equals(jdbcTemplate.queryForObject("""
                SELECT EXISTS (
                    SELECT 1 FROM fr_sale_collection_declaration d
                    JOIN fr_sale_payment_stage s ON s.company_id=d.company_id AND s.id=d.stage_id
                    WHERE d.company_id=? AND s.contract_id=? AND d.status='PENDING'
                )
                """,Boolean.class,post.orgId(),contractId))) {
            throw exception(CONTRACT_PENDING_DECLARATION);
        }
        if (hasPendingHandover(post.orgId(), contractId)) {
            throw exception(CONTRACT_LINKED_PROJECT);
        }
        contract.setStatus(STATUS_VOIDED);
        RevisionsUpdate(contract);
        // PENDING stage 软删；PAID 不动（资金事实不回滚，退款走 B1 退款链）
        stages.selectByContract(contractId).stream()
                .filter(s -> STATUS_PENDING.equals(s.getStatus()))
                .forEach(s -> stages.updateById(new SalePaymentStageDO().setId(s.getId()).setDeleted(true)));
        commands.record(post, "fr-sale-contract", contract.getId(), contract.getRevision(),
                "sale-contract-void", input, idempotencyKey);
        return contract;
    }

    private boolean hasPendingHandover(long companyId, long contractId) {
        String contractIdText = Long.toString(contractId);
        // Only block PENDING handovers; already-accepted/settled projects retain the existing void-with-warning contract.
        if (tableExists("fr_customer_engineering_handover")
                && Boolean.TRUE.equals(jdbcTemplate.queryForObject("""
                    SELECT EXISTS (
                        SELECT 1 FROM fr_customer_engineering_handover h
                        WHERE h.company_id=? AND h.status='PENDING'
                          AND h.frozen->'paymentPlan'->>'contractId'=?
                    )
                    """, Boolean.class, companyId, contractIdText))) {
            return true;
        }
        return tableExists("fr_commission_handover")
                && Boolean.TRUE.equals(jdbcTemplate.queryForObject("""
                    SELECT EXISTS (
                        SELECT 1 FROM fr_commission_handover ch
                        WHERE ch.company_id=? AND ch.status='PENDING'
                          AND ch.payment_plan_snapshot->>'contractId'=?
                    )
                    """, Boolean.class, companyId, contractIdText));
    }

    private boolean tableExists(String tableName) {
        return Boolean.TRUE.equals(jdbcTemplate.queryForObject(
                "SELECT to_regclass(?) IS NOT NULL", Boolean.class, tableName));
    }

    // ========== 回款办理（collect，写通 B1） ==========

    /**
     * 锁序：客户端键 advisory lock（token=sha256(键) 完整摘要，锁/存储同源）→ 锁内 replay →
     * 合同锁 → stage 锁 → PAID 重放优先（pay_fingerprint 比对，不要求 SIGNED）→
     * PENDING 首次核销：SIGNED 校验 → finance 登记（REQUIRED 同事务，来源重放优先）→ 核销 CAS → record。
     */
    /**
     * M06-T04 分笔核销：amountCents 为本笔金额（≤期剩余可收额——正常归单限额），资金唯一事实=
     * fr_fin_receipt（经 BusinessReceiptPort），期↔笔关联落 fr_sale_stage_receipt。
     * 幂等骨架与两期版一致（advisory 锁→token replay→合同锁→期锁）；PAID 指纹重放段移除——
     * 存量整期核销经迁移落为 SETTLED+首笔关联行，由「收满拒绝」兜底。
     */
    public Map<String, Object> collect(PostSnapshot post, long stageId, CollectCommand cmd, String idempotencyKey) {
        return collect(post, stageId, cmd, idempotencyKey, null, null);
    }

    /** 财务直接收款的原键核验；与登记共用命令锁，不把未提交的原单误报为未登记。 */
    @Transactional
    public Map<String,String> collectionRegistrationResult(PostSnapshot post,long stageId,String key) {
        if(!java.util.Set.of("finance","finance-lead").contains(post.roleCode()))throw exception(REFERENCE_INVALID);
        String token=collectionToken(key);
        jdbcTemplate.queryForMap("SELECT pg_advisory_xact_lock(?)",
                FranchiseCommandKeys.lockKey(new FranchiseCommandKeys.PostKeyScope("franchise",post.userId()),token));
        var ids=jdbcTemplate.queryForList("""
            SELECT aggregate_id FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fr-sale-stage'
              AND command='sale-stage-collect' AND org_id=? AND actor_user_id=? AND actor_post_id=? AND idempotency_key=?
              AND payload::jsonb->>'stageId'=? AND payload::jsonb->>'declarationId' IS NULL
            """,Long.class,post.orgId(),post.userId(),post.postId(),"franchise:"+post.userId()+":"+token,Long.toString(stageId));
        return ids.isEmpty()?Map.of("state","NOT_REGISTERED"):Map.of("receiptId",Long.toString(ids.get(0)));
    }

    private Map<String, Object> collect(PostSnapshot post, long stageId, CollectCommand cmd, String idempotencyKey,
                                        Long declarationId, Long projectId) {
        String method = cmd.method() == null ? "" : cmd.method().trim();
        String transactionNo = cmd.transactionNo() == null || cmd.transactionNo().isBlank()
                ? null : cmd.transactionNo().trim();
        boolean financeActor=java.util.Set.of("finance","finance-lead").contains(post.roleCode());
        // Engineering declarations and finance confirmations must carry an explicit method.
        // Preserve the existing sales finance direct-entry contract, whose older client omits
        // method and is normalized by the finance receipt service.
        if ((!financeActor || declarationId != null) && !java.util.Set.of("bank","cash","other").contains(method)) {
            throw PaymentPlanRules.invalid("请选择实际收款方式");
        }
        if (financeActor && declarationId == null && !method.isEmpty()
                && !java.util.Set.of("bank","cash","other").contains(method)) {
            throw PaymentPlanRules.invalid("请选择有效的收款方式");
        }
        if ("bank".equals(method) && transactionNo == null) {
            throw PaymentPlanRules.invalid("银行转账须填写银行流水号");
        }
        if(!financeActor) return declareCollection(post,stageId,cmd,idempotencyKey);
        String token = collectionToken(idempotencyKey);
        // R1 P1：replay 与 record 必须共用同一份规范化输入（含金额），否则同键同内容重试摘要不匹配被误判键复用；
        // R2：LinkedHashMap 固定键序——Map.of 无序，跨 JVM 序列化字段顺序漂移同样会破坏摘要
        var canonical = collectionPayload(stageId, cmd, declarationId);
        return txTemplate.execute(status -> {
            jdbcTemplate.queryForMap("SELECT pg_advisory_xact_lock(?)",
                    FranchiseCommandKeys.lockKey(new FranchiseCommandKeys.PostKeyScope("franchise", post.userId()), token));
            // ①客户端键 replay（token 作键；请求内容作指纹——跨合同共键异内容在此拒绝）
            var existing = commands.replayed(post, token, canonical);
            if (existing.isPresent()) {
                CommandEventDO event = existing.get();
                return Map.of("receiptId", event.getAggregateId(), "replayed", true);
            }
            // ②合同锁 → ③期锁（锁序对齐 void_ 的「合同锁→行更新」，防死锁窗口）
            SalePaymentStageDO stagePeek = stages.selectById(stageId);
            if (stagePeek == null || Boolean.TRUE.equals(stagePeek.getDeleted())
                    || stagePeek.getCompanyId() != post.orgId()) {
                throw exception(STAGE_ALREADY_PAID); // 引用不可见统一句柄——AC13 断言跨组织在 access 层先行拒绝
            }
            SaleContractDO contract = contracts.lockById(stagePeek.getContractId());
            SalePaymentStageDO stage = stages.lockById(stageId);
            if (stage == null || Boolean.TRUE.equals(stage.getDeleted())
                    || stage.getCompanyId() != post.orgId()
                    // M06-T04/R1：Long 与 Long 比较须拆值（雪花 id 超出缓存区间，引用比较恒不等——
                    // 既有 bug，两期版测试未覆盖 collect 故未暴露）
                    || stage.getContractId().longValue() != contract.getId().longValue()) {
                throw exception(STAGE_ALREADY_PAID); // 锁间隙期归属变化——保守拒绝
            }
            // ④收满拒绝（M09-T03/R1 净口径）：退款后净额 < 期额 → 期次回到可收（SETTLED 状态恢复补收——
            // 「资金门槛按已核实净实收」；补收后仍 SETTLED）
            long collected = stageCollectedInTx(stageId,post.orgId());
            if (collected >= stage.getAmountCents()) {
                throw exception(STAGE_ALREADY_PAID);
            }
            // ⑤分笔金额校验：>0 且不超期剩余（正常归单限额；退多收不伪造新欠款由退款契约保证）
            if (cmd.amountCents() <= 0) {
                throw exception(STAGE_AMOUNT_INVALID);
            }
            if (collected + cmd.amountCents() > stage.getAmountCents()) {
                throw exception(STAGE_AMOUNT_EXCEED);
            }
            // ⑥合同必须 SIGNED 且未 VOIDED
            requireSIGNED(contract);
            // ⑦finance 登记（receipt 级 sourceRef；同号防重由 fr_fin_txn_no 保证）
            // R1 P1：与 M08-T05/R04 BusinessDateGuard 同契约——正常归单日期必填拒空、拒未来
            //（未来收付由计划表达；真实日期未知走 M08-T08 异常登记），「今天」按 Asia/Shanghai 判定
            if (cmd.receivedDate() == null) {
                throw exception(STAGE_BUSINESS_DATE_REQUIRED);
            }
            if (cmd.receivedDate().isAfter(LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")))) {
                throw exception(STAGE_BUSINESS_DATE_FUTURE);
            }
            LocalDate effectiveDate = cmd.receivedDate();
            var cmd2 = new BusinessReceiptPort.BusinessReceipt(
                    contract.getCustomerId(),
                    "sale:" + contract.getId() + ":" + stage.getStage() + ":" + IdWorker.getId(),
                    customerName(contract) + "·" + displayLabel(stage) + "回款",
                    cmd.amountCents(), cmd.method(), cmd.transactionNo(), effectiveDate,cmd.voucherFileId(),cmd.accountName(),projectId);
            var saved = businessReceipts.registerBusinessReceipt(post, cmd2);
            // ⑧分笔关联 + 期状态推进（R2 P1：SETTLED 补收保持 SETTLED——存量行 paid_* 非空，
            // 转 OPEN 违反 CHECK；仅 PENDING/OPEN 流转状态）
            stageReceipts.insert(new SaleStageReceiptDO()
                    .setCompanyId(stage.getCompanyId()).setContractId(contract.getId())
                    .setStageId(stageId).setReceiptId(saved.receiptId())
                    .setAmountCents(cmd.amountCents()));
            long after = collected + cmd.amountCents();
            boolean wasSettled = SalePaymentStageDO.STATUS_SETTLED.equals(stage.getStatus());
            String nextStatus = wasSettled ? SalePaymentStageDO.STATUS_SETTLED
                    : (after >= stage.getAmountCents()
                            ? SalePaymentStageDO.STATUS_SETTLED : SalePaymentStageDO.STATUS_OPEN);
            jdbcTemplate.update(
                    "UPDATE fr_sale_payment_stage SET status=? WHERE id=? AND status IN ('PENDING','OPEN','SETTLED')",
                    nextStatus, stageId);
            // ⑨键绑定+审计（aggregateId=receiptId；stageId 在 payload 留痕）
            commands.record(post, "fr-sale-stage", saved.receiptId(), IdWorker.getId(),
                    "sale-stage-collect", canonical, token);
            log.info("[collect][stage={} contract={} receipt={} amount={} status={}]", stageId,
                    contract.getId(), saved.receiptId(), cmd.amountCents(), nextStatus);
            return Map.of("receiptId", saved.receiptId(), "stageStatus", nextStatus,
                    "collectedCents", after, "replayed", false);
        });
    }

    private static String collectionToken(String key) {
        return "sale-collect:" + cn.hutool.crypto.digest.DigestUtil.sha256Hex(FranchiseCommandKeys.normalize(key));
    }

    private static Map<String, Object> collectionPayload(long stageId, CollectCommand cmd, Long declarationId) {
        var input = new java.util.LinkedHashMap<String, Object>();
        input.put("stageId", stageId);
        input.put("amountCents", cmd.amountCents());
        input.put("method", nullSafe(cmd.method()));
        input.put("txn", nullSafe(cmd.transactionNo()));
        input.put("date", cmd.receivedDate() == null ? "" : cmd.receivedDate().toString());
        if (cmd.voucherFileId() != null) input.put("voucherFileId", cmd.voucherFileId());
        if (cmd.accountName() != null) input.put("accountName", cmd.accountName());
        if (declarationId != null) input.put("declarationId", declarationId);
        return input;
    }

    /**
     * M06-T04 统一视图契约（M06-T02 双端/M10 统计引用冻结）：各期约定额/累计分笔/余额/状态。
     * refundedCents 预留退款净额（关联随 M08 退款契约接入，当前恒 0——退款只改净实收不改期约定额）。
     */
    /**
     * M07-T06/M09-T03：期累计实收净口径（统一账读侧——Adapter 经此汇总）。
     * 净额 = Σ有效分笔 - Σ已核实退款（fr_fin_refund，替代链 closed 行不计——replaced_by_id IS NULL）。
     * 「退回减已付现金、不因退款自动减合同额；资金门槛按已核实净实收」。
     */
    /** 业务/工程提交到账线索；资金事实只在财务确认时产生。 */
    public Map<String,Object> declareCollection(PostSnapshot post,long stageId,CollectCommand cmd,String key) {
        return declareCollection(post,stageId,cmd,key,null,null,null);
    }

    /** 业务补充已退回的原申报，只替换本期由本人提交的指定原单。 */
    public Map<String,Object> resubmitCollectionDeclaration(PostSnapshot post,long stageId,CollectCommand cmd,
                                                             String key,long replacementDeclarationId) {
        if (!"store".equals(post.orgType()) || !java.util.Set.of("sales","sales-lead","boss").contains(post.roleCode()) || replacementDeclarationId<=0) {
            throw exception(REFERENCE_INVALID);
        }
        return declareCollection(post,stageId,cmd,key,replacementDeclarationId,null,null);
    }

    Map<String,Object> resubmitEngineeringDeclaration(PostSnapshot post,long contractId,long stageId,CollectCommand cmd,String key,
            cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.EngineeringReplacement replacement) {
        if (!"store".equals(post.orgType()) || !java.util.Set.of("engineer","project-manager").contains(post.roleCode())
                || replacement==null || replacement.originalId()<=0 || replacement.stageId()!=stageId)
            throw exception(REFERENCE_INVALID);
        return declareCollection(post,stageId,cmd,key,null,replacement,contractId);
    }

    // Read and write take the same transaction lock. A retry must not miss an uncommitted declaration.
    private String lockDeclarationKey(PostSnapshot post,String key) {
        String token="sale-declare:"+cn.hutool.crypto.digest.DigestUtil.sha256Hex(FranchiseCommandKeys.normalize(key));
        jdbcTemplate.queryForObject("SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(?,0))) s",
                Integer.class,post.orgId()+":"+token);
        return token;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String,String> declarationRegistrationResult(PostSnapshot post,long stageId,String key) {
        if (!"store".equals(post.orgType()) || !java.util.Set.of("sales","sales-lead","boss").contains(post.roleCode())) {
            throw exception(REFERENCE_INVALID);
        }
        String token=lockDeclarationKey(post,key);
        var matches=jdbcTemplate.query("""
            SELECT d.id, d.status FROM pf_command_event e
            JOIN fr_sale_collection_declaration d ON d.id=e.aggregate_id AND d.company_id=e.org_id
                AND d.applicant_user_id=e.actor_user_id AND d.stage_id=?
            WHERE e.domain='franchise' AND e.org_id=? AND e.actor_user_id=?
              AND ((e.aggregate_type='sale-collection-declaration' AND e.command='sale-collection-declare')
                OR (e.aggregate_type='sale-collection-replay-key' AND e.command='sale-collection-key-bind'))
              AND e.actor_post_id=? AND e.idempotency_key=?
            """,(rs,n)->Map.of("declarationId",rs.getString("id"),"state",rs.getString("status")),
                stageId,post.orgId(),post.userId(),post.postId(),"franchise:"+post.userId()+":"+token);
        return matches.isEmpty()?Map.of("state","NOT_REGISTERED"):matches.get(0);
    }

    // A legacy app can retry an evidenced declaration with a fresh key. Bind that key to the
    // original without producing a second declaration event, notification or financial transaction.
    // Callers already hold the contract and evidence locks: alias revisions serialize per original.
    private void bindSalesDeclarationKey(PostSnapshot post,long original,Map<String,Object> input,String token) {
        var next=jdbcTemplate.queryForList("""
            SELECT COALESCE((SELECT MAX(k.revision) FROM pf_command_event k WHERE k.domain=e.domain
                AND k.aggregate_type='sale-collection-replay-key' AND k.aggregate_id=e.aggregate_id),0)+1
            FROM pf_command_event e
            WHERE e.domain='franchise' AND e.aggregate_type='sale-collection-declaration'
              AND e.aggregate_id=? AND e.command='sale-collection-declare' AND e.revision=1
              AND e.org_id=? AND e.actor_user_id=? AND e.actor_post_id=?
              AND e.actor_role_code IN ('sales','sales-lead','boss')
            """,Long.class,original,post.orgId(),post.userId(),post.postId());
        if(next.size()!=1)throw exception(REFERENCE_INVALID);
        commands.record(post,"sale-collection-replay-key",original,next.get(0),"sale-collection-key-bind",input,token);
    }

    private Map<String,Object> declareCollection(PostSnapshot post,long stageId,CollectCommand cmd,String key,
            Long replacementDeclarationId,
            cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.EngineeringReplacement replacement,Long expectedContract) {
        return txTemplate.execute(status -> {
            String method = cmd.method() == null ? "" : cmd.method().trim();
            String transactionNo = cmd.transactionNo() == null || cmd.transactionNo().isBlank()
                    ? null : cmd.transactionNo().trim();
            boolean engineer=java.util.Set.of("engineer","project-manager").contains(post.roleCode());
            if (!java.util.Set.of("bank","cash","other").contains(method)
                    || ("bank".equals(method) && transactionNo == null)
                    || (engineer && cmd.voucherFileId() == null)) {
                throw PaymentPlanRules.invalid("银行转账须填写流水号，工程收款须选择到账凭据");
            }
            String token=lockDeclarationKey(post,key);
            var input=new java.util.LinkedHashMap<String,Object>();input.put("stageId",stageId);input.put("command",cmd);
            // Keep the original request fingerprint for released clients and bind a new retry to its exact original.
            if(replacementDeclarationId!=null)input.put("replacementDeclarationId",replacementDeclarationId);
            if (replacement!=null) input.put("engineeringReplacement",replacement);
            var prior=commands.replayed(post,token,input);
            if(prior.isPresent()) {
                var event=prior.get();
                if(!engineer && (!java.util.Objects.equals(event.getActorPostId(),post.postId())
                        || !java.util.Objects.equals(event.getActorUserId(),post.userId())))throw exception(REFERENCE_INVALID);
                return Map.of("receiptId",0,"declarationId",event.getAggregateId(),"stageStatus","PENDING_CONFIRMATION","replayed",true);
            }
            var row=stages.selectById(stageId);
            if(row==null || row.getCompanyId()!=post.orgId() || Boolean.TRUE.equals(row.getDeleted()))throw exception(STAGE_ALREADY_PAID);
            var contract=requireSIGNED(lockContract(post,row.getContractId()));
            if(replacementDeclarationId!=null || replacement!=null) {
                // Both roles lock the active contract before the exact stage; no typed replacement can move to another plan.
                var activeStage=stages.lockById(stageId);
                if(activeStage==null || activeStage.getCompanyId()!=post.orgId() || Boolean.TRUE.equals(activeStage.getDeleted())
                        || !java.util.Objects.equals(activeStage.getContractId(),contract.getId())
                        || !java.util.Objects.equals(activeStage.getPlanVersion(),contract.getPaymentPlanVersion()))
                    throw exception(REFERENCE_INVALID);
                if (replacement!=null && (!java.util.Objects.equals(activeStage.getContractId(),expectedContract)
                        || activeStage.getPlanVersion()==null || activeStage.getPlanVersion().longValue()!=replacement.planVersion()
                        || cmd.amountCents()>activeStage.getAmountCents()-stageCollectedInTx(stageId,post.orgId())))
                    throw exception(REFERENCE_INVALID);
            }
            if(cmd.amountCents()<=0 || cmd.receivedDate()==null || cmd.receivedDate().isAfter(LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"))))throw exception(STAGE_AMOUNT_INVALID);
            // The sales workflow declares payment leads without a finance upload channel.
            // Preserve that contract; whenever an identity is provided, enforce the same active-claim rules.
            if (engineer || transactionNo != null || cmd.voucherFileId() != null) {
                // Every declaration is bound to its evidence asset. If an optional reference number
                // is supplied, lock it second so same-voucher and same-number races serialize in one order.
                if (cmd.voucherFileId() != null) {
                    jdbcTemplate.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,
                            "engineering-payment:voucher:"+post.orgId()+":"+cmd.voucherFileId());
                }
                if (transactionNo != null) {
                    jdbcTemplate.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,
                            "engineering-payment:txn:"+post.orgId()+":"+transactionNo);
                }
                var pending=jdbcTemplate.queryForList("""
                        SELECT id,status,amount_cents,method,transaction_no,received_date,voucher_file_id,applicant_user_id,stage_id,account_name
                        FROM fr_sale_collection_declaration
                        WHERE company_id=? AND status IN ('PENDING','CONFIRMED')
                          AND ((?::text IS NOT NULL AND transaction_no=?) OR voucher_file_id=?)
                        ORDER BY id DESC LIMIT 1
                        """,post.orgId(),transactionNo,transactionNo,cmd.voucherFileId());
                if (!pending.isEmpty()) {
                    var existing=pending.get(0);
                    if (!"PENDING".equals(existing.get("status"))) throw PaymentPlanRules.invalid("该流水已经财务核实");
                    if (replacementDeclarationId!=null || replacement!=null
                            || !java.util.Objects.equals(existing.get("stage_id"),stageId)
                            || !java.util.Objects.equals(existing.get("applicant_user_id"),post.userId())
                            || !java.util.Objects.equals(existing.get("amount_cents"),cmd.amountCents())
                            || !java.util.Objects.equals(existing.get("method"),method)
                            || !java.util.Objects.equals(existing.get("transaction_no"),transactionNo)
                            || (!engineer && !java.util.Objects.toString(existing.get("account_name"),"").strip()
                                    .equals(java.util.Objects.toString(cmd.accountName(),"").strip()))
                            || !java.util.Objects.equals(existing.get("received_date"),java.sql.Date.valueOf(cmd.receivedDate()))
                            || !java.util.Objects.equals(existing.get("voucher_file_id"),cmd.voucherFileId())) {
                        throw PaymentPlanRules.invalid("该凭据或流水已有待核实的申报，请核对原单");
                    }
                    if(!engineer)bindSalesDeclarationKey(post,((Number)existing.get("id")).longValue(),input,token);
                    return Map.of("receiptId",0,"declarationId",existing.get("id"),"stageStatus","PENDING_CONFIRMATION","replayed",true);
                }
            }
            if (engineer) {
                // The contract is locked; preserve same-key / same-evidence replay above before checking new claims.
                long pending=jdbcTemplate.queryForObject("SELECT COALESCE(MAX(amount),0) FROM ("+
                        ContractCashSql.PENDING_BY_STAGE+") p WHERE stage_id=?",Long.class,post.orgId(),contract.getId(),stageId);
                if(cmd.amountCents()>row.getAmountCents()-stageCollectedInTx(stageId,post.orgId())-pending)
                    throw PaymentPlanRules.invalid("本次金额超过该期尚未申报的余款，请核对待财务核实原单");
            }
            if (replacementDeclarationId!=null) {
                // No evidence/amount/date matching. A new or old client without an original ID never changes any returned row.
                // Engineering originals use a different project-scoped command and cannot be replaced from the sales form.
                int superseded = jdbcTemplate.update("""
                        UPDATE fr_sale_collection_declaration d SET status='SUPERSEDED'
                        WHERE d.id=? AND d.company_id=? AND d.stage_id=? AND d.applicant_user_id=?
                          AND d.status='RETURNED' AND d.receipt_id IS NULL AND NOT (%s)
                          AND EXISTS (SELECT 1 FROM pf_command_event e WHERE e.domain='franchise'
                            AND e.aggregate_type='sale-collection-declaration' AND e.command='sale-collection-declare'
                            AND e.org_id=d.company_id AND e.aggregate_id=d.id AND e.actor_user_id=d.applicant_user_id
                            AND e.actor_role_code IN ('sales','sales-lead','boss'))
                        """.formatted(ENGINEERING_DECLARATION),replacementDeclarationId,post.orgId(),stageId,post.userId());
                if(superseded!=1)throw exception(REFERENCE_INVALID);
            } else if (replacement!=null) {
                var originals=jdbcTemplate.queryForList(EngineeringDeclarationSource.RETURNED
                        +" AND d.id=? AND p.id=? AND s.id=? AND s.plan_version=?",
                        post.orgId(),post.userId(),replacement.originalId(),replacement.projectId(),stageId,replacement.planVersion());
                if (originals.size()!=1) throw exception(REFERENCE_INVALID);
                int changed=jdbcTemplate.update("""
                        UPDATE fr_sale_collection_declaration SET status='SUPERSEDED'
                        WHERE company_id=? AND id=? AND stage_id=? AND applicant_user_id=? AND status='RETURNED' AND receipt_id IS NULL
                        """,post.orgId(),replacement.originalId(),stageId,post.userId());
                if (changed!=1) throw exception(REFERENCE_INVALID);
            }
            long id=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
            jdbcTemplate.update("INSERT INTO fr_sale_collection_declaration(id,company_id,stage_id,amount_cents,method,transaction_no,received_date,applicant_user_id,voucher_file_id,account_name) VALUES(?,?,?,?,?,?,?,?,?,?)",id,post.orgId(),stageId,cmd.amountCents(),method,transactionNo,cmd.receivedDate(),post.userId(),cmd.voucherFileId(),cmd.accountName());
            commands.record(post,"sale-collection-declaration",id,1,"sale-collection-declare",input,token);
            return Map.of("receiptId",0,"declarationId",id,"stageStatus","PENDING_CONFIRMATION","replayed",false);
        });
    }
    static boolean canRegisterFinancialStage(PostSnapshot post,SystemDirectory directory) {
        return "store".equals(post.orgType()) && java.util.Set.of("finance","finance-lead").contains(post.roleCode())
            && directory.roleHasPermission(post.roleCode(),"franchise:fin:query")
            && directory.roleHasPermission(post.roleCode(),"franchise:fin:register")
            && directory.roleHasPermission(post.roleCode(),"franchise:sale:collect");
    }

    /** Dated balances are for display. Registration always uses the command's locked net;
     * retain collected_cents for existing clients whose meaning cannot change in place. */
    public java.util.List<Map<String,Object>> financialStages(PostSnapshot post) {
        return jdbcTemplate.queryForList("""
            WITH cfg AS (SELECT ?::bigint org, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date today),
            verified AS (
            """ + ContractCashSql.STAGE_NET_AT_CUTOFF + """
            ), registration_net AS (
            """ + UnifiedStageAccountPort.STAGE_NET_IN_SCOPE + """
            )
            SELECT s.id::text,s.contract_id::text,c.customer_id::text,customer.name AS customer_name,
              s.stage,s.label,s.sequence,s.trigger_type,s.trigger_node_index,s.plan_version,s.amount_cents,s.due_date,s.after_delivery,
              CAST(? AS boolean) AS can_collect,
              COALESCE((SELECT sum(r.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f WHERE f.receipt_id=r.id AND f.company_id=r.company_id AND f.status='已核实' AND f.replaced_by_id IS NULL AND NOT f.deleted),0)) FROM fr_sale_stage_receipt x JOIN fr_fin_receipt r ON r.id=x.receipt_id AND r.company_id=x.company_id WHERE x.stage_id=s.id AND x.company_id=s.company_id AND r.status='已登记' AND NOT r.deleted),0) AS collected_cents,
              CASE WHEN c.signed_date<=d.today THEN d.today::text END AS verified_as_of,
              CASE WHEN c.signed_date<=d.today THEN COALESCE(v.collected,0) END AS verified_collected_cents,
              CASE WHEN c.signed_date<=d.today THEN GREATEST(0,s.amount_cents-COALESCE(v.collected,0)) END AS verified_balance_cents,
              COALESCE(n.collected,0) AS registration_collected_cents
            FROM cfg d JOIN fr_sale_payment_stage s ON s.company_id=d.org JOIN fr_sale_contract c ON c.id=s.contract_id AND c.company_id=s.company_id LEFT JOIN fr_customer customer ON customer.id=c.customer_id AND customer.company_id=c.company_id
            LEFT JOIN verified v ON v.company_id=s.company_id AND v.contract_id=s.contract_id AND v.stage_id=s.id
            LEFT JOIN registration_net n ON n.company_id=s.company_id AND n.stage_id=s.id
            WHERE c.status='SIGNED' AND NOT c.deleted AND NOT s.deleted ORDER BY c.id,s.sequence,s.id
            """,post.orgId(),canRegisterFinancialStage(post,systemDirectory));
    }
    public record ContractChange(long signAfterCents,long baseDoneCents,long capDoneCents,long tailCents,LocalDate tailDueDate,String reason){}
    /** 已发布客户端的原命令仍可重放，签后新请求不再生成计划版本。 */
    @Transactional(rollbackFor = Exception.class)
    public void changeAmounts(PostSnapshot post,long contractId,ContractChange cmd,String key) {
        keyGuard(post,key);
        requirePlanContract(post,contractId,false);
        var contract=lockContract(post,contractId);
        var previous=commands.previous(post,key,"sale-contract-change",contractId);
        if (previous.isPresent()) {
            // Older Map.of payloads can have a different key order after a JVM restart.
            var original=JsonUtils.parseTree(previous.get().getPayload());
            var request=JsonUtils.parseTree(JsonUtils.toJsonString(Map.of("contractId",contractId,"change",cmd)));
            if (!original.equals(request)) throw exception(IDEMPOTENCY_KEY_REUSED);
            return;
        }
        requireSIGNED(contract);
        throw signedPlanLocked();
    }

    private static ServiceException signedPlanLocked() {
        return new ServiceException(409, "施工合同已签署，付款计划已锁定");
    }

    private void keyGuard(PostSnapshot post,String key) {
        String normalized=commands.requireIdempotencyKey(key);
        long lock=FranchiseCommandKeys.lockKey(new FranchiseCommandKeys.PostKeyScope("franchise",post.userId()),normalized);
        jdbcTemplate.queryForObject("SELECT 1 FROM (SELECT pg_advisory_xact_lock(?)) s",Integer.class,lock);
    }
    /** 只返回已发布小程序会展示的抵扣候选；写入仍由 allocateReceipt 锁内复核。 */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> allocationReceiptCandidates(PostSnapshot post,long stageId){
        var stages=jdbcTemplate.queryForList("""
            SELECT s.amount_cents,c.id contract_id,c.customer_id,customer.name customer_name
            FROM fr_sale_payment_stage s
            JOIN fr_sale_contract c ON c.id=s.contract_id AND c.company_id=s.company_id
              AND c.status='SIGNED' AND NOT c.deleted
            LEFT JOIN fr_customer customer ON customer.id=c.customer_id AND customer.company_id=c.company_id
            WHERE s.id=? AND s.company_id=? AND NOT s.deleted
            """,stageId,post.orgId());
        if(stages.size()!=1)throw exception(REFERENCE_INVALID);
        var stage=stages.get(0);
        long contractId=((Number)stage.get("contract_id")).longValue();
        long customerId=((Number)stage.get("customer_id")).longValue();
        var projects=jdbcTemplate.queryForList("""
            SELECT id,customer_id,source_commission_id,name FROM fr_eng_project
            WHERE company_id=? AND sale_contract_id=? ORDER BY id
            """,post.orgId(),contractId);
        if(projects.size()>1)return allocationCandidates(java.util.List.of(),
                "该合同关联多个工程，暂不能抵扣，请先核对工程归属",true,null);
        var project=projects.isEmpty()?null:projects.get(0);
        if(project!=null && project.get("customer_id")!=null
                && ((Number)project.get("customer_id")).longValue()!=customerId){
            return allocationCandidates(java.util.List.of(),"合同与工程的客户归属不一致，暂不能抵扣",true,null);
        }
        Long projectId=project==null?null:((Number)project.get("id")).longValue();
        Long commissionId=project==null||project.get("source_commission_id")==null?null:
                ((Number)project.get("source_commission_id")).longValue();
        long amount=((Number)stage.get("amount_cents")).longValue();
        long collected=stageCollectedInTx(stageId,post.orgId());
        if(amount<0 || amount>9_007_199_254_740_991L || collected<0 || collected>9_007_199_254_740_991L){
            return allocationCandidates(java.util.List.of(),"合同期次金额暂不可核对，请刷新后重试",true,null);
        }
        long remaining=Math.max(0,amount-collected);
        if(remaining<=0)return allocationCandidates(java.util.List.of(),"该期款项已收齐，无需抵扣",false,0L);
        var candidates=jdbcTemplate.queryForList("""
            WITH refunded AS (
              SELECT receipt_id,SUM(COALESCE(amount_cents,0)) amount_cents,
                BOOL_OR(amount_cents<0 OR amount_cents>9007199254740991) invalid_amount
              FROM fr_fin_refund
              WHERE company_id=? AND status='已核实' GROUP BY receipt_id
            )
            SELECT r.id::text AS id,r.name AS name,r.amount_cents AS "amountCents",
              COALESCE(f.amount_cents,0)::bigint AS "refundedAmountCents",
              (r.amount_cents-COALESCE(f.amount_cents,0))::bigint AS "availableAmountCents",
              r.received_date::text AS "receivedDate",
              CASE WHEN b.id IS NOT NULL AND b.project_id IS NOT NULL THEN COALESCE(NULLIF(bp.name,''),'原工程')
                   WHEN b.id IS NOT NULL THEN '前期账本 · '||COALESCE(NULLIF(b.name,''),'未命名账本')
                   WHEN r.project_id IS NOT NULL THEN COALESCE(NULLIF(?::text,''), '原工程')
                   WHEN r.customer_id IS NOT NULL THEN COALESCE(NULLIF(?::text,''), '同一客户')||' · 未关联工程'
                   ELSE '未关联客户/工程（请核对凭证）' END AS "originLabel"
            FROM fr_fin_receipt r
            LEFT JOIN refunded f ON f.receipt_id=r.id
            LEFT JOIN fr_fin_book b ON b.id=r.book_id AND b.company_id=r.company_id
            LEFT JOIN fr_eng_project bp ON bp.id=b.project_id AND bp.company_id=b.company_id
            WHERE r.company_id=? AND r.status='已登记' AND r.source_type='manual'
              AND COALESCE(BTRIM(r.source_ref),'')=''
              AND r.amount_cents<=9007199254740991
              AND NOT COALESCE(f.invalid_amount,FALSE)
              AND r.amount_cents-COALESCE(f.amount_cents,0)>0
              AND r.amount_cents-COALESCE(f.amount_cents,0)<=?
              AND (r.customer_id IS NULL OR r.customer_id=?)
              AND (r.project_id IS NULL OR r.project_id=?)
              AND (r.book_id IS NULL OR b.id IS NOT NULL
                AND (b.customer_id IS NULL OR b.customer_id=?)
                AND (b.project_id IS NULL OR b.project_id=?)
                AND (b.project_id IS NULL OR bp.id IS NOT NULL)
                AND NOT (b.project_id IS NULL AND b.customer_id IS NULL AND r.customer_id IS NULL)
                AND (b.commission_id IS NULL
                  OR (?::bigint IS NOT NULL AND b.commission_id=?::bigint)
                  OR (?::bigint IS NULL AND NOT EXISTS(SELECT 1 FROM fr_eng_project occupied
                    WHERE occupied.company_id=r.company_id AND occupied.source_commission_id=b.commission_id)))
                AND NOT EXISTS(SELECT 1 FROM fr_fin_receipt used
                  WHERE used.company_id=r.company_id AND used.book_id=r.book_id
                    AND used.source_ref ~ '^sale-allocation:[0-9]+:[0-9]+:[0-9]+$'
                    AND split_part(used.source_ref,':',2)<>?))
            ORDER BY r.received_date DESC NULLS LAST,r.id::text DESC
            """,post.orgId(),project==null?null:project.get("name"),stage.get("customer_name"),
                post.orgId(),remaining,customerId,projectId,customerId,projectId,
                projectId,commissionId,projectId,Long.toString(contractId));
        return allocationCandidates(candidates,candidates.isEmpty()?"没有符合当前合同归属的未分配手工收款，请核对来源客户、工程及原始账本。":"",false,remaining);
    }
    private static Map<String,Object> allocationCandidates(java.util.List<Map<String,Object>> items,String hint,
                                                            boolean blocked,Long remaining){
        Map<String,Object> result=new java.util.LinkedHashMap<>();
        result.put("items",items);result.put("hint",hint);result.put("blocked",blocked);
        if(remaining!=null)result.put("remainingCents",remaining);
        return result;
    }
    /** 前期已到账定金认领到一期；只新增关联，不再创建实收。 */
    public void allocateReceipt(PostSnapshot post,long stageId,long receiptId,String key){
        txTemplate.executeWithoutResult(status->{
            keyGuard(post,key);var input=Map.of("stageId",stageId,"receiptId",receiptId);
            if(commands.replayed(post,key,input).isPresent())return;
            var peek=stages.selectById(stageId);if(peek==null||peek.getCompanyId()!=post.orgId())throw exception(REFERENCE_INVALID);
            var c=contracts.lockById(peek.getContractId());requireSIGNED(c);var stage=stages.lockById(stageId);
            // Recheck after the contract lock: a concurrent plan replacement may retire this node.
            if(c.getCompanyId()!=post.orgId() || stage==null || stage.getCompanyId()!=post.orgId()
                    || !java.util.Objects.equals(stage.getContractId(),c.getId()) || Boolean.TRUE.equals(stage.getDeleted()))throw exception(REFERENCE_INVALID);
            // Book linking locks the book before its receipts. Read the stable identity first,
            // then use the same order so allocation cannot race a whole-book project link.
            var receiptScope=jdbcTemplate.queryForList("SELECT book_id FROM fr_fin_receipt WHERE id=? AND company_id=?",receiptId,post.orgId());
            if(receiptScope.isEmpty())throw exception(REFERENCE_INVALID);
            Long bookId=(Long)receiptScope.get(0).get("book_id");
            Map<String,Object> book=null;
            if(bookId!=null){
                var books=jdbcTemplate.queryForList("SELECT * FROM fr_fin_book WHERE id=? AND company_id=? FOR UPDATE",bookId,post.orgId());
                if(books.isEmpty())throw exception(REFERENCE_INVALID);
                book=books.get(0);
            }
            var rows=jdbcTemplate.queryForList("SELECT * FROM fr_fin_receipt WHERE id=? AND company_id=? FOR UPDATE",receiptId,post.orgId());
            if(rows.isEmpty())throw exception(REFERENCE_INVALID);var r=rows.get(0);
            if(!java.util.Objects.equals(bookId,r.get("book_id")))throw exception(REFERENCE_INVALID);
            if(!"manual".equals(r.get("source_type"))||!"已登记".equals(r.get("status"))||r.get("source_ref")!=null)throw exception(REFERENCE_INVALID);
            if(r.get("customer_id")!=null && ((Number)r.get("customer_id")).longValue()!=c.getCustomerId())throw exception(REFERENCE_INVALID);
            Long projectId=requireReceiptAllocationScope(post,c,r,book);
            long gross=((Number)r.get("amount_cents")).longValue();
            long refunded=jdbcTemplate.queryForObject("SELECT COALESCE(sum(amount_cents),0) FROM fr_fin_refund WHERE receipt_id=? AND company_id=? AND status='已核实' AND replaced_by_id IS NULL AND NOT deleted",Long.class,receiptId,post.orgId());
            if(gross-refunded<=0 || gross-refunded>stage.getAmountCents()-stageCollectedInTx(stageId,post.orgId()))throw exception(STAGE_AMOUNT_EXCEED);
            if(jdbcTemplate.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE receipt_id=?",Long.class,receiptId)>0)throw exception(STAGE_ALREADY_PAID);
            stageReceipts.insert(new SaleStageReceiptDO().setCompanyId(post.orgId()).setContractId(c.getId()).setStageId(stageId).setReceiptId(receiptId).setAmountCents(gross));
            jdbcTemplate.update("UPDATE fr_fin_receipt SET customer_id=?,project_id=?,source_type='business',source_ref=? WHERE id=? AND company_id=?",c.getCustomerId(),projectId,"sale-allocation:"+c.getId()+":"+stageId+":"+receiptId,receiptId,post.orgId());
            long net=stageCollectedInTx(stageId,post.orgId());
            jdbcTemplate.update("UPDATE fr_sale_payment_stage SET status=? WHERE id=?", "SETTLED".equals(stage.getStatus())||net>=stage.getAmountCents()?"SETTLED":"OPEN",stageId);
            commands.record(post,"sale-receipt-allocation",receiptId,1,"sale-receipt-allocation",input,key);
        });
    }

    /** Customer identity alone cannot move an existing project/book receipt to another contract. */
    private Long requireReceiptAllocationScope(PostSnapshot post,SaleContractDO contract,
                                                Map<String,Object> receipt,Map<String,Object> book){
        var projects=jdbcTemplate.queryForList("SELECT id,customer_id,source_commission_id FROM fr_eng_project WHERE company_id=? AND sale_contract_id=?",post.orgId(),contract.getId());
        if(projects.size()>1)throw exception(REFERENCE_INVALID);
        var project=projects.isEmpty()?null:projects.get(0);
        Long projectId=project==null?null:(Long)project.get("id");
        if(project!=null && project.get("customer_id")!=null
                && !java.util.Objects.equals(project.get("customer_id"),contract.getCustomerId()))throw exception(REFERENCE_INVALID);
        if(receipt.get("project_id")!=null && !java.util.Objects.equals(receipt.get("project_id"),projectId))throw exception(REFERENCE_INVALID);
        if(book==null)return projectId;
        if(book.get("customer_id")!=null && !java.util.Objects.equals(book.get("customer_id"),contract.getCustomerId()))throw exception(REFERENCE_INVALID);
        if(book.get("project_id")!=null && !java.util.Objects.equals(book.get("project_id"),projectId))throw exception(REFERENCE_INVALID);
        if(book.get("commission_id")!=null){
            boolean matchingCommission=Boolean.TRUE.equals(jdbcTemplate.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_commission c WHERE c.id=? AND c.company_id=? AND c.customer_id=?
                  AND NOT EXISTS(SELECT 1 FROM fr_eng_project p WHERE p.company_id=c.company_id
                    AND p.source_commission_id=c.id AND p.sale_contract_id IS DISTINCT FROM ?))
                """,Boolean.class,book.get("commission_id"),post.orgId(),contract.getCustomerId(),contract.getId()));
            if(!matchingCommission || project!=null && !java.util.Objects.equals(book.get("commission_id"),project.get("source_commission_id")))throw exception(REFERENCE_INVALID);
        }
        // A legacy book may have no customer/project metadata but already contain allocated cash.
        if(Boolean.TRUE.equals(jdbcTemplate.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM fr_fin_receipt r JOIN fr_sale_stage_receipt s
              ON s.receipt_id=r.id AND s.company_id=r.company_id
              WHERE r.company_id=? AND r.book_id=? AND s.contract_id<>?)
            """,Boolean.class,post.orgId(),book.get("id"),contract.getId())))throw exception(REFERENCE_INVALID);
        return projectId;
    }

    public java.util.List<Map<String,Object>> contractCollectionDeclarations(PostSnapshot post, long contractId) {
        return jdbcTemplate.queryForList("""
            SELECT d.id::text,d.stage_id::text,d.amount_cents,d.received_date,d.transaction_no,d.method,d.account_name,d.status,d.return_reason
            FROM fr_sale_collection_declaration d
            JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id
            WHERE d.company_id=? AND s.contract_id=? AND d.applicant_user_id=?
              AND d.status IN ('PENDING','RETURNED') AND NOT (%s) ORDER BY d.id DESC
            """.formatted(ENGINEERING_DECLARATION),post.orgId(),contractId,post.userId());
    }
    private static final String ENGINEERING_DECLARATION = """
        EXISTS (SELECT 1 FROM pf_command_event e WHERE e.domain='franchise' AND e.aggregate_type='fr-eng-project'
          AND e.command='eng-collection-declare' AND e.org_id=d.company_id AND e.aggregate_id=d.id)
        """;

    public java.util.List<Map<String,Object>> collectionDeclarations(PostSnapshot post) {
        return jdbcTemplate.queryForList("""
            SELECT d.id::text,d.stage_id::text,d.amount_cents,d.received_date,d.transaction_no,d.status,d.return_reason,
              d.account_name,d.method,d.voucher_file_id::text,s.contract_id::text,s.stage,c.customer_id::text,customer.name AS customer_name,
              c.status='VOIDED' AS contract_voided,
              original_project.id::text AS project_id, original_project.name AS project_name,
              evidence.engineering AS requires_method_confirmation
            FROM fr_sale_collection_declaration d
            JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id
            JOIN fr_sale_contract c ON c.id=s.contract_id AND c.company_id=s.company_id
            LEFT JOIN fr_customer customer ON customer.id=c.customer_id AND customer.company_id=c.company_id
            %s
            WHERE d.company_id=? AND d.status='PENDING' ORDER BY d.received_date,d.id
            """.formatted(EngineeringDeclarationSource.ORIGINAL_PROJECT),post.orgId());
    }
    public void returnDeclaration(PostSnapshot post,long id,String reason,String key){
        if(!java.util.Set.of("finance","finance-lead").contains(post.roleCode()) || reason==null||reason.isBlank()||reason.length()>500)throw exception(REFERENCE_INVALID);
        txTemplate.executeWithoutResult(status->{keyGuard(post,key);var input=Map.of("id",id,"reason",reason);if(commands.replayed(post,key,input).isPresent())return;
            int updated=jdbcTemplate.update("UPDATE fr_sale_collection_declaration SET status='RETURNED',return_reason=? WHERE id=? AND company_id=? AND status='PENDING'",reason,id,post.orgId());
            if(updated!=1)throw exception(REFERENCE_INVALID);
            commands.record(post,"sale-collection-declaration",id,2,"sale-collection-return",input,key);
        });
    }
    public Map<String,Object> confirmDeclaration(PostSnapshot post,long id,String key) {
        return confirmDeclaration(post, id, null, key);
    }

    public Map<String,Object> confirmDeclaration(PostSnapshot post,long id,DeclarationConfirmation confirmation,String key) {
        if(!java.util.Set.of("finance","finance-lead").contains(post.roleCode()))throw exception(REFERENCE_INVALID);
        String token = collectionToken(key);
        return txTemplate.execute(status -> {
            // Match collect's key lock before locking the declaration; one key cannot confirm two original claims.
            jdbcTemplate.queryForMap("SELECT pg_advisory_xact_lock(?)",
                    FranchiseCommandKeys.lockKey(new FranchiseCommandKeys.PostKeyScope("franchise",post.userId()),token));
            var rows=jdbcTemplate.queryForList("""
                SELECT d.*, original_project.id AS project_id, evidence.engineering AS requires_method_confirmation,
                       c.status='VOIDED' AS contract_voided
                FROM fr_sale_collection_declaration d
                LEFT JOIN fr_sale_payment_stage s ON s.company_id=d.company_id AND s.id=d.stage_id
                LEFT JOIN fr_sale_contract c ON c.company_id=s.company_id AND c.id=s.contract_id
                %s
                WHERE d.id=? AND d.company_id=? FOR UPDATE OF d
                """.formatted(EngineeringDeclarationSource.ORIGINAL_PROJECT),id,post.orgId());
            if(rows.isEmpty())throw exception(REFERENCE_INVALID);var d=rows.get(0);
            boolean confirmed = "CONFIRMED".equals(d.get("status"));
            if(!confirmed && !"PENDING".equals(d.get("status")))throw exception(REFERENCE_INVALID);
            // Preserve a previously confirmed receipt and its replay. Never credit an orphaned pending claim.
            if (!confirmed && Boolean.TRUE.equals(d.get("contract_voided"))) throw exception(DECLARATION_VOIDED_CONTRACT);
            String account = confirmation != null && confirmation.accountName() != null ? confirmation.accountName().trim() : (String)d.get("account_name");
            String method = confirmation != null && confirmation.method() != null ? confirmation.method().trim() : (String)d.get("method");
            long stageId = ((Number)d.get("stage_id")).longValue();
            var input = new CollectCommand(((Number)d.get("amount_cents")).longValue(),method,(String)d.get("transaction_no"),
                    ((java.sql.Date)d.get("received_date")).toLocalDate(),(Long)d.get("voucher_file_id"),account);
            if (confirmed) {
                // Upgrade compatibility is read-only and bound to this declaration's recorded receipt.
                var prior = commands.replayed(post, token, collectionPayload(stageId,input,id), collectionPayload(stageId,input,null));
                if (!java.util.Objects.equals(account,d.get("account_name")) || !java.util.Objects.equals(method,d.get("method"))
                        || d.get("receipt_id") == null || prior.isPresent() && (!"sale-stage-collect".equals(prior.get().getCommand())
                        || !"fr-sale-stage".equals(prior.get().getAggregateType()) || !java.util.Objects.equals(prior.get().getAggregateId(),d.get("receipt_id")))) {
                    throw exception(IDEMPOTENCY_KEY_REUSED);
                }
                return Map.of("receiptId",d.get("receipt_id"),"replayed",true);
            }
            if (account == null || account.isBlank() || account.length() > 100
                    || (Boolean.TRUE.equals(d.get("requires_method_confirmation")) && (confirmation == null || confirmation.method() == null))
                    || !java.util.Set.of("bank","cash","other").contains(nullSafe(method))) {
                throw PaymentPlanRules.invalid("请填写实际收款账户并选择收款方式");
            }
            Long projectId=(Long)d.get("project_id");
            if (Boolean.TRUE.equals(d.get("requires_method_confirmation")) && projectId==null) {
                throw PaymentPlanRules.invalid("工程申报来源与原期次不一致，请先核对原单");
            }
            var result=collect(post,stageId,input,key,id,projectId);
            jdbcTemplate.update("UPDATE fr_sale_collection_declaration SET status='CONFIRMED',receipt_id=?,account_name=?,method=? WHERE id=? AND company_id=?",
                    result.get("receiptId"),account,method,id,post.orgId());
            return result;
        });
    }

    public long stageCollected(PostSnapshot post, long stageId) {
        var stage = stages.selectById(stageId);
        if (stage == null || stage.getCompanyId() != post.orgId()) throw exception(REFERENCE_INVALID);
        return stageCollectedInTx(stageId,post.orgId());
    }

    private long stageCollectedInTx(long stageId,long companyId) {
        return jdbcTemplate.queryForObject("SELECT COALESCE((SELECT collected FROM ("
                + cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.STAGE_NET
                + ") amounts WHERE stage_id=? AND company_id=?),0)",Long.class,stageId,companyId);
    }

    @Transactional(rollbackFor = Exception.class)
    public java.util.List<Map<String, Object>> stageSummary(PostSnapshot post, long contractId) {
        // R1 P2：合同行锁（FOR UPDATE）持有至事务结束——读取期次与分笔之间到达的 collect 会等待本锁，
        // 消除「旧状态配新累计」的撕裂读
        var contract = lockContract(post, contractId);
        LocalDate today = LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        boolean active = STATUS_SIGNED.equals(contract.getStatus())
                && contract.getSignedDate() != null && !contract.getSignedDate().isAfter(today);
        var agreed = stages.selectByContract(contractId).stream()
                .filter(stage -> !Boolean.TRUE.equals(stage.getDeleted())).toList();
        if (agreed.stream().anyMatch(stage -> stage.getCompanyId() != post.orgId())) {
            throw exception(REFERENCE_INVALID);
        }
        // 在一个快照内分别算登记金额和截止日已核实金额。历史错绑分笔只参与原期次的登记净额。
        var balances = new java.util.HashMap<Long, Map<String, Object>>();
        for (var row : jdbcTemplate.queryForList("""
                WITH cfg AS (SELECT ?::bigint org, ?::bigint contract_id, ?::date today),
                scoped_stages AS (
                    SELECT s.id,s.company_id,s.contract_id FROM cfg d JOIN fr_sale_payment_stage s
                      ON s.company_id=d.org AND s.contract_id=d.contract_id AND NOT s.deleted
                ), stage_links AS MATERIALIZED (
                    SELECT a.* FROM scoped_stages s JOIN fr_sale_stage_receipt a
                      ON a.company_id=s.company_id AND a.stage_id=s.id
                ), refunds AS (
                    SELECT g.company_id,g.receipt_id,SUM(g.amount_cents)::bigint refunded
                    FROM stage_links a JOIN fr_fin_refund g
                      ON g.company_id=a.company_id AND g.receipt_id=a.receipt_id
                    WHERE g.status='已核实' AND g.replaced_by_id IS NULL AND NOT g.deleted
                    GROUP BY g.company_id,g.receipt_id
                ), eligible_stage_links AS (
                    SELECT a.* FROM cfg d JOIN stage_links a ON a.contract_id=d.contract_id WHERE ?
                ), cash AS (
                """ + ContractCashSql.ELIGIBLE_STAGE_NET_AT_CUTOFF + """
                )
                SELECT s.id stage_id,
                       COALESCE(SUM(a.amount_cents) FILTER (WHERE a.contract_id=s.contract_id),0)::bigint gross,
                       COALESCE(SUM(f.refunded) FILTER (WHERE a.contract_id=s.contract_id),0)::bigint refunded,
                       COALESCE(SUM(a.amount_cents-COALESCE(f.refunded,0)),0)::bigint collected,
                       COALESCE(v.gross,0) verified_gross, COALESCE(v.refunded,0) verified_refunded,
                       COALESCE(v.collected,0) verified_collected
                FROM scoped_stages s
                LEFT JOIN stage_links a ON a.company_id=s.company_id AND a.stage_id=s.id
                LEFT JOIN refunds f ON f.company_id=a.company_id AND f.receipt_id=a.receipt_id
                LEFT JOIN cash v ON v.company_id=s.company_id AND v.contract_id=s.contract_id AND v.stage_id=s.id
                GROUP BY s.id,s.contract_id,v.gross,v.refunded,v.collected
                """, post.orgId(), contractId, today, active)) {
            balances.put(((Number) row.get("stage_id")).longValue(), row);
        }
        java.util.List<Map<String, Object>> rows = new java.util.ArrayList<>();
        for (SalePaymentStageDO stage : agreed) {
            // R2 P2-4：四列对账——gross 毛额（Σ全部分笔）/ refunded 退款（已核实）/ net 净额 / 剩余按净额
            var amounts = balances.get(stage.getId());
            long gross = amounts == null ? 0 : ((Number) amounts.get("gross")).longValue();
            long refunded = amounts == null ? 0 : ((Number) amounts.get("refunded")).longValue();
            long collected = amounts == null ? 0 : ((Number) amounts.get("collected")).longValue();
            Map<String, Object> row = new java.util.LinkedHashMap<String, Object>();
            row.put("stageId", stage.getId());
            row.put("dueDate",stage.getDueDate());
            row.put("stage", stage.getStage());
            row.put("label", displayLabel(stage));
            row.put("sequence", stage.getSequence());
            row.put("ratioBps", stage.getRatioBps());
            row.put("trigger", stage.getTriggerType());
            row.put("afterDelivery", Boolean.TRUE.equals(stage.getAfterDelivery()));
            row.put("nodeIndex", stage.getTriggerNodeIndex());
            row.put("planVersion", stage.getPlanVersion());
            row.put("amountCents", stage.getAmountCents());
            row.put("collectedCents", collected);
            row.put("grossCents", gross);
            row.put("refundedCents", refunded); // M09-T03：真实退款（已核实）——毛额/退款/净额可对账
            row.put("balanceCents", Math.max(0, stage.getAmountCents() - collected));
            // Other callers use balanceCents/collectedCents for receiving work and
            // workflow gates. Never let a dated report value replace those live facts.
            if (active && amounts != null) {
                long known = ((Number)amounts.get("verified_collected")).longValue();
                row.put("verifiedAsOf",today.toString());
                row.put("verifiedGrossCents",amounts.get("verified_gross"));
                row.put("verifiedRefundedCents",amounts.get("verified_refunded"));
                row.put("verifiedCollectedCents",known);
                row.put("verifiedBalanceCents",Math.max(0,stage.getAmountCents()-known));
            }
            row.put("status", stage.getStatus());
            rows.add(row);
        }
        return rows;
    }

    /** 三期显示文案（存量两期值保留兼容文案） */
    private static String stageLabel(String stage) {
        return switch (stage) {
            case SalePaymentStageDO.STAGE_SIGN_AFTER -> "签约后";
            case SalePaymentStageDO.STAGE_BASE_DONE -> "基础完成后";
            case SalePaymentStageDO.STAGE_CAP_DONE -> "封顶后";
            case SalePaymentStageDO.STAGE_FIRST -> "首款";
            case SalePaymentStageDO.STAGE_TAIL -> "尾款";
            default -> stage;
        };
    }

    static String displayLabel(SalePaymentStageDO stage) {
        return displayLabel(stage.getStage(), stage.getLabel());
    }

    public static String displayLabel(String stage, String label) {
        return label == null || label.isBlank() ? stageLabel(stage) : label;
    }

    private long fingerprintOf(CollectCommand cmd) {
        String canonical = nullSafe(cmd.method()) + "|" + nullSafe(cmd.transactionNo()) + "|"
                + (cmd.receivedDate() == null ? "" : cmd.receivedDate().toString());
        return cn.hutool.crypto.digest.DigestUtil.sha256Hex(canonical).hashCode();
    }

    private String customerName(SaleContractDO contract) {
        var rows = jdbcTemplate.queryForList(
                "SELECT name FROM fr_customer WHERE id=?", contract.getCustomerId());
        return rows.isEmpty() ? ("客户#" + contract.getCustomerId()) : String.valueOf(rows.get(0).get("name"));
    }

    private void validateAsset(PostSnapshot post, Long assetId) {
        if (assetId == null) {
            return;
        }
        try {
            long serviceAccount = serviceAccounts.requireServiceAccount(post.orgId());
            var actor = new AssetAccessPort.Actor(post.orgId(), serviceAccount, post.userId(), post.postId());
            if (!assets.validateReference(actor, assetId, java.util.Set.of("CONTRACT_ATTACHMENT"))) {
                throw exception(cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.REFERENCE_INVALID);
            }
        } catch (ServiceAccountInactiveException e) {
            throw exception(STAGE_ALREADY_PAID); // 不可达路径：服务账号停用在建合同时无意义——防御
        }
    }

    private SaleContractDO lockContract(PostSnapshot post, long contractId) {
        SaleContractDO contract = contracts.lockById(contractId);
        if (contract == null || contract.getCompanyId() != post.orgId()) {
            throw exception(cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.REFERENCE_INVALID);
        }
        return contract;
    }

    private void RevisionsUpdate(SaleContractDO contract) {
        // 乐观推进：锁内 revision 校验已在 sign/void 完成，这里仅落库
        contracts.updateById(new SaleContractDO().setId(contract.getId())
                .setStatus(contract.getStatus()).setSignedDate(contract.getSignedDate())
                .setAssetId(contract.getAssetId())
                .setRevision(contract.getRevision() + 1)
                .setUpdateTime(java.time.OffsetDateTime.now()));
        contract.setRevision(contract.getRevision() + 1);
    }

    private LinkedHashMap<String, Object> baseInput(String operation, long customerId, Object cmd) {
        var input = new LinkedHashMap<String, Object>();
        input.put("operation", operation);
        input.put("customerId", customerId);
        input.put("cmd", cmd);
        return input;
    }

    /** sign/void 专用：指纹含 contractId 与 revision（S1-23——同客户异合同/同合同异版本的命令不得共享指纹） */
    private LinkedHashMap<String, Object> baseInput(String operation, long customerId, Object cmd,
                                                    long contractId, Long revision) {
        var input = baseInput(operation, customerId, cmd);
        input.put("contractId", contractId);
        input.put("revision", revision);
        return input;
    }

    private static String nullSafe(String value) {
        return value == null || value.isBlank() ? "" : value.trim();
    }
}
