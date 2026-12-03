package cn.iocoder.yudao.module.franchise.commission;

import cn.hutool.crypto.digest.DigestUtil;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.api.*;
import cn.iocoder.yudao.module.franchise.crm.CustomerAccess;
import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.Attachment;
import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowRules;
import com.fasterxml.jackson.core.type.TypeReference;
import cn.iocoder.yudao.module.franchise.crm.dal.CustomerDO;
import cn.iocoder.yudao.module.franchise.org.*;
import cn.iocoder.yudao.module.platform.org.*;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.*;
import static cn.iocoder.yudao.module.franchise.commission.DirectCustomerHandoverModel.*;
import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.RESOURCE_FORBIDDEN;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;

/** Customer-owned delivery of verified design and quote originals, independent of any design commission. */
@Service
public class DirectCustomerHandoverService implements CustomerHandoverMaterialAccessPort {
    private static final String TABLE="fr_customer_engineering_handover";
    private static final String SCOPE=" WHERE tenant_id=? AND company_id=? AND customer_id=?";
    private static final String REPLACED_RECEIVER_NOTE="原工程接收人已失效，业务重新指定";
    private final JdbcTemplate jdbc;
    private final ExternalHandoverAccess access;
    private final ExternalHandoverService checks;
    private final ExternalHandoverMaterials materials;
    private final SaleContractQueryPort contracts;
    private final EngineeringPort engineering;
    private final FranchiseCommands commands;
    private final SystemDirectory directory;
    private final StaffPostService staff;

    public DirectCustomerHandoverService(JdbcTemplate jdbc,ExternalHandoverAccess access,ExternalHandoverService checks,
            SaleContractQueryPort contracts,EngineeringPort engineering,FranchiseCommands commands,SystemDirectory directory,StaffPostService staff) {
        this.jdbc=jdbc; this.access=access; this.checks=checks; this.contracts=contracts; this.engineering=engineering;
        this.commands=commands; this.directory=directory; this.staff=staff; this.materials=new ExternalHandoverMaterials(jdbc);
    }

    private record Row(long id,long revision,Long project,Packet packet,java.math.BigDecimal area,Integer floors) {}
    private record Mutation(String action,long customer,long post,Object input) {}
    private record Review(Frozen frozen,List<MissingItem> missingItems) {
        List<String> missing() { return missingItems.stream().map(MissingItem::message).toList(); }
    }
    private record Evidence(Map<String,Object> fields,List<Attachment> files) {}
    private static final TypeReference<Map<String,Object>> FIELDS = new TypeReference<>() {};

    @Transactional
    public View get(PostSnapshot actor,long customerId) {
        CustomerDO customer=customer(actor,customerId,false);
        var rows=rows(actor,customerId);
        Row current=rows.isEmpty()?null:rows.get(0);
        boolean sales=CustomerAccess.canRead(actor,customer);
        if (!sales && !engineeringCanRead(actor,customerId,current)) throw exception(RESOURCE_FORBIDDEN);
        var legacy=sales?legacyCommission(actor,customerId):null;
        String status=current==null?"READY":current.packet().status();
        boolean canReplaceReceiver=CustomerAccess.canWrite(actor,customer) && legacy==null && replaceable(actor,current);
        boolean writable=CustomerAccess.canWrite(actor,customer) && legacy==null
                && (Set.of("READY","RETURNED").contains(status) || canReplaceReceiver);
        Review review=writable?review(actor,customerId):null;
        var frozen=review==null?null:review.frozen();
        List<Packet> history=sales?rows.stream().map(Row::packet).toList():List.of(current.packet());
        return new View(Long.toString(customerId),customer.getName(),"DIRECT",status,current==null?0:current.revision(),
                current==null||current.project()==null?null:current.project().toString(),legacy==null?null:legacy.toString(),
                canReplaceReceiver,writable && review.missing().isEmpty(),canDecide(actor,current),
                review==null?List.of():review.missing(),frozen==null?null:frozen.businessMaterials(),
                frozen==null?List.of():frozen.designFiles(),frozen==null?List.of():frozen.quoteFiles(),
                frozen==null?null:frozen.paymentPlan(),current==null?null:current.packet(),history,review==null?List.of():review.missingItems());
    }

