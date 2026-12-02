package cn.iocoder.yudao.module.franchise.commission;

import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.api.SaleContractQueryPort;
import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.Attachment;
import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.Step;
import com.fasterxml.jackson.core.type.TypeReference;
import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDate;
import java.util.*;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static cn.iocoder.yudao.module.franchise.commission.ExternalHandoverModel.*;

/** The business copy is an explicit display/file allowlist, separate from finance and the four external deliverables. */
final class ExternalHandoverMaterials {
    private static final TypeReference<Map<String,Object>> FIELDS = new TypeReference<>() {};
    private static final String SAVED_STEPS = """
            WITH latest AS (
              SELECT id FROM fr_customer_workflow WHERE tenant_id=? AND company_id=? AND customer_id=?
              ORDER BY created_at DESC,id DESC LIMIT 1
            )
            SELECT s.step_code,s.status,e.id AS event_id,e.revision AS event_revision,e.occurred_on,
                   e.fields,e.attachments,e.note FROM fr_customer_workflow_step s
            JOIN latest ON latest.id=s.workflow_id
            LEFT JOIN LATERAL (
              SELECT id,revision,occurred_on,fields,attachments,note FROM fr_customer_workflow_event e
              WHERE e.tenant_id=s.tenant_id AND e.company_id=s.company_id AND e.workflow_id=s.workflow_id
                AND e.step_code=s.step_code ORDER BY e.revision DESC LIMIT 1
            ) e ON TRUE
            WHERE s.tenant_id=? AND s.company_id=?
            """;
    private final JdbcTemplate jdbc;

