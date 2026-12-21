package cn.iocoder.yudao.module.franchise.api;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import java.time.LocalDate;
import java.util.List;

/** Sales owns the proposal; an entrustment freezes this value without creating receivables. */
public interface CustomerPaymentPlanDraftPort {
    record Stage(String label, long amountCents, Integer ratioBps, LocalDate dueDate,
                 String trigger, Integer nodeIndex, int sequence,
                 @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
                 Long collectedCents,
                 @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
                 Boolean afterDelivery) {
        public Stage(String label, long amountCents, Integer ratioBps, LocalDate dueDate,
                     String trigger, Integer nodeIndex, int sequence, Long collectedCents) {
            this(label, amountCents, ratioBps, dueDate, trigger, nodeIndex, sequence, collectedCents, null);
        }
        public Stage(String label, long amountCents, Integer ratioBps, LocalDate dueDate,
                     String trigger, Integer nodeIndex, int sequence) {
            this(label, amountCents, ratioBps, dueDate, trigger, nodeIndex, sequence, null, null);
        }
    }
    record Snapshot(long customerId, long companyId, String source, long revision, long totalCents,
                    Long contractId, Integer contractPlanVersion, List<Stage> stages) {}
    /** Signed contract first, otherwise the latest proposal; null means no agreement recorded yet. */
    Snapshot snapshotForEntrust(PostSnapshot post, long customerId);
}