    @Transactional(readOnly=true)
    public List<Receiver> receivers(PostSnapshot actor,long id) {
        if (!CustomerAccess.canWrite(actor,customer(actor,id,false))) throw exception(RESOURCE_FORBIDDEN);
        var ids=List.of(FranchiseRoles.ENGINEER,FranchiseRoles.PROJECT_MANAGER).stream()
                .flatMap(role->staff.listActivePostsInOrg(actor.orgId(),role).stream()).map(p->p.getUserId())
                .filter(user->user!=actor.userId()).distinct().toList();
        if (ids.isEmpty()) return List.of();
        return directory.usersByIds(ids).stream().filter(SystemDirectory.UserBrief::active)
                .map(u->new Receiver(Long.toString(u.userId()),u.name())).toList();
    }

    @Transactional(readOnly=true)
    public List<InboxItem> inbox(PostSnapshot actor) {
        access.requireActiveStore(actor);
        if (!FranchiseRoles.has(actor,FranchiseRoles.ENGINEER)) throw exception(RESOURCE_FORBIDDEN);
        return jdbc.query("""
                SELECT h.customer_id,c.name,h.version FROM fr_customer_engineering_handover h
                  JOIN fr_customer c ON h.customer_id=c.id AND h.company_id=c.company_id
                WHERE h.tenant_id=? AND h.company_id=? AND h.manager_user_id=? AND h.status='PENDING'
                ORDER BY h.created_at DESC,h.id DESC
                """,(rs,i)->new InboxItem(rs.getString(1),rs.getString(2),rs.getInt(3)),tenant(),actor.orgId(),actor.userId());
    }

    @Transactional(rollbackFor=Exception.class)
    public View submit(PostSnapshot actor,long customerId,Submit input,String key) {
        if(input==null||input.revision()==null||input.revision()<0||input.checkedMaterialsVersion()==null||
                !input.checkedMaterialsVersion().matches("[0-9a-f]{64}")) throw invalid("请重新核对业务资料版本");
        long manager=positiveId(input.managerUserId());
        String note=text(input.note(),1000);
        var request=new Submit(input.revision(),input.checkedMaterialsVersion(),Long.toString(manager),note);
        // Staff departure takes exclusive user locks before transferring or revoking active duties.
        var employees=new TreeSet<Long>(List.of(actor.userId(),manager));
        pendingManagerBeforeLock(actor,customerId).ifPresent(employees::add);
        employees.forEach(this::lockEmployee);
        var customer=lock(actor,customerId,key);
        if (!CustomerAccess.canWrite(actor,customer)) throw exception(RESOURCE_FORBIDDEN);
        var mutation=new Mutation("submit",customerId,actor.postId(),request);
        if (commands.replayed(actor,key,mutation).isPresent()) return get(actor,customerId);
        var rows=rows(actor,customerId);
        var last=rows.isEmpty()?null:rows.get(0);
        if (input.revision()!=(last==null?0:last.revision())) throw conflict("移交已更新，请刷新后核对");
        boolean replacing=replaceable(actor,last);
        if ((last!=null&&!"RETURNED".equals(last.packet().status())&&!replacing)||legacyCommission(actor,customerId)!=null)
            throw conflict("已有工程移交，请查看当前版本");
        checks.requireManager(actor,manager);
        String managerName=directory.usersByIds(List.of(manager)).stream().filter(u->u.userId()==manager&&u.active())
                .map(SystemDirectory.UserBrief::name).filter(Objects::nonNull).findFirst().orElse("");
        var current=review(actor,customerId);
        if (!current.missing().isEmpty()) throw conflict(String.join("；",current.missing()));
        var frozen=current.frozen();
        if (!frozen.businessMaterials().versionToken().equals(input.checkedMaterialsVersion())) throw conflict("业务资料已更新，请重新核对");
        checks.requireBusinessEvidence(actor.orgId(),frozen.businessMaterials());
        var version=last==null?1:last.packet().version()+1;
        long revision=input.revision()+1;
        if (replacing) {
            int changed=jdbc.update("UPDATE "+TABLE+" SET status='RETURNED',revision=revision+1,decision_note=?,decided_by=?,decided_at=now()"
                    + " WHERE id=? AND revision=? AND status='PENDING'",REPLACED_RECEIVER_NOTE,actor.userId(),last.id(),last.revision());
            if (changed!=1) throw conflict("移交已更新，请刷新后核对");
            revision++;
        }
        jdbc.update("""
                INSERT INTO fr_customer_engineering_handover(id,tenant_id,company_id,customer_id,version,revision,status,
                        manager_user_id,manager_name,submitted_by,note,frozen) VALUES(?,?,?,?,?,?,'PENDING',?,?,?,?,CAST(? AS jsonb))
                """,IdWorker.getId(),tenant(),actor.orgId(),customerId,version,revision,manager,managerName,actor.userId(),note,JsonUtils.toJsonString(frozen));
        commands.record(actor,"fr-customer-engineering-handover",customerId,revision,"direct-handover-submit",mutation,key);
        return get(actor,customerId);
    }

