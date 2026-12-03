package cn.iocoder.yudao.module.franchise.commission;

import cn.iocoder.yudao.module.franchise.api.CustomerPaymentPlanDraftPort.Snapshot;
import cn.iocoder.yudao.module.franchise.commission.ExternalHandoverModel.BusinessMaterials;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;

public final class DirectCustomerHandoverModel {
    private DirectCustomerHandoverModel() {}
    public record SourceFile(String assetId,String title,String stepCode,String versionLabel,String originStepCode,
                             String originSource,String originVersionLabel) {}
    public record MissingItem(String code,String stepCode,String message) {}
    public record Frozen(BusinessMaterials businessMaterials,List<SourceFile> designFiles,List<SourceFile> quoteFiles,Snapshot paymentPlan,
                         java.math.BigDecimal area,Integer floors) {}
    public record Submit(Long revision,String checkedMaterialsVersion,String managerUserId,String note) {}
    public record Decision(Long revision,int handoverVersion,boolean confirmed,String reason) {}
    public record Receiver(String userId,String name) {}
    public record InboxItem(String customerId,String customerName,int version) {}
    public record Packet(int version,String status,String managerUserId,String managerName,String note,String decisionNote,
                         OffsetDateTime createdAt,OffsetDateTime decidedAt,LocalDate submittedOn,List<SourceFile> designFiles,List<SourceFile> quoteFiles,
                         BusinessMaterials businessMaterials,Snapshot paymentPlan) {}
    public record View(String customerId,String customerName,String mode,String status,long revision,String projectId,
                       String legacyCommissionId,boolean canReplaceReceiver,boolean canSubmit,boolean canDecide,List<String> missing,
                       BusinessMaterials businessMaterials,List<SourceFile> designFiles,List<SourceFile> quoteFiles,
                       Snapshot paymentPlan,Packet currentPacket,List<Packet> packets,List<MissingItem> missingItems) {}
}
