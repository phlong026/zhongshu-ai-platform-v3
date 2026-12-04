package cn.iocoder.yudao.module.franchise.crm.workflow;

import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import com.fasterxml.jackson.core.type.TypeReference;
import org.springframework.jdbc.core.JdbcTemplate;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import static cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.*;

/** A version describes formal content. Retries and changes to visit dates or communication notes do not allocate one. */
final class CustomerWorkflowDocumentVersions {
    private CustomerWorkflowDocumentVersions() {}
    private static final TypeReference<Map<String,Object>> FIELDS=new TypeReference<>() {};
    private record Published(List<?> content,String label,boolean upstream) {}

    static void apply(JdbcTemplate jdbc, CustomerWorkflowReadService.WorkflowRow workflow, Step step,
                      CustomerWorkflowReadService.StepRow previous, Map<String,Object> fields, List<Attachment> files) {
        if (step != Step.HOUSE_SELECTION && step != Step.QUOTATION) return;
        if (step == Step.QUOTATION && fields.containsKey("quoteId")) return; // upstream quotation owns its version
        if (step == Step.HOUSE_SELECTION && "EXTERNAL_CUSTOM".equals(fields.get("selectionMode"))) return;
        var next = content(step, fields, files);
        String oldLabel = previous == null ? "" : Objects.toString(previous.fields().get("versionLabel"), "");
        String requested = Objects.toString(fields.get("versionLabel"), "");
        if (!requested.isBlank() && !requested.equals(oldLabel)) return; // explicit label on a legacy form
        if (next.isEmpty()) return;
        boolean previousOwn=previous!=null && !previous.fields().containsKey("quoteId")
                && !"EXTERNAL_CUSTOM".equals(previous.fields().get("selectionMode"));
        if (previousOwn && !oldLabel.isBlank() && next.equals(content(step,previous.fields(),previous.attachments()))) {
            fields.put("versionLabel",oldLabel);
            return;
        }
        // Only a completed step publishes a version. An atomic correction writes a normal COMPLETE
        // event, so a sequence of draft saves (or retries) cannot consume extra version numbers.
        List<Published> history=jdbc.query("""
                SELECT fields,attachments FROM fr_customer_workflow_event
                WHERE tenant_id=? AND company_id=? AND workflow_id=? AND step_code=? AND action='COMPLETE'
                ORDER BY revision
                """,(rs,n)->{
            var values=JsonUtils.parseObject(rs.getString("fields"),FIELDS);
            var attachments=JsonUtils.parseArray(rs.getString("attachments"),Attachment.class);
            return new Published(content(step,values,attachments),string(values,"versionLabel"),values.containsKey("quoteId"));
        },workflow.tenantId(),workflow.companyId(),workflow.id(),step.name());
        long highest=0, distinctPublications=0;
        Published latest=null;
        for (var published:history) {
            if(published.content().isEmpty()) continue;
            if(latest==null || !published.content().equals(latest.content())) distinctPublications++;
            if(!published.upstream() && published.label().matches("[Vv][1-9][0-9]{0,15}"))
                highest=Math.max(highest,Long.parseLong(published.label().substring(1)));
            latest=published;
        }
        if(latest==null) {
            fields.put("versionLabel",previousOwn && !oldLabel.isBlank()?oldLabel:"V1");
        } else if(next.equals(latest.content())) {
            fields.put("versionLabel",latest.label().isBlank()?"V"+Math.max(1,distinctPublications):latest.label());
        } else {
            fields.put("versionLabel","V"+(Math.max(highest,distinctPublications)+1));
        }
    }

    static List<?> content(Step step, Map<String,Object> fields, List<Attachment> files) {
        var ids = files.stream().map(Attachment::assetId).distinct().sorted().toList();
        if (step == Step.HOUSE_SELECTION) {
            if ("EXTERNAL_CUSTOM".equals(fields.get("selectionMode"))) return List.of();
            String reference = string(fields,"referenceCaseId");
            return reference.isEmpty() && ids.isEmpty() ? List.of() : List.of(reference,string(fields,"selectionResult"),ids);
        }
        String official = string(fields,"quoteFileAssetId");
        List<String> originals = CustomerWorkflowRules.usesLegacyQuoteAttachments(fields) ? ids : List.of();
        var amount = string(fields,"amountCents"); var scope = string(fields,"scope");
        if (amount.isEmpty() && scope.isEmpty() && official.isEmpty() && originals.isEmpty()
                && !fields.containsKey("designFileAssetId") && !fields.containsKey("quoteId")) return List.of();
        return List.of(amount,scope,string(fields,"quoteId"),string(fields,"designFileAssetId"),official,originals);
    }

    private static String string(Map<String,Object> fields, String key) {
        return Objects.toString(fields.get(key),"");
    }
}