    @Transactional(rollbackFor=Exception.class)
    public View decide(PostSnapshot actor,long customerId,Decision input,String key,boolean receive) {
        if(input==null||input.revision()==null||input.handoverVersion()<1) throw invalid("请核对当前移交版本");
        String note=text(input.reason(),500);
        if(receive&&!input.confirmed()||!receive&&note.isBlank()) throw invalid(receive?"请确认接收业务资料":"请填写退回原因");
        lockEmployee(actor.userId());
        var customer=lock(actor,customerId,key);
        var rows=rows(actor,customerId);
        var last=rows.isEmpty()?null:rows.get(0);
        if (!engineeringCanRead(actor,customerId,last)) throw exception(RESOURCE_FORBIDDEN);
        String action=receive?"receive":"return";
        var mutation=new Mutation(action,customerId,actor.postId(),new Decision(input.revision(),input.handoverVersion(),input.confirmed(),note));
        if(commands.replayed(actor,key,mutation).isPresent()) return get(actor,customerId);
        if(!canDecide(actor,last)||last.revision()!=input.revision()||last.packet().version()!=input.handoverVersion())
            throw conflict("当前移交状态或版本已变化");
        Long project=null;
        if(receive) {
            var p=last.packet();
            var expected=ExternalHandoverModel.ContractVersion.of(p.paymentPlan());
            checks.requireCurrentContract(actor,customerId,expected);
            checks.requireBusinessEvidence(actor.orgId(),p.businessMaterials());
            var docs=new LinkedHashMap<String,EngineeringPort.HandoverDocument>();
            for (var section:p.businessMaterials().sections()) for(var file:section.files()) {
                docs.putIfAbsent(file.assetId(),new EngineeringPort.HandoverDocument(file.title(),file.assetId(),"CUSTOMER_HANDOVER","V"+p.version()));
            }
            long source=rows.get(rows.size()-1).id();
            project=engineering.receiveFromCustomerHandover(actor,new EngineeringPort.HandoverProject(source,customerId,customer.getName(),
                    customer.getCity(),customer.getPhone(),last.area(),last.floors(),
                    Long.parseLong(p.managerUserId()),"V"+p.version(),
                    p.designFiles().get(0).assetId(),List.copyOf(docs.values()),p.note(),p.paymentPlan().contractId(),null));
            if(project==null||project<=0) throw conflict("工程建档未完成");
            checks.requireCurrentContract(actor,customerId,expected);
        }
        int changed=jdbc.update("UPDATE "+TABLE+" SET status=?,revision=revision+1,project_id=?,decision_note=?,decided_by=?,decided_at=now()"
                +" WHERE id=? AND revision=? AND status='PENDING'",receive?"ACCEPTED":"RETURNED",project,note,actor.userId(),last.id(),last.revision());
        if(changed!=1) throw conflict("移交已更新，请刷新后核对");
        commands.record(actor,"fr-customer-engineering-handover",customerId,last.revision()+1,"direct-handover-"+action,mutation,key);
        return get(actor,customerId);
    }

    @Override
    public void requireBusinessMaterial(PostSnapshot actor,long customerId,int version,String stepCode,long assetId) {
        var customer=customer(actor,customerId,false);
        var rows=rows(actor,customerId);
        if (rows.isEmpty()||assetId<=0) throw exception(RESOURCE_FORBIDDEN);
        var row=rows.stream().filter(r->r.packet().version()==version).findFirst().orElseThrow(()->exception(RESOURCE_FORBIDDEN));
        if (!CustomerAccess.canRead(actor,customer) && (row!=rows.get(0)||!engineeringCanRead(actor,customerId,row)))
            throw exception(RESOURCE_FORBIDDEN);
        access.requireFrozenSource(actor,customerId,null,row.packet().businessMaterials(),stepCode,assetId);
    }

