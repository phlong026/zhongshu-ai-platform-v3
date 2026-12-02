package cn.iocoder.yudao.module.franchise.commission;

import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.Attachment;
import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.Step;
import org.junit.jupiter.api.Test;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import static cn.iocoder.yudao.module.franchise.commission.ExternalHandoverModel.*;
import static org.assertj.core.api.Assertions.assertThat;

class ExternalHandoverMaterialsTest {
    private final LocalDate date=LocalDate.of(2026,8,12);
    private final Attachment original=new Attachment("123","客户确认文件");

    @Test void completedHistoricalQuoteKeepsItsActualFileWhenVersionLabelWasNeverRecorded() {
        var section=ExternalHandoverMaterials.section(Step.QUOTATION,"COMPLETED","951",4,date,
                Map.of("amountCents",130075,"scope","土建","result","接受报价","communicated",true),
                List.of(original),"");
        assertThat(section.status()).isEqualTo("COMPLETED");
        assertThat(section.recordId()).isEqualTo("951");
        assertThat(section.files()).containsExactly(new BusinessFile("123","客户确认文件"));
        assertThat(section.entries()).contains(new BusinessEntry("报价来源","外部正式报价"),new BusinessEntry("报价金额","¥1300.75"));
        assertThat(section.entries()).extracting(BusinessEntry::label).doesNotContain("报价版本");
    }

    @Test void skippedVisitCopiesTheDecisionWithoutPriorDraftOrItsFiles() {
        var section=ExternalHandoverMaterials.section(Step.SITE_VISIT,"COMPLETED","952",5,date,
                Map.of("siteName","旧草稿","visitSkip",Map.of("reason","客户不便到场")),List.of(original),"私有草稿备注");
        assertThat(section.status()).isEqualTo("SKIPPED");
        assertThat(section.entries()).containsExactly(new BusinessEntry("跳过原因","客户不便到场"));
        assertThat(section.files()).isEmpty();
        assertThat(section.occurredOn()).isNull();
    }

    @Test void unfinishedRecordDoesNotSendUnconfirmedFeedbackOrFiles() {
        var section=ExternalHandoverMaterials.section(Step.INTRODUCTION,"DRAFT","953",6,date,
                Map.of("requirements","待核实"),List.of(original),"待确认");
        assertThat(section.status()).isEqualTo("DRAFT");
        assertThat(section.occurredOn()).isNull();
        assertThat(section.entries()).isEmpty();
        assertThat(section.files()).isEmpty();
    }
}
