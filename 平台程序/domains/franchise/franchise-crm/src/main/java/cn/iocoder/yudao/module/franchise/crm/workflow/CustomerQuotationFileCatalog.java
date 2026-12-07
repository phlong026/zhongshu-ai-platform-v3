package cn.iocoder.yudao.module.franchise.crm.workflow;

import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import com.fasterxml.jackson.core.type.TypeReference;
import org.springframework.jdbc.core.JdbcTemplate;
import java.util.*;

import static cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.*;

/** Source classifications come only from this customer's persisted records. Asset access is checked separately. */
final class CustomerQuotationFileCatalog {
    private static final List<String> DESIGN=List.of("designFile"), QUOTE=List.of("quoteFile"), EITHER=List.of("designFile","quoteFile");
    private static final TypeReference<Map<String,Object>> FIELDS=new TypeReference<>() {};
    private final Map<String,QuotationFileCandidate> choices=new LinkedHashMap<>();
    private final Set<String> restricted=new HashSet<>();
    private final Set<String> supplemental=new HashSet<>();
    private final Set<String> conflicting=new HashSet<>();
    private final Set<String> unconfirmed=new HashSet<>();

    static CustomerQuotationFileCatalog read(JdbcTemplate jdbc,long tenant,long company,long customer) {
        var catalog=new CustomerQuotationFileCatalog();
        jdbc.query("""
                SELECT e.step_code,e.action,e.id,e.fields,e.attachments,e.created_at
                FROM fr_customer_workflow_event e JOIN fr_customer_workflow w ON w.id=e.workflow_id
                    AND w.tenant_id=e.tenant_id AND w.company_id=e.company_id
                WHERE w.tenant_id=? AND w.company_id=? AND w.customer_id=? AND e.action IN ('SAVE','COMPLETE')
                    AND e.step_code IN ('HOUSE_SELECTION','MEASUREMENT','QUOTATION')
                UNION ALL
                SELECT step_code,'SUPPLEMENT',id,'{}'::jsonb,attachments,created_at
                FROM fr_customer_step_supplement WHERE tenant_id=? AND company_id=? AND customer_id=?
                ORDER BY created_at DESC,id DESC
                """,rs -> {
            String step=rs.getString("step_code"),action=rs.getString("action"),record=rs.getString("id");
            Map<String,Object> fields=JsonUtils.parseObject(rs.getString("fields"),FIELDS);
            var files=JsonUtils.parseArray(rs.getString("attachments"),Attachment.class);
            String version=Objects.toString(fields.get("versionLabel"),"");
            if ("SUPPLEMENT".equals(action)) {
                files.forEach(file -> catalog.supplemental.add(file.assetId()));
            } else if ("HOUSE_SELECTION".equals(step)) {
                if ("EXTERNAL_CUSTOM".equals(fields.get("selectionMode"))) {
                    files.forEach(file->catalog.restricted.add(file.assetId()));
                } else if ("COMPLETE".equals(action) && Boolean.TRUE.equals(fields.get("confirmed"))) {
                    catalog.addAll(files,step,"SCHEME_FILE",version,record,DESIGN);
                } else {
                    files.forEach(file->catalog.unconfirmed.add(file.assetId()));
                }
            } else if ("MEASUREMENT".equals(step)) {
                if(fields.get("designContractAssetId")!=null) catalog.restricted.add(fields.get("designContractAssetId").toString());
                catalog.addAll(files,step,"MEASUREMENT_FILE",version,record,EITHER);
            } else {
                catalog.addAll(files,step,"WORKFLOW_FILE",version,record,EITHER);
                if ("COMPLETE".equals(action)) {
                    catalog.fromSlot(fields,"designFile",step,"DESIGN_FILE",version,record,DESIGN);
                    catalog.fromSlot(fields,"quoteFile",step,"QUOTE_FILE",version,record,QUOTE);
                } else {
                    // A draft makes its upload reusable, but only publication fixes its role.
                    catalog.fromSlot(fields,"designFile",step,"WORKFLOW_FILE","",record,EITHER);
                    catalog.fromSlot(fields,"quoteFile",step,"WORKFLOW_FILE","",record,EITHER);
                }
            }
        },tenant,company,customer,tenant,company,customer);
        return catalog;
    }

