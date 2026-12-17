package cn.iocoder.yudao.module.franchise.api;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;

import java.time.LocalDate;

/**
 * M07-T06/I05：统一实收账端口——「同一甲方建房只对应一份合同与统一实收账；销售与工程是同一合同的
 * 办理视图，不得各收一遍」。franchise-sales 实现（统一合同期次的资金事实唯一在
 * fr_fin_receipt + fr_sale_stage_receipt），franchise-engineering 收款经此写通，不再自建财务收据镜像。
 * 工程侧留痕（fr_eng_collection 行）仅引用统一 receiptId，不参与余额累计（读侧同样经本端口）。
 */
public interface UnifiedStageAccountPort {

    String SIGNED_CONTRACT = "SELECT k.id FROM fr_sale_contract k WHERE NOT k.deleted AND k.status='SIGNED' ";
    String LATEST_CONTRACT = " ORDER BY k.id DESC LIMIT 1";
    String PROJECT_CONTRACT = "COALESCE(p.sale_contract_id,(" + SIGNED_CONTRACT
            + "AND k.company_id=p.company_id AND k.customer_id=p.customer_id" + LATEST_CONTRACT + "))";

    String STAGE_NET_SOURCE = """
        SELECT x.stage_id, x.company_id, SUM(x.amount_cents - COALESCE((
            SELECT SUM(g.amount_cents) FROM fr_fin_refund g
            WHERE g.receipt_id=x.receipt_id AND g.company_id=x.company_id AND g.status='已核实' AND g.replaced_by_id IS NULL AND NOT g.deleted
        ),0))::bigint AS collected
        FROM fr_sale_stage_receipt x
        """;
    String STAGE_NET_GROUP = " GROUP BY x.company_id,x.stage_id";
    // Keep this a compile-time constant: mapper annotations also embed it.
    String STAGE_NET = STAGE_NET_SOURCE + STAGE_NET_GROUP;
    /** The same registration guard formula, for readers with a one-row cfg(org). */
    String STAGE_NET_IN_SCOPE = STAGE_NET_SOURCE + " WHERE x.company_id=(SELECT org FROM cfg)" + STAGE_NET_GROUP;

    /** 客户当前活跃（SIGNED）统一合同编号；无则 null（工程收款将拒绝——I05 规则从严） */
    Long activeContractId(PostSnapshot post, long customerId);

    /** 工程锁后核验原合同、原客户及完整的有效期次，不把缺失依据当作无需收款。 */
    default boolean lockGatePlan(PostSnapshot post, Long customerId, long contractId, Integer expectedVersion) { return false; }

    /** 仅供只读入口提示；写入须在工程锁内重新调用 lockGatePlan。 */
    default boolean readGatePlan(PostSnapshot post, Long customerId, long contractId, Integer expectedVersion) { return false; }

    /** 期次累计实收（分；Σ 该期全部分笔 = 已收-退回的净口径由 sales 侧保证） */
    long stageCollectedCents(PostSnapshot post, long contractId, String stage);

    /** 当前合同约定和净实收，包含变更新增的尾款。 */
    default java.util.List<StageBalance> stageBalances(PostSnapshot post, long contractId) { return java.util.List.of(); }
    record StageBalance(String stage, long expectedCents, long collectedCents, LocalDate dueDate, Long stageId,
                        long refundedCents, String label, String trigger, Integer nodeIndex, Integer planVersion,
                        boolean afterDelivery) {
        public StageBalance(String stage, long expectedCents, long collectedCents, LocalDate dueDate, Long stageId,
                            long refundedCents, String label, String trigger, Integer nodeIndex, Integer planVersion) {
            this(stage, expectedCents, collectedCents, dueDate, stageId, refundedCents, label, trigger, nodeIndex, planVersion,
                    "ON_FINISH".equals(trigger));
        }

        public StageBalance(String stage,long expectedCents,long collectedCents,LocalDate dueDate,Long stageId,long refundedCents) {
            this(stage,expectedCents,collectedCents,dueDate,stageId,refundedCents,null,null,null,null);
        }
        public StageBalance(String stage, long expectedCents, long collectedCents, LocalDate dueDate, Long stageId) {
            this(stage, expectedCents, collectedCents, dueDate, stageId, 0);
        }
        public StageBalance(String stage, long expectedCents, long collectedCents, long refundedCents) {
            this(stage, expectedCents, collectedCents, null, null, refundedCents);
        }
        public StageBalance(String stage,long expectedCents,long collectedCents) {
            this(stage,expectedCents,collectedCents,null,null);
        }
    }

    /** 按期分笔收款（转调 sales 收款链：限额/幂等/审计/资金登记全在统一侧） */
    StageCollectResult collectStage(PostSnapshot post, long contractId, String stage, CollectInput input);

    record EngineeringReplacement(long originalId,long projectId,long stageId,long planVersion) {}

    record CollectInput(long amountCents, String method, String transactionNo,
                        LocalDate occurredAt, Long fileAssetId,String declarationKey,EngineeringReplacement replacement) {
        public CollectInput(long amountCents,String method,String transactionNo,LocalDate occurredAt,Long fileAssetId,String declarationKey) {
            this(amountCents,method,transactionNo,occurredAt,fileAssetId,declarationKey,null);
        }
        public CollectInput(long amountCents, String method, String transactionNo, LocalDate occurredAt, Long fileAssetId) {
            this(amountCents, method, transactionNo, occurredAt, fileAssetId, null);
        }
    }

    record StageCollectResult(long receiptId, long collectedCents, String stageStatus, boolean replayed, Long declarationId) {
        public StageCollectResult(long receiptId,long collectedCents,String stageStatus,boolean replayed) {
            this(receiptId,collectedCents,stageStatus,replayed,null);
        }
    }
}
