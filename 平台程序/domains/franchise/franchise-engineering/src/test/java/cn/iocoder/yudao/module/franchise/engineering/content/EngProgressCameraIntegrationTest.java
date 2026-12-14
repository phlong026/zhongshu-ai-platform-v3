package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.*;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import java.time.LocalDate;
import java.math.BigDecimal;
import java.util.*;
import static org.assertj.core.api.Assertions.*;

@Import({EngProjectService.class,EngPlanService.class,EngProgressService.class,EngCameraService.class,EngProgressReminder.class,EngRectificationService.class,
    cn.iocoder.yudao.module.franchise.engineering.todo.EngTodoProvider.class,
    FranchiseCommands.class,CommandLogImpl.class,EngMaterialAndPlanGuardIntegrationTest.Config.class,
    cn.iocoder.yudao.module.franchise.finance.FinPaymentService.class,cn.iocoder.yudao.module.franchise.finance.FinRefundService.class})
class EngProgressCameraIntegrationTest extends FranchisePgIntegrationTest {
    @Resource EngProjectService projects;
    @Resource EngPlanService plans;
    @Resource EngProgressService progress;
    @Resource EngRectificationService issues;
    @Resource FranchiseCommands commands;
    @Resource EngCameraService cameras;
    @Resource EngProgressReminder reminders;
    @Resource cn.iocoder.yudao.module.franchise.engineering.todo.EngTodoProvider todos;
    @Resource JdbcTemplate jdbc;
    PostSnapshot engineer;
    long projectId;
    LocalDate today=LocalDate.now();
    String key(){return UUID.randomUUID().toString();}
    @BeforeEach void setup(){
        var store=fixture.store();engineer=fixture.post(store.orgId(),"engineer",store.engineeringTeam());currentPost.use(engineer);
        EngMaterialAndPlanGuardIntegrationTest.Config.CONTRACT_STAGES=null;
        EngMaterialAndPlanGuardIntegrationTest.Config.FORMAL_PLAN=null;
        EngMaterialAndPlanGuardIntegrationTest.Config.ACTIVE_CONTRACT_ID.set(900);
        EngMaterialAndPlanGuardIntegrationTest.Config.STAGE_COLLECTED_MAP.clear();
        projectId=signedProject("周建军庭院","周建军","13800138000",new BigDecimal("30"),1);
        jdbc.execute("CREATE TABLE IF NOT EXISTS eng_test_asset (id BIGINT PRIMARY KEY,asset_type VARCHAR(64),accepted BOOLEAN,org_id BIGINT)");
    }
    private long[] signedCustomer(String name,String phone) {
        long customer=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),contract=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("INSERT INTO fr_customer(id,company_id,owner_user_id,name,phone,source,status) VALUES(?,?,?,?,?,'到店','FOLLOWING')",
                customer,engineer.orgId(),engineer.userId(),name,phone);
        jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,total_cents,first_cents,signed_date,status,author_user_id) VALUES(?,?,?,100000,30000,?,'SIGNED',?)",
                contract,engineer.orgId(),customer,today.minusDays(1),engineer.userId());
        return new long[]{customer,contract};
    }
    private long signedProject(String name,String customer,String phone,BigDecimal area,int floors) {
        signedCustomer(customer,phone);
        return ((Number)projects.create(engineer,new EngProjectService.CreateCommand(name,customer,"武汉",phone,area,floors,null),key()).get("id")).longValue();
    }
    private EngRectificationService.Change issue(String action, Long id, Long owner, LocalDate due, String note) {
        var body = new LinkedHashMap<String,Object>();
        body.put("action",action); body.put("issueId",id); body.put("note",note);
        if ("create".equals(action)) body.put("title","二层钢筋整改");
        if (id!=null && ("return".equals(action)||"pass".equals(action)))
            body.put("expectedEventId",issueDetail(engineer,id).get("eventId"));
        if (owner!=null) body.put("ownerUserId",owner.toString());
        if (due!=null) body.put("dueDate",due.toString());
        return cn.iocoder.yudao.framework.common.util.json.JsonUtils.parseObject(
                cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(body),EngRectificationService.Change.class);
    }

    private Map<String,Object> issueDetail(PostSnapshot post,long id) {
        return issues.detail(post,projectId,id);
    }

    @Test void directCustomerHandoverReusesContractProjectWithoutACommissionAndPreservesManualFiles() {
        long[] signed = signedCustomer("客户李先生", "13900008231");
        long project = ((Number) projects.create(engineer, new EngProjectService.CreateCommand(
                "李先生主工程", "客户李先生", "武汉", "13900008231", null, 2, null), key()).get("id")).longValue();
        long source = com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_document(id,company_id,project_id,name,file_ref,kind) VALUES(?,?,?,'原工程文件','old-file','DOCUMENT')",
                com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),engineer.orgId(),project);
        var files=List.of(Map.of("name","报价原件.pdf","fileRef","7101","kind","CUSTOMER_HANDOVER","version","V1"));
        for (int retry=0;retry<2;retry++) {
            assertThat(projects.receiveFromHandoverSource(engineer,true,source,signed[0],"客户李先生","武汉","13900008231",
                    null,2,engineer.userId(),"V1","",files,signed[1],"V1")).isEqualTo(project);
        }
        assertThat(jdbc.queryForList("SELECT file_ref FROM fr_eng_document WHERE project_id=?",String.class,project))
                .containsExactlyInAnyOrder("old-file","7101");
        assertThat(jdbc.queryForMap("SELECT source_commission_id,source_customer_handover_id FROM fr_eng_project WHERE id=?", project))
                .containsEntry("source_commission_id",null).containsEntry("source_customer_handover_id",source);
        assertThatThrownBy(()->projects.receiveFromHandover(engineer,source,signed[0],"客户李先生","武汉","13900008231",
                null,2,engineer.userId(),"V1","",List.of(),signed[1],"V1")).hasMessageContaining("已关联其他工程");
        assertThatThrownBy(()->projects.receiveFromHandoverSource(engineer,true,source,signed[0]+1,"另一客户","武汉","",
                null,2,engineer.userId(),"V1","",files,signed[1],"V1")).hasMessageContaining("与有效的已签正式施工合同不匹配");
    }

    @Test void actualMemberBindingAndSecondPersonReviewAreRequired() {
        var teammate=fixture.post(engineer.orgId(),"project-manager",engineer.teamId());
        long id=issues.change(engineer,projectId,issue("create",null,engineer.userId(),today,"墙面"),key());
        var submit=issue("submit",id,null,null,"已修正");
        assertThatThrownBy(()->issues.change(engineer,projectId,submit,key())).hasMessageContaining("另一名");
        var link=key();
        projects.assignFieldEngineer(engineer,projectId,teammate.userId(),engineer.userId(),link);
        projects.assignFieldEngineer(engineer,projectId,teammate.userId(),engineer.userId(),link);
        assertThatThrownBy(()->issues.change(teammate,projectId,submit,key())).hasMessageContaining("责任人");
        assertThatThrownBy(()->issues.change(teammate,projectId,issue("assign",id,teammate.userId(),today,"越权"),key())).hasMessageContaining("权限");
        issues.change(engineer,projectId,submit,key());
        assertThat(todos.list(teammate)).anyMatch(t->t.key().equals("fr-eng:rectification:"+id));
        assertThat(todos.list(engineer)).noneMatch(t->t.key().equals("fr-eng:rectification:"+id));
        var pass=issue("pass",id,null,null,"通过");
        assertThatThrownBy(()->issues.change(engineer,projectId,pass,key())).hasMessageContaining("验收人");
        assertThatThrownBy(()->issues.change(engineer,projectId,issue("return",id,null,null,"自己退回"),key())).hasMessageContaining("验收人");
        issues.change(teammate,projectId,issue("return",id,null,null,"需重修"),key());
        issues.change(engineer,projectId,submit,key());
        assertThatThrownBy(()->issues.change(teammate,projectId,pass,key())).hasMessageContaining("变化");
        var latest=issue("pass",id,null,null,"已验证");
        issues.change(teammate,projectId,latest,key());
        assertThat(issueDetail(teammate,id)).containsEntry("state","CLOSED");
    }

    @Test void legacyReassignmentAfterSubmissionNeedsTheManagersReassignmentQueue() {
        var other=fixture.post(engineer.orgId(),"engineer",engineer.teamId());
        jdbc.update("UPDATE fr_eng_project SET assigned_engineer_user_id=? WHERE id=?",other.userId(),projectId);
        long id=issues.change(engineer,projectId,issue("create",null,other.userId(),today,"现场复验"),key());
        issues.change(other,projectId,issue("submit",id,null,null,"已提验"),key());
        // Old data allowed a change of owner without reopening the submission.
        jdbc.update("UPDATE fr_eng_rectification SET owner_user_id=? WHERE id=?",engineer.userId(),id);
        assertThat(issueDetail(engineer,id)).containsEntry("canAssign",true);
        assertThat(issueDetail(other,id)).containsEntry("canReview",false);
        assertThat(todos.list(engineer)).anyMatch(t->t.key().equals("fr-eng:rectification:"+id)&&t.status().contains("重新分派"));
        assertThat(todos.list(other)).noneMatch(t->t.key().equals("fr-eng:rectification:"+id));
        issues.change(engineer,projectId,issue("assign",id,engineer.userId(),today,"核对换人"),key());
        issues.change(engineer,projectId,issue("submit",id,null,null,"重新提验"),key());
        assertThat(todos.list(other)).anyMatch(t->t.key().equals("fr-eng:rectification:"+id));
        assertThat(issueDetail(other,id)).containsEntry("canReview",true);
    }

    @Test void rectificationAssignmentAndHistoryDriveTheRealEngineeringTodo() {
        var assignee=fixture.post(engineer.orgId(),"engineer",engineer.teamId());
        jdbc.update("UPDATE fr_eng_project SET assigned_engineer_user_id=? WHERE id=?",assignee.userId(),projectId);
        LocalDate due=today.minusDays(1);
        var command=issue("create",null,assignee.userId(),due,"钢筋间距需复核");
        String key=key();
        long id=issues.change(engineer,projectId,command,key);
        assertThat(issues.change(engineer,projectId,command,key)).isEqualTo(id);
        assertThat(issues.list(engineer,projectId)).singleElement().satisfies(row->assertThat(row)
                .containsEntry("ownerUserId",Long.toString(assignee.userId())).containsEntry("dueDate",due.toString()));
        assertThat(todos.list(assignee)).anyMatch(t->t.key().equals("fr-eng:rectification:"+id)
                && t.status().contains("逾期") && t.appPath().endsWith("issue="+id));
        assertThat(todos.list(engineer)).noneMatch(t->t.key().equals("fr-eng:rectification:"+id));
        assertThatThrownBy(()->issues.change(engineer,projectId,issue("create",null,engineer.userId(),due,"钢筋间距需复核"),key))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        issues.change(assignee,projectId,issue("submit",id,null,null,"第一次提交复验"),key());
        issues.change(engineer,projectId,issue("return",id,null,null,"尺量未通过"),key());
        issues.change(engineer,projectId,issue("assign",id,engineer.userId(),today.plusDays(2),"变更经办人与期限"),key());
        assertThat(todos.list(engineer)).anyMatch(t->t.key().equals("fr-eng:rectification:"+id));
        assertThat(todos.list(assignee)).noneMatch(t->t.key().equals("fr-eng:rectification:"+id));
        issues.change(engineer,projectId,issue("submit",id,null,null,"第二次复验"),key());
        issues.change(assignee,projectId,issue("pass",id,null,null,"现场复验通过"),key());
        var detail=issueDetail(engineer,id);
        assertThat(detail).containsEntry("state","CLOSED").containsEntry("ownerUserId",Long.toString(engineer.userId()));
        var history=(List<Map<String,Object>>)detail.get("history");
        assertThat(history).extracting(e->e.get("action")).containsExactly("create","submit","return","assign","submit","pass");
        assertThat(history.get(0)).containsEntry("ownerUserId",Long.toString(assignee.userId())).containsEntry("dueDate",due.toString());
        assertThat(history.get(2)).containsEntry("note","尺量未通过").containsEntry("actorUserId",Long.toString(engineer.userId()));
        assertThat(history.get(5).get("occurredAt")).isNotNull();
        assertThat(todos.list(engineer)).noneMatch(t->t.key().equals("fr-eng:rectification:"+id));
        assertThatThrownBy(()->issues.change(engineer,projectId,issue("assign",id,engineer.userId(),today,"已销项后改派"),key()))
                .hasMessageContaining("状态");
    }

    @Test void installedClientCanCreateOneUnassignedIssueAndKeepItsOriginalReceipt() {
        var oldClient=issue("create",null,null,null,"旧版只登记现场情况");
        String request=key();
        long id=issues.change(engineer,projectId,oldClient,request);
        assertThat(issues.change(engineer,projectId,oldClient,request)).isEqualTo(id);
        var row=issueDetail(engineer,id);
        assertThat(row).containsEntry("state","OPEN").containsEntry("ownerUserId",null).containsEntry("dueDate",null);
        assertThat((List<?>)row.get("history")).hasSize(1);
        assertThat(issues.list(engineer,projectId)).hasSize(1);
        assertThat(todos.list(engineer)).anyMatch(t->t.key().equals("fr-eng:rectification:"+id)
                && t.status().equals("待分派"));
        issues.change(engineer,projectId,issue("assign",id,engineer.userId(),today,"补齐负责人和期限"),key());
        assertThat(issueDetail(engineer,id)).containsEntry("ownerUserId",Long.toString(engineer.userId()))
                .containsEntry("dueDate",today.toString());
        assertThat((List<?>)issueDetail(engineer,id).get("history")).hasSize(2);
        assertThat(issues.change(engineer,projectId,oldClient,request)).isEqualTo(id);
    }

    @Test void rectificationDoesNotInventOldAssignmentsOrAcceptAnotherProjectOrCompany() {
        long id=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_rectification(id,company_id,project_id,title,state,created_by) VALUES(?,?,?,'旧单','OPEN',?)",id,engineer.orgId(),projectId,engineer.userId());
        jdbc.update("INSERT INTO fr_eng_rectification_event(id,issue_id,actor_id,action,note) VALUES(?,?,?,'create','纸质单转录')",id+1,id,engineer.userId());
        var old=issues.list(engineer,projectId).get(0);
        assertThat(old).containsEntry("ownerUserId",null).containsEntry("dueDate",null);
        record OldChange(String action, Long issueId, Long nodeId, String title, String note) {}
        var oldInput=new LinkedHashMap<String,Object>();
        oldInput.put("project",projectId);
        oldInput.put("change",new OldChange("create",null,null,"二层钢筋整改","纸质单转录"));
        String oldKey=key();
        commands.record(engineer,"site-rectification",id,1,"rectification-create",oldInput,oldKey);
        assertThat(issues.change(engineer,projectId,issue("create",null,null,null,"纸质单转录"),oldKey)).isEqualTo(id);
        assertThatThrownBy(()->issues.change(engineer,projectId,issue("create",null,engineer.userId(),today,"纸质单转录"),oldKey))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThat(todos.list(engineer)).anyMatch(t->t.key().equals("fr-eng:rectification:"+id) && t.status().contains("待分派"));
        var other=fixture.post(engineer.orgId(),"engineer",engineer.teamId());
        assertThatThrownBy(()->issues.change(engineer,projectId,issue("create",null,null,today,"缺负责人"),key())).hasMessageContaining("负责人");
        assertThatThrownBy(()->issues.change(engineer,projectId,issue("create",null,engineer.userId(),null,"缺期限"),key())).hasMessageContaining("期限");
        assertThatThrownBy(()->issues.change(engineer,projectId,issue("assign",id,other.userId(),today,"其他项目人员"),key())).hasMessageContaining("本项目");
        assertThatThrownBy(()->issueDetail(other,id)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        var foreign=fixture.post(fixture.store().orgId(),"engineer",null);
        assertThatThrownBy(()->issueDetail(foreign,id)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        long anotherProject=signedProject("第二项目","钱工","13800000065",new BigDecimal("20"),1);
        assertThatThrownBy(()->issues.detail(engineer,anotherProject,id)).hasMessageContaining("原整改单");
        assertThatThrownBy(()->issues.change(engineer,anotherProject,issue("assign",id,engineer.userId(),today,"跨项目"),key()))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        var finance=new PostSnapshot(engineer.postId(),engineer.userId(),engineer.orgId(),engineer.orgType(),"finance",null,false,Set.of());
        assertThat(todos.list(finance)).noneMatch(t->t.key().equals("fr-eng:rectification:"+id));
        assertThat(todos.list(foreign)).noneMatch(t->t.key().equals("fr-eng:rectification:"+id));
        issues.change(engineer,projectId,issue("assign",id,engineer.userId(),today,"核对纸单后补录责任人和期限"),key());
        var history=(List<Map<String,Object>>)issueDetail(engineer,id).get("history");
        assertThat(history.get(0)).containsEntry("ownerUserId",null).containsEntry("dueDate",null);
        assertThat(history.get(1)).containsEntry("ownerUserId",Long.toString(engineer.userId())).containsEntry("dueDate",today.toString());
    }

    @Test void suspendedPostCannotReceiveNewOrPersonalWorkWhileOwnershipRemainsOnTheProject() {
        var assigned=fixture.post(engineer.orgId(),"engineer",engineer.teamId()); long target=assigned.userId();
        jdbc.update("UPDATE fr_eng_project SET assigned_engineer_user_id=? WHERE id=?",target,projectId);
        String originalKey=key();
        var original=issue("create",null,target,today,"指派时岗位有效");
        long id=issues.change(engineer,projectId,original,originalKey);
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now(),revoked_by=? WHERE id=?",engineer.userId(),assigned.postId());
        assertThat(issues.handlers(engineer,projectId)).extracting(row->row.get("id")).containsExactly(Long.toString(engineer.userId()));
        assertThat(issues.change(engineer,projectId,original,originalKey)).isEqualTo(id);
        assertThat(todos.list(engineer)).anyMatch(t->t.key().equals("fr-eng:rectification:"+id)&&t.status().contains("重新分派"));
        assertThat(todos.list(assigned)).noneMatch(t->t.key().equals("fr-eng:rectification:"+id));
        assertThatThrownBy(()->issues.change(engineer,projectId,issue("assign",id,target,today,"岗位已经撤销"),key()))
                .hasMessageContaining("本项目");
        assertThat(issues.detail(engineer,projectId,id)).containsEntry("ownerUserId",Long.toString(target));
    }

    @Test void manualProjectLinksSignedIdentityOnceAndHandoverReusesTheSameProject() {
        long customer = com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        long contract = com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_customer(id,company_id,owner_user_id,name,phone,source,status)
                VALUES(?,?,?,'郭宁','13900008158','到店','FOLLOWING')
                """, customer, engineer.orgId(), engineer.userId());
        for (String phone : List.of("", "13900008157", "13900008158")) {
            var unsigned = new EngProjectService.CreateCommand("郭宁庭院", "郭宁", "武汉", phone, null, 2, null);
            assertThatThrownBy(() -> projects.create(engineer, unsigned, key())).hasMessageContaining("施工合同");
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE company_id=? AND name='郭宁庭院'",
                Long.class,engineer.orgId())).isZero();
        jdbc.update("""
                INSERT INTO fr_sale_contract(id,company_id,customer_id,total_cents,first_cents,status,author_user_id)
                VALUES(?,?,?,100000,30000,'SIGNED',?)
                """, contract, engineer.orgId(), customer, engineer.userId());
        var cmd = new EngProjectService.CreateCommand("郭宁庭院", "郭宁", "武汉", "13900008158",
                new BigDecimal("120"), 2, null);
        String createKey = key();
        var project = projects.create(engineer, cmd, createKey);
        long id = ((Number)project.get("id")).longValue();
        assertThat(projects.create(engineer, cmd, createKey).get("id")).isEqualTo(id);
        assertThat(project).containsEntry("customerId",customer).containsEntry("saleContractId",contract);
        assertThatThrownBy(() -> projects.create(engineer, new EngProjectService.CreateCommand(
                "郭宁独立工程","郭宁","武汉","13900008158",null,2,null,true),key())).hasMessageContaining("原工程办理增项");
        assertThatThrownBy(() -> projects.create(engineer, new EngProjectService.CreateCommand(
                "郭宁增项","郭宁","武汉","13900008158",null,2,id),key())).hasMessageContaining("原工程办理增项");
        var duplicate = new EngProjectService.CreateCommand("另一工程","郭宁","武汉","13900008158",null,1,null);
        assertThat(projects.create(engineer, duplicate, key())).containsEntry("id",id).containsEntry("name","郭宁庭院").containsEntry("reused",true);
        long commission = com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        var nodes=jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",id);
        var versions=jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",id);
        long reused = projects.receiveFromHandover(engineer, commission, customer, "郭宁", "武汉", "13900008158",
                new BigDecimal("120"), 2, engineer.userId(), "V1", "", List.of(), contract, "V1");
        assertThat(reused).isEqualTo(id);
        assertThat(projects.receiveFromHandover(engineer, commission, customer, "郭宁", "武汉", "13900008158",
                new BigDecimal("120"), 2, engineer.userId(), "V1", "", List.of(), contract, "V1")).isEqualTo(id);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",id)).isEqualTo(nodes);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",id)).isEqualTo(versions);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE company_id=? AND sale_contract_id=?",Long.class,engineer.orgId(),contract)).isEqualTo(1);
        assertThat(projects.detail(engineer,id)).containsEntry("status","PENDING_START").containsEntry("actualStartAt",null);
        var other=fixture.post(engineer.orgId(),"engineer",engineer.teamId());
        assertThatThrownBy(()->projects.create(other,duplicate,key())).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThatThrownBy(()->projects.receiveFromHandover(other,commission,customer,"郭宁","武汉","13900008158",
                new BigDecimal("120"),2,other.userId(),"V1","",List.of(),contract,"V1")).hasMessageContaining("负责人变更");
        assertThat(projects.detail(engineer,id)).containsEntry("managerUserId",engineer.userId());
    }

    @Test void automaticNamesForDistinctSameNameCustomersKeepSeparateContracts() {
        var first = signedCustomer("同名测试客户", "13900008221");
        var second = signedCustomer("同名测试客户", "13900008222");
        var firstCommand = new EngProjectService.CreateCommand(null, null, "武汉", null, null, 2, null, false, first[1]);
        var secondCommand = new EngProjectService.CreateCommand(null, null, "武汉", null, null, 2, null, false, second[1]);
        var original = projects.create(engineer, firstCommand, key());
        assertThat(original).containsEntry("name", "同名测试客户 · 武汉乡墅")
                .containsEntry("customerId", first[0]).containsEntry("saleContractId", first[1]);
        var manualCollision = new EngProjectService.CreateCommand((String) original.get("name"), null, "武汉",
                null, null, 2, null, false, second[1]);
        assertThatThrownBy(() -> projects.create(engineer, manualCollision, key())).hasMessageContaining("客户关联不一致");
        String request = key();
        var distinct = projects.create(engineer, secondCommand, request);
        assertThat(distinct).containsEntry("customerId", second[0]).containsEntry("saleContractId", second[1])
                .containsEntry("reused", false);
        assertThat(distinct.get("id")).isNotEqualTo(original.get("id"));
        assertThat((String) distinct.get("name")).startsWith("同名测试客户 · 武汉乡墅 · ");
        assertThat(projects.create(engineer, secondCommand, request)).containsEntry("id", distinct.get("id"));
        assertThat(projects.create(engineer, secondCommand, key())).containsEntry("id", distinct.get("id")).containsEntry("reused", true);
        assertThat(projects.detail(engineer, ((Number) original.get("id")).longValue())).containsEntry("name", original.get("name"))
                .containsEntry("customerId", first[0]).containsEntry("saleContractId", first[1]);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE company_id=? AND sale_contract_id IN (?,?)",
                Long.class, engineer.orgId(), first[1], second[1])).isEqualTo(2L);
    }

    @Test void renamedCustomerKeepsTheSameLinkedProjectWithoutReassigningAnotherCustomer() {
        var detail=projects.detail(engineer,projectId);
        long customer=((Number)detail.get("customerId")).longValue(),contract=((Number)detail.get("saleContractId")).longValue();
        long stage=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,customer_id,contract_id,stage,amount_cents) VALUES(?,?,?,?,'SIGN_AFTER',30000)",
                stage,engineer.orgId(),customer,contract);
        var archive=jdbc.queryForMap("SELECT * FROM fr_eng_project WHERE id=?",projectId);
        var nodes=jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",projectId);
        var versions=jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",projectId);
        var stages=jdbc.queryForList("SELECT * FROM fr_sale_payment_stage WHERE contract_id=? ORDER BY id",contract);
        jdbc.update("UPDATE fr_customer SET name='周先生' WHERE id=?",customer);
        for(String name:List.of("周建军庭院","按新姓名搜索原工程")) {
            var cmd=new EngProjectService.CreateCommand(name,"周先生","武汉","13800138000",null,2,null);
            assertThat(projects.create(engineer,cmd,key())).containsEntry("id",projectId)
                    .containsEntry("customerId",customer).containsEntry("saleContractId",contract)
                    .containsEntry("managerUserId",engineer.userId()).containsEntry("reused",true);
        }
        signedCustomer("周先生","13900008288");
        var other=new EngProjectService.CreateCommand("周建军庭院","周先生","武汉","13900008288",null,2,null);
        assertThatThrownBy(()->projects.create(engineer,other,key())).hasMessageContaining("客户关联不一致");
        assertThat(jdbc.queryForMap("SELECT * FROM fr_eng_project WHERE id=?",projectId)).isEqualTo(archive);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",projectId)).isEqualTo(nodes);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",projectId)).isEqualTo(versions);
        assertThat(jdbc.queryForList("SELECT * FROM fr_sale_payment_stage WHERE contract_id=? ORDER BY id",contract)).isEqualTo(stages);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE company_id=? AND sale_contract_id=?",Long.class,engineer.orgId(),contract)).isEqualTo(1);
    }

    @Test void originalEmptyManualArchiveCanBeLinkedWithoutResettingItsPlanOrDuplicatingReceivables() {
        var before=projects.detail(engineer,projectId);
        long customer=((Number)before.get("customerId")).longValue(),contract=((Number)before.get("saleContractId")).longValue();
        long stage=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,customer_id,contract_id,stage,amount_cents,trigger_type,trigger_node_index) VALUES(?,?,?,?,'STAGE_1',100000,'NODE_COMPLETED',5)",stage,engineer.orgId(),customer,contract);
        plans.savePlan(engineer,projectId,input(today.plusDays(2)),key());
        var nodes=jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",projectId);
        var versions=jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",projectId);
        var stages=jdbc.queryForList("SELECT * FROM fr_sale_payment_stage WHERE contract_id=? ORDER BY id",contract);
        var formal=jdbc.queryForMap("SELECT * FROM fr_sale_contract WHERE id=?",contract);
        jdbc.update("UPDATE fr_eng_project SET customer_id=NULL,sale_contract_id=NULL WHERE id=?",projectId);
        assertThat(jdbc.queryForObject("SELECT contract_total_cents FROM fr_eng_project WHERE id=?",Long.class,projectId)).isZero();
        var ledger=new cn.iocoder.yudao.module.franchise.finance.FinProjectLedgerService(jdbc);
        assertThat(ledger.page(engineer.orgId(),projectId,1,20).summary().receivableCents()).isZero();
        var cmd=new EngProjectService.CreateCommand("周建军庭院","周建军","武汉","13800138000",new BigDecimal("99"),5,null);
        String key=key();var linked=projects.create(engineer,cmd,key);
        assertThat(linked).containsEntry("id",projectId).containsEntry("customerId",customer).containsEntry("saleContractId",contract).containsEntry("reused",true);
        assertThat(projects.create(engineer,cmd,key)).containsEntry("id",projectId).containsEntry("reused",true);
        assertThat(projects.create(engineer,cmd,key())).containsEntry("id",projectId).containsEntry("reused",true);
        assertThat(linked.get("area")).isEqualTo(before.get("area"));assertThat(linked.get("floors")).isEqualTo(before.get("floors"));
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",projectId)).isEqualTo(nodes);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",projectId)).isEqualTo(versions);
        assertThat(jdbc.queryForList("SELECT * FROM fr_sale_payment_stage WHERE contract_id=? ORDER BY id",contract)).isEqualTo(stages);
        assertThat(jdbc.queryForMap("SELECT * FROM fr_sale_contract WHERE id=?",contract)).isEqualTo(formal);
        assertThat(ledger.page(engineer.orgId(),projectId,1,20).summary().receivableCents()).isEqualTo(100000);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE company_id=?",Long.class,engineer.orgId())).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE aggregate_id=? AND command='eng-project-link-contract'",Long.class,projectId)).isEqualTo(1);
    }

    @Test void unsafeOrUnownedHistoricalArchiveCannotBeLinkedOrRecreated() {
        var before=projects.detail(engineer,projectId);
        long customer=((Number)before.get("customerId")).longValue(),contract=((Number)before.get("saleContractId")).longValue();
        jdbc.update("UPDATE fr_eng_project SET customer_id=NULL,sale_contract_id=NULL WHERE id=?",projectId);
        var cmd=new EngProjectService.CreateCommand("周建军庭院","周建军","武汉","13800138000",null,1,null);
        var assigned=fixture.post(engineer.orgId(),"engineer",engineer.teamId());
        jdbc.update("UPDATE fr_eng_project SET assigned_engineer_user_id=? WHERE id=?",assigned.userId(),projectId);
        currentPost.use(assigned);
        assertThatThrownBy(()->projects.create(assigned,cmd,key())).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        var foreign=fixture.post(fixture.store().orgId(),"engineer",null);currentPost.use(foreign);
        assertThatThrownBy(()->projects.create(foreign,cmd,key())).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        currentPost.use(engineer);
        jdbc.update("UPDATE fr_eng_project SET prepared_at=now() WHERE id=?",projectId);
        assertThatThrownBy(()->projects.create(engineer,cmd,key())).hasMessageContaining("待核对");
        jdbc.update("UPDATE fr_eng_project SET prepared_at=NULL WHERE id=?",projectId);
        long duplicate=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,customer_name,phone,source_type,manager_user_id,name,author_user_id) VALUES(?,?,'周建军','13800138000','MANUAL',?,'另一个旧空档案',?)",duplicate,engineer.orgId(),engineer.userId(),engineer.userId());
        assertThatThrownBy(()->projects.create(engineer,cmd,key())).hasMessageContaining("待核对");
        jdbc.update("DELETE FROM fr_eng_project WHERE id=?",duplicate);
        long collection=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,transaction_no,occurred_at,file_asset_id,purpose,registrar_user_id) VALUES(?,?,?,'SIGN_AFTER',100,'old-money',?,1,'工程预收款',?)",collection,engineer.orgId(),projectId,today,engineer.userId());
        assertThatThrownBy(()->projects.create(engineer,cmd,key())).hasMessageContaining("待核对");
        assertThat(projects.detail(engineer,projectId)).containsEntry("customerId",null).containsEntry("saleContractId",null).containsEntry("managerUserId",engineer.userId());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_collection WHERE id=?",Long.class,collection)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE company_id=?",Long.class,engineer.orgId())).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT customer_id FROM fr_sale_contract WHERE id=?",Long.class,contract)).isEqualTo(customer);
    }

    @Test void preparedHistoricalArchiveRequiresTheExactOriginalPaymentTermsInBothDirections() {
        var before=projects.detail(engineer,projectId);
        long customer=((Number)before.get("customerId")).longValue(),contract=((Number)before.get("saleContractId")).longValue();
        long stage=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),term=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,customer_id,contract_id,stage,amount_cents) VALUES(?,?,?,?,'SIGN_AFTER',100000)",stage,engineer.orgId(),customer,contract);
        jdbc.update("UPDATE fr_eng_project SET customer_id=NULL,sale_contract_id=NULL,prepared_at=now(),contract_date=?,contract_total_cents=100000,first_cents=30000 WHERE id=?",today.minusDays(1),projectId);
        jdbc.update("INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents) VALUES(?,?,?,'SIGN_AFTER',99999)",term,engineer.orgId(),projectId);
        var cmd=new EngProjectService.CreateCommand("周建军庭院","周建军","武汉","13800138000",null,1,null);
        assertThatThrownBy(()->projects.create(engineer,cmd,key())).hasMessageContaining("待核对");
        jdbc.update("UPDATE fr_eng_collection_term SET amount_cents=100000 WHERE id=?",term);
        long extra=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents) VALUES(?,?,?,'BASE_DONE',1)",extra,engineer.orgId(),projectId);
        assertThatThrownBy(()->projects.create(engineer,cmd,key())).hasMessageContaining("待核对");
        jdbc.update("DELETE FROM fr_eng_collection_term WHERE id=?",extra);
        var terms=jdbc.queryForList("SELECT * FROM fr_eng_collection_term WHERE project_id=? ORDER BY id",projectId);
        var stages=jdbc.queryForList("SELECT * FROM fr_sale_payment_stage WHERE contract_id=? ORDER BY id",contract);
        var versions=jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",projectId);
        var preparation=jdbc.queryForMap("SELECT prepared_at,contract_date,contract_total_cents,first_cents FROM fr_eng_project WHERE id=?",projectId);
        assertThat(projects.create(engineer,cmd,key())).containsEntry("id",projectId).containsEntry("customerId",customer).containsEntry("saleContractId",contract).containsEntry("reused",true);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_collection_term WHERE project_id=? ORDER BY id",projectId)).isEqualTo(terms);
        assertThat(jdbc.queryForList("SELECT * FROM fr_sale_payment_stage WHERE contract_id=? ORDER BY id",contract)).isEqualTo(stages);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",projectId)).isEqualTo(versions);
        assertThat(jdbc.queryForMap("SELECT prepared_at,contract_date,contract_total_cents,first_cents FROM fr_eng_project WHERE id=?",projectId)).isEqualTo(preparation);
    }

    @Test void completedLegacyIndependentCommandRemainsReplayableWithoutNewProjectOrPlan() {
        jdbc.update("UPDATE fr_eng_project SET customer_id=NULL,sale_contract_id=NULL WHERE id=?",projectId);
        String oldKey=key();
        var cmd=new EngProjectService.CreateCommand("周建军庭院","周建军","武汉","13800138000",new BigDecimal("30"),1,null,true);
        var body=new LinkedHashMap<String,Object>();
        body.put("name",cmd.name());body.put("customer",cmd.customer());body.put("city",cmd.city());body.put("phone",cmd.phone());
        body.put("area","30");body.put("floors",1);body.put("parentProjectId",null);body.put("independent",true);
        commands.record(engineer,EngProjectService.AGGREGATE,projectId,com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),"eng-project-create",body,oldKey);
        var project=jdbc.queryForMap("SELECT * FROM fr_eng_project WHERE id=?",projectId);
        var versions=jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",projectId);
        assertThat(projects.create(engineer,cmd,oldKey)).containsEntry("id",projectId).containsEntry("saleContractId",null);
        assertThatThrownBy(()->projects.create(engineer,cmd,key())).hasMessageContaining("原工程办理增项");
        assertThat(jdbc.queryForMap("SELECT * FROM fr_eng_project WHERE id=?",projectId)).isEqualTo(project);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version",projectId)).isEqualTo(versions);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE company_id=?",Long.class,engineer.orgId())).isEqualTo(1);
    }

    @Test void signedContractNodeReferenceBeforeProjectCreationKeepsItsOriginalMeaning() {
        var source=signedCustomer("邓先生","13900008159");
        long stage=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("UPDATE fr_sale_contract SET payment_plan_mode='CUSTOM' WHERE id=?",source[1]);
        jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,customer_id,contract_id,stage,amount_cents,trigger_type,trigger_node_index) VALUES(?,?,?,?,'STAGE_1',100000,'NODE_COMPLETED',5)",stage,engineer.orgId(),source[0],source[1]);
        var stages=jdbc.queryForList("SELECT * FROM fr_sale_payment_stage WHERE contract_id=?",source[1]);
        long id=((Number)projects.create(engineer,new EngProjectService.CreateCommand("邓家乡墅","邓先生","武汉","13900008159",null,2,null),key()).get("id")).longValue();
        assertThat(jdbc.queryForObject("SELECT name FROM fr_eng_plan_node WHERE project_id=? AND node_index=5",String.class,id))
                .isEqualTo(EngTemplate.buildNodes(2).stream().filter(n->n.nodeIndex()==5).findFirst().orElseThrow().name());
        assertThat(jdbc.queryForList("SELECT * FROM fr_sale_payment_stage WHERE contract_id=?",source[1])).isEqualTo(stages);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_plan_version WHERE project_id=?",Long.class,id)).isEqualTo(1);
    }

    @Test void handoverFillsOnlyMissingCustomerAndContractAndRejectsConflictingOrIncrementOrigins() {
        var before=projects.detail(engineer,projectId);
        long customer=((Number)before.get("customerId")).longValue(),contract=((Number)before.get("saleContractId")).longValue(),commission=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        var nodes=jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",projectId);
        jdbc.update("UPDATE fr_eng_project SET customer_id=NULL,sale_contract_id=NULL,source_commission_id=? WHERE id=?",commission,projectId);
        assertThat(projects.receiveFromHandover(engineer,commission,customer,"周建军","武汉","13800138000",new BigDecimal("30"),1,engineer.userId(),"V2","",List.of(),contract,"V2")).isEqualTo(projectId);
        assertThat(projects.detail(engineer,projectId)).containsEntry("customerId",customer).containsEntry("saleContractId",contract);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",projectId)).isEqualTo(nodes);
        assertThatThrownBy(()->projects.receiveFromHandover(engineer,commission,customer+1,"周建军","武汉","13800138000",null,1,engineer.userId(),"V3","",List.of(),contract,"V3")).hasMessageContaining("不匹配");
        assertThatThrownBy(()->projects.receiveFromHandover(engineer,commission+1,customer,"周建军","武汉","13800138000",null,1,engineer.userId(),"V3","",List.of(),null,"V3")).hasMessageContaining("已签正式施工合同");
        jdbc.update("UPDATE fr_eng_project SET source_type='INCREMENT',parent_project_id=? WHERE id=?",projectId+1,projectId);
        assertThatThrownBy(()->projects.receiveFromHandover(engineer,commission,customer,"周建军","武汉","13800138000",null,1,engineer.userId(),"V3","",List.of(),contract,"V3")).hasMessageContaining("主工程关系");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE company_id=?",Long.class,engineer.orgId())).isEqualTo(1);
    }

    List<EngPlanService.NodeInput> input(LocalDate first){
        var rows=jdbc.queryForList("SELECT node_index,name FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",projectId);
        var result=new ArrayList<EngPlanService.NodeInput>();
        for(int i=0;i<rows.size();i++)result.add(new EngPlanService.NodeInput(((Number)rows.get(i).get("node_index")).intValue(),String.valueOf(rows.get(i).get("name")),first.plusDays(Math.max(0,i-1)),first.plusDays(Math.max(0,i-1))));
        return result;
    }
    long node(int index){return jdbc.queryForObject("SELECT id FROM fr_eng_plan_node WHERE project_id=? AND node_index=?",Long.class,projectId,index);}
    long asset(){long id=cn.hutool.core.util.IdUtil.getSnowflakeNextId();jdbc.update("INSERT INTO eng_test_asset VALUES(?,'ENG_SITE_PHOTO',TRUE,?)",id,engineer.orgId());return id;}
    @Test void formalStartHonorsCollectionGateAndPersistsEvidence(){
        plans.savePlan(engineer,projectId,input(today.minusDays(3)),key());
        jdbc.update("UPDATE fr_eng_project SET prepared_at=now(),customer_id=?,sale_contract_id=900 WHERE id=?",projectId,projectId);
        jdbc.update("INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents) VALUES(?,?,?,'SIGN_AFTER',10000)",cn.hutool.core.util.IdUtil.getSnowflakeNextId(),engineer.orgId(),projectId);
        var cmd=new EngPlanService.NodeRecordCommand(today,"场地交接完成，正式进场",asset(),false);
        assertThatThrownBy(()->plans.start(engineer,projectId,cmd,key())).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_plan_node WHERE id=?",String.class,node(1))).isEqualTo("PENDING");
        EngMaterialAndPlanGuardIntegrationTest.Config.STAGE_COLLECTED_MAP.put("SIGN_AFTER",10000L);
        plans.start(engineer,projectId,cmd,key());
        assertThat(jdbc.queryForObject("SELECT completed_at FROM fr_eng_plan_node WHERE id=?",LocalDate.class,node(1))).isEqualTo(today);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_site_record WHERE node_id=? AND completion=TRUE",Integer.class,node(1))).isEqualTo(1);
        assertThatThrownBy(()->plans.reopenNode(engineer,projectId,node(1),"调整",key())).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
    }
    @Test void delayPersistsOwnerHistoryAndBaselineAcrossPlanChanges(){
        LocalDate businessDate = EngProgress.today();
        plans.savePlan(engineer,projectId,input(businessDate.minusDays(3)),key());
        var cmd=new EngProgressService.DelayCommand("连续降雨",engineer.userId(),businessDate.plusDays(2),"排水后增加班组");
        String key=key();progress.save(engineer,projectId,node(2),cmd,key);progress.save(engineer,projectId,node(2),cmd,key);
        assertThat(jdbc.queryForObject("SELECT jsonb_array_length(delay_history) FROM fr_eng_plan_node WHERE id=?",Integer.class,node(2))).isEqualTo(1);
        assertThatThrownBy(()->progress.save(engineer,projectId,node(2),new EngProgressService.DelayCommand("降雨",99999L,businessDate,"排水"),key())).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        plans.savePlan(engineer,projectId,input(businessDate.plusDays(1)),key());
        assertThat(jdbc.queryForObject("SELECT baseline_end_date FROM fr_eng_plan_node WHERE id=?",LocalDate.class,node(2))).isEqualTo(businessDate.minusDays(3));
        assertThat(todos.list(engineer)).anyMatch(t->t.key().equals("fr-eng:delay:"+node(2))&&t.title().contains("延期3天"));
        jdbc.update("UPDATE fr_eng_plan_node SET status='DONE',completed_at=? WHERE id=?",businessDate,node(2));
        assertThat(todos.list(engineer)).noneMatch(t->t.key().equals("fr-eng:delay:"+node(2)));
        assertThat(jdbc.queryForObject("SELECT delay_reason FROM fr_eng_plan_node WHERE id=?",String.class,node(2))).isEqualTo("连续降雨");
        var review = new EngProgressService.DelayCommand("记录完工后的归因", engineer.userId(), null, "复盘排水安排");
        String reviewKey = key();
        progress.save(engineer,projectId,node(2),review,reviewKey);
        progress.save(engineer,projectId,node(2),review,reviewKey);
        assertThat(jdbc.queryForObject("SELECT completed_at FROM fr_eng_plan_node WHERE id=?",LocalDate.class,node(2)))
                .isEqualTo(businessDate);
        assertThat(jdbc.queryForObject("SELECT jsonb_array_length(delay_history) FROM fr_eng_plan_node WHERE id=?",Integer.class,node(2)))
                .isEqualTo(2);
        assertThat(todos.list(engineer)).noneMatch(t->t.key().equals("fr-eng:delay:"+node(2)));
    }
    @Test void revokedPersonnelCannotReceiveDelayWorkAndRecordedResponsibilitySurvives() {
        var assigned=fixture.post(engineer.orgId(),"engineer",engineer.teamId());
        var foreign=fixture.store();
        fixture.postFor(assigned.userId(),foreign.orgId(),"engineer",foreign.engineeringTeam());
        var finance=fixture.postFor(assigned.userId(),engineer.orgId(),"finance",null);
        jdbc.update("UPDATE fr_eng_project SET assigned_engineer_user_id=? WHERE id=?",assigned.userId(),projectId);
        var date=EngProgress.today();
        plans.savePlan(engineer,projectId,input(date.minusDays(3)),key());
        long id=node(2);
        var original=new EngProgressService.DelayCommand("现场复核",assigned.userId(),date.plusDays(2),"排水");
        var originalKey=key();
        progress.save(engineer,projectId,id,original,originalKey);
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now(),revoked_by=? WHERE id=?",engineer.userId(),assigned.postId());
        assertThat(progress.handlers(engineer,projectId)).extracting(r->r.get("id")).containsExactly(Long.toString(engineer.userId()));
        assertThatThrownBy(()->progress.save(engineer,projectId,id,original,key())).hasMessageContaining("有效工程任职");
        progress.save(engineer,projectId,id,original,originalKey);
        assertThat(todos.list(assigned)).noneMatch(item->item.key().equals("fr-eng:delay:"+id));
        assertThat(todos.list(finance)).noneMatch(item->item.key().equals("fr-eng:delay:"+id));
        var activeOwner=new EngProgressService.DelayCommand("无此岗位权限",engineer.userId(),date.plusDays(2),"排水");
        assertThatThrownBy(()->progress.save(assigned,projectId,id,activeOwner,key())).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThatThrownBy(()->progress.save(finance,projectId,id,activeOwner,key())).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThat(todos.list(engineer)).anyMatch(item->item.key().equals("fr-eng:delay:"+id));
        assertThat(jdbc.queryForObject("SELECT delay_history->0->>'ownerUserId' FROM fr_eng_plan_node WHERE id=?",String.class,id)).isEqualTo(Long.toString(assigned.userId()));
        progress.save(engineer,projectId,id,new EngProgressService.DelayCommand("继续复核",engineer.userId(),date.plusDays(3),"重新排水"),key());
        assertThat(jdbc.queryForObject("SELECT jsonb_array_length(delay_history) FROM fr_eng_plan_node WHERE id=?",Integer.class,id)).isEqualTo(2);
    }
    @Test void dailyMessagesAreDeduplicatedAndStopAfterCompletion(){
        plans.savePlan(engineer,projectId,input(today.minusDays(3)),key());
        reminders.scanAt(today);reminders.scanAt(today);
        Integer count=jdbc.queryForObject("SELECT count(*) FROM pf_message WHERE sender_domain='fr-eng-progress' AND object_id=?",Integer.class,projectId);
        assertThat(count).isGreaterThan(0);
        assertThat(jdbc.queryForObject("SELECT count(DISTINCT dedupe_key) FROM pf_message WHERE sender_domain='fr-eng-progress' AND object_id=?",Integer.class,projectId)).isEqualTo(count);
        jdbc.update("UPDATE fr_eng_plan_node SET status='DONE',completed_at=? WHERE project_id=?",today,projectId);
        reminders.scanAt(today.plusDays(1));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_message WHERE sender_domain='fr-eng-progress' AND object_id=?",Integer.class,projectId)).isEqualTo(count);
    }
    @Test void aProjectManagersNameDoesNotBecomeAnUnrecordedDelayAssignment() {
        var directory=cn.iocoder.yudao.module.franchise.test.FakeSystemDirectory.INSTANCE;
        long managerId=directory.createUser("原项目经理","13600000111",engineer.teamId());
        var manager=fixture.postFor(managerId,engineer.orgId(),"project-manager",engineer.teamId());
        long assignedId=directory.createUser("现场工程师","13600000222",engineer.teamId());
        fixture.postFor(assignedId,engineer.orgId(),"engineer",engineer.teamId());
        jdbc.update("UPDATE fr_eng_project SET manager_user_id=?,assigned_engineer_user_id=? WHERE id=?",managerId,assignedId,projectId);
        currentPost.use(manager);
        LocalDate date=EngProgress.today();
        plans.savePlan(manager,projectId,input(date.minusDays(3)),key());
        plans.savePlan(manager,projectId,input(date.plusDays(2)),key());
        long nodeId=node(2);
        var before=(List<Map<String,Object>>)projects.detail(manager,projectId).get("nodes");
        assertThat(before).anySatisfy(row->assertThat(row).containsEntry("id",nodeId)
                .containsEntry("delayOwnerUserId",null).containsEntry("delayOwnerName","").containsEntry("recoveryDate",null));
        progress.save(manager,projectId,nodeId,new EngProgressService.DelayCommand("雨水积压",assignedId,date.plusDays(3),"排水后复核"),key());
        var after=(List<Map<String,Object>>)projects.detail(manager,projectId).get("nodes");
        assertThat(after).anySatisfy(row->assertThat(row).containsEntry("id",nodeId).containsEntry("delayOwnerUserId",assignedId)
                .containsEntry("delayOwnerName","现场工程师").containsEntry("recoveryDate",date.plusDays(3)));
    }
    @Test void cameraBindingPlaybackAndIsolationKeepAddressesOutOfListsAndAudit(){
        String url="https://video.example.com/site/live.m3u8?token=secret";
        var cmd=new EngCameraService.CameraCommand(null,"东侧施工区","入口立杆",url,true);String key=key();
        var rows=cameras.save(engineer,projectId,cmd,key);cameras.save(engineer,projectId,cmd,key);
        assertThat(rows).hasSize(1);assertThat(rows.toString()).doesNotContain("secret").doesNotContain("stream_url");
        long camera=Long.parseLong(String.valueOf(rows.get(0).get("id")));
        assertThat(cameras.playback(engineer,projectId,camera).get("url")).isEqualTo(url);
        var stranger=fixture.post(engineer.orgId(),"engineer",engineer.teamId());
        assertThatThrownBy(()->cameras.playback(stranger,projectId,camera)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        var other=fixture.store();var cross=fixture.post(other.orgId(),"engineer",other.engineeringTeam());
        assertThatThrownBy(()->cameras.list(cross,projectId)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        cameras.save(engineer,projectId,new EngCameraService.CameraCommand(camera,"东侧施工区","入口立杆","",false),key());
        assertThatThrownBy(()->cameras.playback(engineer,projectId,camera)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT stream_url FROM fr_eng_camera WHERE id=?",String.class,camera)).isEqualTo(url);
    }
}