    private void addAll(List<Attachment> files,String step,String source,String version,String record,List<String> roles) {
        for(var file:files) add(new QuotationFileCandidate(file.assetId(),file.title(),step,source,version,record,roles));
    }
    private void fromSlot(Map<String,Object> fields,String key,String step,String source,String version,String record,List<String> roles) {
        if(fields.get(key+"AssetId")==null) return;
        String id=fields.get(key+"AssetId").toString();
        if(fields.get(key+"Origin") instanceof Map<?,?> origin) {
            step=Objects.toString(origin.get("stepCode"),step); source=Objects.toString(origin.get("source"),source);
            version=Objects.toString(origin.get("versionLabel"),version); record=Objects.toString(origin.get("recordId"),record);
        }
        add(new QuotationFileCandidate(id,Objects.toString(fields.get(key+"Name"),""),step,source,version,record,roles));
    }
    private void add(QuotationFileCandidate next) {
        var prev=choices.get(next.assetId());
        if(prev==null || (prev.allowedSlots().size()>next.allowedSlots().size())
                || ("SCHEME_FILE".equals(next.source()) && "DESIGN_FILE".equals(prev.source()))) choices.put(next.assetId(),next);
        if(prev!=null && Collections.disjoint(prev.allowedSlots(),next.allowedSlots())) conflicting.add(next.assetId());
    }
    List<QuotationFileCandidate> candidates() {
        return choices.values().stream()
                .filter(f -> !supplemental.contains(f.assetId()) && !restricted.contains(f.assetId()) && !conflicting.contains(f.assetId()))
                .toList();
    }
    void rejectNewSupplementalQuoteAttachments(List<Attachment> previous, List<Attachment> submitted) {
        var existing = new HashSet<String>();
        previous.forEach(file -> existing.add(file.assetId()));
        for (var file : submitted) {
            if (supplemental.contains(file.assetId()) && !existing.contains(file.assetId()))
                throw CustomerWorkflowRules.invalid("补充资料不能用作正式报价文件");
        }
    }
    void classify(Map<String,Object> previous,Map<String,Object> fields) {
        var design=fields.get("designFileAssetId");
        if(design!=null && design.equals(fields.get("quoteFileAssetId"))
                && !(design.equals(previous.get("designFileAssetId")) && design.equals(previous.get("quoteFileAssetId"))))
            throw CustomerWorkflowRules.invalid("设计文件与正式报价文件必须分别指定");
        for(String slot:EITHER) {
            var id=fields.get(slot+"AssetId");
            if(id==null) continue;
            if(Objects.equals(id,previous.get(slot+"AssetId"))) {
                if(previous.get(slot+"Origin")!=null) fields.put(slot+"Origin",previous.get(slot+"Origin"));
                continue; // preserve existing assignments when updating another field
            }
            String file=id.toString();
            if (supplemental.contains(file)) throw CustomerWorkflowRules.invalid("补充资料不能用作正式设计或报价文件");
            var known=choices.get(file);
            if(restricted.contains(file)||conflicting.contains(file)||(known==null && unconfirmed.contains(file))
                    || (known!=null&&!known.allowedSlots().contains(slot)))
                throw CustomerWorkflowRules.invalid("该资料的原用途与所选文件类型不符");
            if(known!=null) {
                fields.put(slot+"Origin",Map.of("stepCode",known.stepCode(),"source",known.source(),
                        "versionLabel",known.versionLabel(),"recordId",known.recordId()));
                fields.put(slot+"Name",known.title());
            }
        }
    }
}
