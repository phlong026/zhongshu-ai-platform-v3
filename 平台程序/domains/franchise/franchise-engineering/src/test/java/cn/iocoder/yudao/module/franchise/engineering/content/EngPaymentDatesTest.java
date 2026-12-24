package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.StageBalance;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeDO;
import org.junit.jupiter.api.Test;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import static org.assertj.core.api.Assertions.*;

class EngPaymentDatesTest {
    private final LocalDate today=LocalDate.of(2026,11,25);
    @Test void aPlannedDateDoesNotPretendTheSpecifiedNodeHasCompleted() {
        var node=new FrEngPlanNodeDO().setNodeIndex(4).setStatus("PENDING").setEndDate(today.minusDays(10));
        var payment=balance("NODE_COMPLETED",4,null);
        assertThat(EngPaymentDates.due(payment,List.of(node),null)).isNull();
        assertThat(EngPaymentDates.waitingForWork(payment,List.of(node))).isTrue();
        node.setStatus("DONE").setCompletedAt(today);
        assertThat(EngPaymentDates.due(payment,List.of(node),null)).isEqualTo(today);
        assertThat(EngPaymentDates.waitingForWork(payment,List.of(node))).isFalse();
    }
    @Test void finishWaitsForAllActualCompletionDatesAndManualDoesNotUseStartDate() {
        var first=new FrEngPlanNodeDO().setNodeIndex(1).setMilestone("START").setStatus("DONE").setStartDate(today.minusDays(20)).setCompletedAt(today.minusDays(20));
        var last=new FrEngPlanNodeDO().setNodeIndex(2).setStatus("IN_PROGRESS").setEndDate(today.minusDays(1));
        assertThat(EngPaymentDates.due(balance("ON_FINISH",null,null),List.of(first,last),null)).isNull();
        last.setStatus("DONE").setCompletedAt(today);
        assertThat(EngPaymentDates.due(balance("ON_FINISH",null,null),List.of(first,last),null)).isEqualTo(today);
        assertThat(EngPaymentDates.due(balance("MANUAL",null,null),List.of(first,last),null)).isNull();
        assertThat(EngPaymentDates.due(balance("DATE",null,today.plusDays(30)),List.of(first,last),null)).isEqualTo(today.plusDays(30));
        assertThat(EngPaymentDates.beforeStart("MANUAL","STAGE_1")).isFalse();
        assertThat(EngPaymentDates.beforeStart("ON_SIGN","STAGE_1")).isTrue();
        assertThat(EngPaymentDates.beforeStart("BEFORE_START","STAGE_2")).isTrue();
    }
    @Test void onlyFormalDeliveryDatesAndTheAgreedDateCountForDeliveryTerms() {
        var last = new FrEngPlanNodeDO().setStatus("DONE").setCompletedAt(today.minusDays(2));
        var tail = deliveryTerm("ON_FINISH", null, 2);
        var delivery = new EngPaymentDates.FormalDelivery(today, 2);
        assertThat(EngPaymentDates.due(tail, List.of(last), null)).isNull();
        assertThat(EngPaymentDates.waitingForWork(tail, List.of(last))).isFalse();
        assertThat(EngPaymentDates.due(tail, List.of(last), delivery)).isEqualTo(today);
        assertThat(EngPaymentDates.due(tail, List.of(last), new EngPaymentDates.FormalDelivery(today, 1))).isNull();

        assertThat(EngPaymentDates.due(deliveryTerm("MANUAL", null, 2), List.of(last), delivery)).isNull();
        assertThat(EngPaymentDates.due(deliveryTerm("DATE", today.minusDays(3), 2), List.of(last), delivery)).isEqualTo(today);
        var later = deliveryTerm("DATE", today.plusDays(3), 2);
        var due = EngPaymentDates.due(later, List.of(last), delivery);
        assertThat(due).isEqualTo(today.plusDays(3));
        assertThat(EngPaymentDates.deliveryTermNotDue(later, due, today)).isTrue();
        assertThat(EngPaymentDates.deliveryTermNotDue(later, due, due)).isFalse();
    }

    @Test void legacyToppingUsesTheOnlyActualCompletionForEngineeringAndSales() {
        var planned=LocalDate.of(2026,12,24);
        var balance=balance("LEGACY_TOPPING",null,null);
        var term=new cn.iocoder.yudao.module.franchise.api.SalePaymentProjectDatesPort.Term(
                71L,"CAP_DONE","LEGACY_TOPPING",null,null,1,false);
        var roof=new FrEngPlanNodeDO().setMilestone("TOPPING").setStatus("DONE").setEndDate(planned);
        for(var actual:List.of(planned.minusDays(6),planned.plusDays(4))) {
            roof.setCompletedAt(actual);
            assertThat(EngPaymentDates.due(balance,List.of(roof),null)).isEqualTo(actual);
            assertThat(EngPaymentDates.dueForSales(term,List.of(roof),null)).isEqualTo(actual);
            assertThat(EngPaymentDates.waitingForWork(balance,List.of(roof))).isFalse();
        }
        var unfinished=new FrEngPlanNodeDO().setMilestone("TOPPING").setStatus("PENDING").setEndDate(planned);
        var missing=new FrEngPlanNodeDO().setMilestone("TOPPING").setStatus("DONE").setEndDate(planned);
        for(var ambiguous:List.of(List.of(unfinished),List.of(missing),List.of(roof,unfinished),List.of(roof,missing))) {
            assertThat(EngPaymentDates.due(balance,ambiguous,null)).isNull();
            assertThat(EngPaymentDates.dueForSales(term,ambiguous,null)).isNull();
            assertThat(EngPaymentDates.waitingForWork(balance,ambiguous)).isTrue();
        }
    }

    @Test void newRoofUsesFormalEventAndStartCannotBlockItsOwnOpening() {
        assertThat(EngPaymentDates.formalRoof(balance("ON_TOPPING",null,null))).isTrue();
        assertThat(EngPaymentDates.beforeStart("ON_START","STAGE_2")).isFalse();
        assertThat(EngPaymentDates.beforeStart("ON_SIGN","STAGE_1")).isTrue();
    }

    @Test void collectionDatesUseShanghaiCalendarWhenTheServerIsStillOnThePreviousDay() {
        Clock serverClock = Clock.fixed(Instant.parse("2026-11-26T16:30:00Z"), ZoneOffset.UTC);
        LocalDate shanghaiToday = LocalDate.of(2026, 11, 27);
        assertThat(LocalDate.now(serverClock)).isEqualTo(shanghaiToday.minusDays(1));
        assertThat(EngCollectionService.resolveCollectionDate(shanghaiToday, serverClock)).isEqualTo(shanghaiToday);
        assertThat(EngCollectionService.resolveCollectionDate(null, serverClock)).isEqualTo(shanghaiToday);
        assertThat(EngCollectionService.resolveCollectionDate(shanghaiToday.minusDays(1), serverClock))
                .isEqualTo(shanghaiToday.minusDays(1));
        assertThatThrownBy(() -> EngCollectionService.resolveCollectionDate(shanghaiToday.plusDays(1), serverClock))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class)
                .hasMessageContaining("收款日期不能晚于今天");
    }

    private StageBalance deliveryTerm(String trigger, LocalDate promisedDate, int version) {
        return new StageBalance("STAGE_8",100,0,promisedDate,8L,0,"交付尾款",trigger,null,version,true);
    }

    private StageBalance balance(String trigger,Integer index,LocalDate due) {
        return new StageBalance("STAGE_1",100,0,due,1L,0,"约定款",trigger,index,1,false);
    }
}