    private Review review(PostSnapshot actor,long id) {
        var plan=checks.terms(actor,id,null);
        var directory=materials.read(tenant(),actor.orgId(),id,null,contracts.findPaymentPlan(actor,id));
        var evidence=new HashMap<String,Evidence>();
        var sections=directory.sections().stream().filter(s->"COMPLETED".equals(s.status())).toList();
        for (var section:sections) {
            if (!Set.of("HOUSE_SELECTION","QUOTATION","MEASUREMENT").contains(section.code())) continue;
            evidence.put(section.code(),jdbc.queryForObject("""
                    SELECT fields,attachments FROM fr_customer_workflow_event WHERE id=? AND tenant_id=? AND company_id=? AND step_code=?
                    """,(rs,n)->new Evidence(JsonUtils.parseObject(rs.getString(1),FIELDS),JsonUtils.parseArray(rs.getString(2),Attachment.class)),
                    Long.parseLong(section.recordId()),tenant(),actor.orgId(),section.code()));
        }
        var empty=new Evidence(Map.of(),List.of());
        var scheme=evidence.getOrDefault("HOUSE_SELECTION",empty);
        var quoted=evidence.getOrDefault("QUOTATION",empty);
        var survey=evidence.getOrDefault("MEASUREMENT",empty).fields();
        var area=survey.get("area")==null?null:new java.math.BigDecimal(survey.get("area").toString());
        var floors=survey.get("floors")==null?null:Integer.valueOf(survey.get("floors").toString());
        var delivery=CustomerWorkflowRules.deliveryFiles(scheme.fields(),scheme.files(),quoted.fields(),quoted.files());
        var designStep=quoted.fields().get("designFileAssetId")==null?"HOUSE_SELECTION":"QUOTATION";
        String designVersion=Objects.toString(("HOUSE_SELECTION".equals(designStep)?scheme:quoted).fields().get("versionLabel"),"");
        String quoteVersion=Objects.toString(quoted.fields().get("versionLabel"),"");
        var design=delivery.design().stream().map(f->sourceFile(f,designStep,designVersion,quoted.fields().get("designFileOrigin"))).toList();
        var quote=delivery.quote().stream().map(f->sourceFile(f,"QUOTATION",quoteVersion,quoted.fields().get("quoteFileOrigin"))).toList();
        var missing=new ArrayList<MissingItem>();
        if(design.isEmpty()) missing.add(new MissingItem("DESIGN_FILE","QUOTATION","请上传设计文件或指定已有方案"));
        if(quote.isEmpty()) missing.add(new MissingItem("QUOTE_FILE","QUOTATION","请指定独立的正式报价文件"));
        if(!Boolean.TRUE.equals(survey.get("checked")) || evidence.getOrDefault("MEASUREMENT",empty).files().isEmpty()
                || Objects.toString(survey.get("measurer"),"").isBlank()) {
            missing.add(new MissingItem("MEASUREMENT","MEASUREMENT","请完成现场测量，核对测量人、测量数据并上传测量原件"));
        }
        if(sections.stream().noneMatch(s->"CONTRACT".equals(s.code())&&!s.files().isEmpty()))
            missing.add(new MissingItem("CONTRACT","CONTRACT","请签署正式施工合同并上传原件"));
        else if(!ExternalHandoverService.validConstructionTerms(plan))
            missing.add(new MissingItem("PAYMENT_PLAN","CONTRACT","请核对合同付款分期、金额及到期条件"));
        var token=DigestUtil.sha256Hex(JsonUtils.toJsonString(Arrays.asList(directory.versionToken(),design,quote,plan)));
        return new Review(new Frozen(new ExternalHandoverModel.BusinessMaterials(token,directory.sections()),
                List.copyOf(design),List.copyOf(quote),plan,area,floors),List.copyOf(missing));
    }

    private static SourceFile sourceFile(Attachment file,String step,String version,Object origin) {
        var data=origin instanceof Map<?,?> map ? map : Map.of();
        return new SourceFile(file.assetId(),file.title(),step,version,Objects.toString(data.get("stepCode"),step),
                Objects.toString(data.get("source"),""),Objects.toString(data.get("versionLabel"),version));
    }

    private void lockEmployee(long userId) {
        jdbc.queryForObject("SELECT 1 FROM (SELECT pg_advisory_xact_lock_shared(?)) responsibility",Integer.class,userId);
    }

    private Optional<Long> pendingManagerBeforeLock(PostSnapshot actor,long customerId) {
        return jdbc.queryForList("SELECT manager_user_id FROM "+TABLE+SCOPE+" AND status='PENDING'"
                + " ORDER BY version DESC LIMIT 1",Long.class,tenant(),actor.orgId(),customerId).stream().findFirst();
    }

