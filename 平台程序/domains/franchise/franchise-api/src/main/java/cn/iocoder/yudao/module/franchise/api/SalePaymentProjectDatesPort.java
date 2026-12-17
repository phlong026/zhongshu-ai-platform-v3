package cn.iocoder.yudao.module.franchise.api;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

/** Engineering dates for payment terms on the contract's construction project. */
public interface SalePaymentProjectDatesPort {

    Map<Long, LocalDate> dueDates(long companyId, long contractId, List<Term> terms, LocalDate today);

    record Term(long stageId, String stage, String trigger, Integer nodeIndex, LocalDate dueDate,
                Integer planVersion, boolean afterDelivery) {
    }
}
