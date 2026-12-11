package cn.iocoder.yudao.module.franchise.api;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;

/**
 * 工程材料应付登记端口（阶段 2 / D-7①）：franchise-engineering 材料采购金额（terms）写通 finance 应付。
 * franchise-finance 以 EngineeringPayableAdapter 实现（复用 FinPaymentService.registerPayable 幂等先例，
 * **零新迁移**）；字段映射 supplier→recipient、basis→agreementRef、sourceRef 作幂等源。
 * 付款本体工程端不经手（finance 既有 FinPaymentService 办理）。
 */
public interface EngineeringPayablePort {

    /** @return 应付 id（重放返回既有） */
    long registerPayable(PostSnapshot post, PayableCommand command);

    /** 原供应事项无已核实付款时修订同一应付；全额退回不解锁，未融合实现必须拒绝。 */
    default void updateUnpaid(PostSnapshot post,long payableId,PayableCommand command,String idempotencyKey) {
        throw new UnsupportedOperationException("当前财务实现不支持未付款应付修订");
    }

    /** 同一项目费用下仅同步尚无有效付款的应付金额。已有付款不改财务原单。 */
    default void syncUnpaidExpenseAmount(PostSnapshot post, long projectId, long expenseId,
                                         long payableId, long amountCents, String idempotencyKey) {
        throw new UnsupportedOperationException("当前财务实现不支持工程费用应付修订");
    }

    /** 已挂应付但尚未付款时，修改原应付供应商及采购依据，不新建第二张应付。 */
    default void updateUnpaidExpenseTerms(PostSnapshot post,long projectId,long expenseId,long payableId,
                                           String supplier,String basis,long amountCents,String idempotencyKey) {
        throw new UnsupportedOperationException("当前财务实现不支持工程费用采购条款修订");
    }

    /** 取消已挂应付的工程费用时，先原子作废未付款应付；已有付款必须拒绝并走退款/冲销。 */
    default void voidUnpaidEngineeringExpensePayable(PostSnapshot post,long projectId,long expenseId,long payableId,
                                                      String reason,String idempotencyKey) {
        throw new UnsupportedOperationException("当前财务实现不支持工程费用应付关闭");
    }

    record PayableCommand(long sourceProjectId, String sourceRef, String supplier,
                          long amountCents, String basis) {
    }
}