    private CustomerDO lock(PostSnapshot actor,long id,String key) {
        access.requireActiveStore(actor);
        var normalized=commands.requireIdempotencyKey(key);
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(?)",Object.class,FranchiseCommandKeys.lockKey(
                new FranchiseCommandKeys.PostKeyScope("franchise",actor.userId()),normalized));
        return customer(actor,id,true);
    }
    private CustomerDO customer(PostSnapshot actor,long id,boolean lock) {
        access.requireActiveStore(actor);
        return jdbc.query("SELECT id,company_id,team_id,owner_user_id,name,city,phone FROM fr_customer WHERE id=? AND company_id=?"
                +(lock?" FOR UPDATE":""),(rs,n)-> new CustomerDO().setId(rs.getLong(1)).setCompanyId(rs.getLong(2)).setTeamId(rs.getObject(3,Long.class))
                        .setOwnerUserId(rs.getObject(4,Long.class)).setName(rs.getString(5)).setCity(rs.getString(6)).setPhone(rs.getString(7)),
                id,actor.orgId()).stream().findFirst().orElseThrow(()->exception(RESOURCE_FORBIDDEN));
    }
    private List<Row> rows(PostSnapshot actor,long id) {
        return jdbc.query("SELECT * FROM "+TABLE+SCOPE+" ORDER BY version DESC",this::row,tenant(),actor.orgId(),id);
    }
    private Row row(ResultSet rs,int index) throws SQLException {
        var frozen=JsonUtils.parseObject(rs.getString("frozen"),Frozen.class);
        var created=rs.getObject("created_at",OffsetDateTime.class);
        var packet=new Packet(rs.getInt("version"),rs.getString("status"),rs.getString("manager_user_id"),
                rs.getString("manager_name"),rs.getString("note"),rs.getString("decision_note"),created,rs.getObject("decided_at",OffsetDateTime.class),
                created.atZoneSameInstant(ZoneId.of("Asia/Shanghai")).toLocalDate(),frozen.designFiles(),frozen.quoteFiles(),
                frozen.businessMaterials(),frozen.paymentPlan());
        return new Row(rs.getLong("id"),rs.getLong("revision"),rs.getObject("project_id",Long.class),packet,frozen.area(),frozen.floors());
    }
    private boolean engineeringCanRead(PostSnapshot actor,long customer,Row current) {
        if(current==null||!FranchiseRoles.has(actor,FranchiseRoles.ENGINEER)) return false;
        if(!"ACCEPTED".equals(current.packet().status())) return current.packet().managerUserId().equals(Long.toString(actor.userId()));
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_eng_project WHERE id=? AND company_id=? AND customer_id=?
                   AND (manager_user_id=? OR assigned_engineer_user_id=?))
                """,Boolean.class,current.project(),actor.orgId(),customer,actor.userId(),actor.userId()));
    }
    private boolean canDecide(PostSnapshot actor,Row current) {
        return current!=null&&"PENDING".equals(current.packet().status())&&FranchiseRoles.has(actor,FranchiseRoles.ENGINEER)
                &&current.packet().managerUserId().equals(Long.toString(actor.userId()));
    }
    private boolean replaceable(PostSnapshot actor,Row current) {
        return current!=null && "PENDING".equals(current.packet().status())
                && !checks.eligibleManager(actor.orgId(),Long.parseLong(current.packet().managerUserId()));
    }
    private Long legacyCommission(PostSnapshot actor,long customer) {
        return jdbc.queryForList("SELECT c.id FROM fr_commission c JOIN fr_commission_handover h ON c.id=h.commission_id AND c.company_id=h.company_id"
                +" AND c.handover_version=h.version WHERE c.company_id=? AND c.customer_id=? AND h.status IN ('PENDING','ACCEPTED')"
                +" ORDER BY h.create_time DESC,h.id DESC LIMIT 1",Long.class,actor.orgId(),customer)
                .stream().findFirst().orElse(null);
    }
    static void requireNoActiveDirect(JdbcTemplate jdbc,long company,Long customer) {
        if (customer==null) return;
        jdbc.queryForList("SELECT id FROM fr_customer WHERE id=? AND company_id=? FOR UPDATE",Long.class,customer,company);
        if(Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM "+TABLE
                +" WHERE company_id=? AND customer_id=? AND status IN ('PENDING','ACCEPTED'))",Boolean.class,company,customer)))
            throw conflict("该客户已有直接工程移交，请查看已提交版本");
    }
    private static long positiveId(String value) {
        if(value==null||!value.matches("[1-9][0-9]{0,18}")) throw invalid("请选择有效工程接收人");
        try{return Long.parseLong(value);}catch(NumberFormatException e){throw invalid("工程接收人编号无效");}
    }
    private static String text(String value,int limit) {
        var v=value==null?"":value.trim(); if(v.length()>limit)throw invalid("说明文字超出长度限制"); return v;
    }
    private static long tenant(){return ExternalCommissionService.tenant();}
    private static ServiceException conflict(String msg){return new ServiceException(409,msg);}
    private static ServiceException invalid(String msg){return new ServiceException(400,msg);}
}