    ExternalHandoverMaterials(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    BusinessMaterials read(long tenant, long company, long customer, ExternalCommissionModel.RequestVersion request,
                           SaleContractQueryPort.PaymentPlan contract) {
        var sections = new ArrayList<BusinessSection>();
        var registration = jdbc.queryForObject("""
                SELECT id,revision,summary,province,city,district,town,village,address_detail FROM fr_customer
                WHERE id=? AND company_id=?
                """, (rs,n) -> {
            var entries = new ArrayList<BusinessEntry>();
            add(entries,"客户需求",rs.getString("summary"));
            String address = Stream.of(rs.getString("province"), rs.getString("city"), rs.getString("district"),
                            rs.getString("town"), rs.getString("village"), rs.getString("address_detail"))
                    .filter(v -> v != null && !v.isBlank()).collect(Collectors.joining(" "));
            add(entries,"登记建房地址",address);
            return new BusinessSection("REGISTRATION","客户登记","RECORDED",rs.getString("id"),rs.getLong("revision"),null,entries,List.of());
        },customer,company);
        sections.add(registration);
        var saved = new EnumMap<Step,BusinessSection>(Step.class);
        jdbc.query(SAVED_STEPS, rs -> {
            Step step = Step.parse(rs.getString("step_code"));
            if (rs.getString("event_id")==null) return;
            Map<String,Object> fields = JsonUtils.parseObject(rs.getString("fields"),FIELDS);
            List<Attachment> files = JsonUtils.parseArray(rs.getString("attachments"),Attachment.class);
            saved.put(step,section(step,rs.getString("status"),rs.getString("event_id"),rs.getLong("event_revision"),
                    rs.getObject("occurred_on",LocalDate.class),fields,files,rs.getString("note")));
        },tenant,company,customer,tenant,company);
        // The request may deliberately reference an older checked site survey.
        var pinned = request == null ? null : request.data().measurementRef();
        if (pinned != null && pinned.fields()!=null && pinned.attachments()!=null && pinned.revision()!=null) {
            saved.put(Step.MEASUREMENT,section(Step.MEASUREMENT,"COMPLETED",pinned.eventId(),pinned.revision(),
                    pinned.occurredOn(),pinned.fields(),pinned.attachments(),pinned.note()));
        }
        for (Step step : Step.values()) {
            if (step.manual()) sections.add(saved.getOrDefault(step,new BusinessSection(step.name(),step.label,
                    "TODO",null,0,null,List.of(),List.of())));
        }
        if (request != null) {
            var entrusted = request.data();
            var requestEntries = new ArrayList<BusinessEntry>();
            add(requestEntries,"设计服务方",entrusted.providerName()); add(requestEntries,"委托编号",entrusted.providerReference());
            add(requestEntries,"委托需求",entrusted.text()); add(requestEntries,"委托范围",entrusted.scope());
            add(requestEntries,"委托面积（㎡）",entrusted.area()); add(requestEntries,"委托层数",entrusted.floors());
            var requestFiles = new LinkedHashMap<String,BusinessFile>();
            if (entrusted.attachments()!=null) {
                for (var original:entrusted.attachments()) file(requestFiles,original.assetId(),original.title(),"委托附件");
            }
            sections.add(new BusinessSection("ENTRUST","外部设计委托","RECORDED",Integer.toString(request.version()),
                    request.version(),entrusted.entrustedOn(),requestEntries,List.copyOf(requestFiles.values())));
        }
        if (contract != null) {
            var entries = new ArrayList<BusinessEntry>();
            add(entries,"合同金额",money(contract.totalCents()));
            add(entries,"付款计划版本",contract.version());
            var files = contract.assetId()==null ? List.<BusinessFile>of() : List.of(new BusinessFile(contract.assetId().toString(),"施工合同原件"));
            sections.add(new BusinessSection("CONTRACT","正式施工合同","COMPLETED",Long.toString(contract.contractId()),
                    contract.revision(),null,entries,files));
        }
        sections.addAll(jdbc.query("""
                SELECT id,step_code,note,attachments,(created_at AT TIME ZONE 'Asia/Shanghai')::date AS recorded_on
                FROM fr_customer_step_supplement
                WHERE tenant_id=? AND company_id=? AND customer_id=? AND step_code<>'START'
                ORDER BY created_at,id
                """, (rs,n) -> {
            var step = Step.parse(rs.getString("step_code"));
            var entries = new ArrayList<BusinessEntry>();
            add(entries,"补充说明",rs.getString("note"));
            var files = new LinkedHashMap<String,BusinessFile>();
            for (var original : JsonUtils.parseArray(rs.getString("attachments"),Attachment.class)) {
                file(files,original.assetId(),original.title(),"补充附件");
            }
            return new BusinessSection("SUPPLEMENT",step.label+" · 附加资料","RECORDED",rs.getString("id"),
                    1,rs.getObject("recorded_on",LocalDate.class),entries,List.copyOf(files.values()));
        },tenant,company,customer));
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(JsonUtils.toJsonString(sections).getBytes(StandardCharsets.UTF_8));
            return new BusinessMaterials(HexFormat.of().formatHex(digest),List.copyOf(sections));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    static BusinessSection section(Step step, String status, String event, long rev, LocalDate date,
                                           Map<String,Object> fields, List<Attachment> attachments, String note) {
        var entries = new ArrayList<BusinessEntry>();
        var files = new LinkedHashMap<String,BusinessFile>();
        if (step==Step.SITE_VISIT && "COMPLETED".equals(status) && fields.get("visitSkip") instanceof Map<?,?> skip) {
            add(entries,"跳过原因",skip.get("reason"));
            return new BusinessSection(step.name(),step.label,"SKIPPED",event,rev,null,entries,List.of());
        }
        // Completion is a historical fact. Older confirmed records may omit fields introduced later.
        if (!"COMPLETED".equals(status)) {
            return new BusinessSection(step.name(),step.label,"DRAFT",event,rev,null,List.of(),List.of());
        }
        switch (step) {
            case INVITATION -> {
                add(entries,"邀约方式",fields.get("contactMethod"));
                var result=fields.get("invitationResult");
                if (result!=null) add(entries,"邀约结果",switch(result.toString()) {
                    case "CONFIRMED" -> "客户已确认";
                    case "PENDING" -> "待客户确认";
                    case "DECLINED" -> "暂不进店";
                    default -> result;
                });
                add(entries,"约定到店",fields.get("appointmentAt"));
            }
            case INTRODUCTION -> {
                add(entries,"接待人",fields.get("receptionist")); add(entries,"建房需求",fields.get("requirements"));
                add(entries,"讲解反馈",fields.get("feedback"));
            }
            case HOUSE_SELECTION -> {
                add(entries,"定制方向",fields.get("customDirection")); add(entries,"参考户型",fields.get("referenceCaseName"));
                add(entries,"参考户型编号",fields.get("referenceCaseId")); add(entries,"选型结果",fields.get("selectionResult"));
                add(entries,"确认版本",fields.get("versionLabel"));
                if (Boolean.TRUE.equals(fields.get("confirmed"))) add(entries,"客户确认","已确认");
            }
            case SITE_VISIT -> {
                add(entries,"工地名称",fields.get("siteName")); add(entries,"工地地址",fields.get("address"));
                add(entries,"客户反馈",fields.get("feedback"));
            }
            case MEASUREMENT -> {
                add(entries,"实测地址",fields.get("address")); add(entries,"测量人",fields.get("measurer"));
                add(entries,"面宽（米）",fields.get("width")); add(entries,"进深（米）",fields.get("depth"));
                add(entries,"建筑面积（㎡）",fields.get("area")); add(entries,"层数",fields.get("floors"));
                add(entries,"朝向",fields.get("orientation")); add(entries,"现场高差",fields.get("siteElevationNote"));
                file(files,fields.get("designContractAssetId"),fields.get("designContractName"),"设计合同");
            }
            case QUOTATION -> {
                boolean linked = fields.get("quoteId")!=null && !fields.get("quoteId").toString().isBlank();
                add(entries,"报价来源",linked ? "系统正式报价" : "外部正式报价");
                add(entries,"报价原单编号",fields.get("quoteId")); add(entries,"报价金额",money(fields.get("amountCents")));
                add(entries,"报价范围",fields.get("scope")); add(entries,"报价版本",fields.get("versionLabel"));
                add(entries,"沟通结果",fields.get("result"));
                file(files,fields.get("designFileAssetId"),fields.get("designFileName"),"设计文件");
                file(files,fields.get("quoteFileAssetId"),fields.get("quoteFileName"),"正式报价文件");
            }
            default -> throw new IllegalArgumentException("Unexpected manual workflow step " + step);
        }
        add(entries,"办理说明",note);
        for (var attachment : attachments) file(files,attachment.assetId(),attachment.title(),step.label+"附件");
        return new BusinessSection(step.name(),step.label,status,event,rev,date,entries,List.copyOf(files.values()));
    }

    private static String money(Object cents) {
        return cents==null ? null : "¥" + new BigDecimal(cents.toString()).movePointLeft(2).toPlainString();
    }
    private static void file(Map<String,BusinessFile> target,Object id,Object title,String fallback) {
        if (id!=null && !id.toString().isBlank())
            target.putIfAbsent(id.toString(),new BusinessFile(id.toString(),title==null || title.toString().isBlank()?fallback:title.toString()));
    }
    private static void add(List<BusinessEntry> target,String label,Object value) {
        if (value!=null && !value.toString().isBlank()) target.add(new BusinessEntry(label,value.toString()));
    }
}
