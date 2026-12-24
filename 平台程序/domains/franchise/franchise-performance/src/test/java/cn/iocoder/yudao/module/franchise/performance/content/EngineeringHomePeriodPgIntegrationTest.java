package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.franchise.performance.controller.admin.EngineeringHomePeriodController;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class EngineeringHomePeriodPgIntegrationTest extends FranchisePgIntegrationTest {
    private static final String TODAY = "2026-03-01";
    @Resource JdbcTemplate jdbc;

    private EngineeringHomePeriodService home() {
        // Still February in UTC, already the first of March in Shanghai.
        return new EngineeringHomePeriodService(jdbc,new HomeMetricsService(jdbc),
                Clock.fixed(Instant.parse("2026-02-28T16:00:00Z"),ZoneOffset.UTC));
    }

    @Test @Transactional
    void samePlannedCohortUsesOriginalDatesAndCountsLateActualCompletion() throws Exception {
        schema();
        var engineer = fixture.post(fixture.store().orgId(),"engineer",null);
        var peer = fixture.post(engineer.orgId(),"project-manager",null);
        var other = fixture.post(fixture.store().orgId(),"engineer",null);
        project(11,engineer,null,1L,1,"IN_PROGRESS");
        project(12,peer,engineer.userId(),2L,1,"ARCHIVED");
        project(13,peer,null,3L,1,"IN_PROGRESS");
        project(14,other,engineer.userId(),4L,1,"IN_PROGRESS");
        project(15,engineer,null,5L,1,"PENDING_START");
        var org=engineer.orgId();
        jdbc.update("""
            INSERT INTO fr_eng_plan_node(id,company_id,project_id,name,node_index,status,baseline_end_date,end_date,completed_at) VALUES
            (101,?,11,'延期后实际完成',1,'DONE','2026-02-23','2026-03-08','2026-03-01'),
            (102,?,11,'恢复计划已推迟',2,'IN_PROGRESS','2026-02-24','2026-03-08',NULL),
            (103,?,11,'今天计划到期',3,'PENDING',NULL,'2026-03-01',NULL),
            (104,?,11,'尚未到期',4,'PENDING','2026-03-02','2026-03-02',NULL),
            (105,?,11,'没有计划',5,'PENDING',NULL,NULL,NULL),
            (106,?,11,'完成日期待核',6,'DONE','2026-02-25','2026-02-25',NULL),
            (107,?,11,'错误未来完成',7,'DONE','2026-02-28','2026-02-28','2026-03-02'),
            (108,?,12,'已交付的原节点',1,'DONE','2026-02-28','2026-02-28','2026-02-28'),
            (109,?,12,'归档孤立节点',2,'PENDING','2026-02-25','2026-02-25',NULL),
            (110,?,13,'同店他人项目',1,'PENDING','2026-03-01','2026-03-01',NULL),
            (111,?,14,'跨店同工程人',1,'PENDING','2026-03-01','2026-03-01',NULL),
            (112,?,11,'重开旧节点',8,'IN_PROGRESS','2026-02-27','2026-03-08','2026-02-28')
            """,org,org,org,org,org,org,org,org,org,org,other.orgId(),org);
        var service=home();
        var week=service.home(engineer,"week");
        assertThat(week).containsEntry("startDate","2026-02-23").containsEntry("asOf",TODAY)
                .containsEntry("endDateExclusive","2026-03-02").doesNotContainKey("current");
        assertThat(map(week.get("metrics"))).containsEntry("materialBudget","NO_COMPARABLE_BUDGET");
        assertThat(map(map(week.get("metrics")).get("nodes"))).containsEntry("planned",7L)
                .containsEntry("completed",2L).containsEntry("overdue",2L);
        assertThat(service.home(engineer,"year")).containsEntry("startDate","2026-01-01");
        assertThat(service.home(engineer,"month")).containsEntry("startDate",TODAY);
        assertThat(map(service.home(engineer,"day").get("metrics")).get("nodes")).isEqualTo(Map.of("planned",1L,"completed",0L,"overdue",0L));
        var overdue=service.detail(engineer,"week",TODAY,"overdueNodes",1);
        assertThat(rows(overdue)).extracting(row->row.get("id")).containsExactly("112","102");
        var completed=service.detail(engineer,"week",TODAY,"nodeCompletion",1);
        assertThat(rows(completed)).filteredOn(row->row.get("completedOn")!=null)
                .extracting(row->row.get("id")).containsExactly("108","101");
        assertThat(map(service.record(engineer,"week",TODAY,"nodeCompletion",11,103,null,null).get("row")))
                .containsEntry("legacyPlan",true).containsEntry("dueOn",TODAY);
        for(long id:new long[]{101,104,105,106,107,108,109,110,111}) {
            assertThatThrownBy(()->service.record(engineer,"week",TODAY,"overdueNodes",11,id,null,null))
                    .isInstanceOf(ServiceException.class);
        }
        jdbc.update("UPDATE fr_eng_plan_node SET status='DONE',completed_at=DATE '2026-03-01' WHERE id=102");
        assertThatThrownBy(()->service.record(engineer,"week",TODAY,"overdueNodes",11,102,null,null)).isInstanceOf(ServiceException.class);
        for(String bad:List.of("2026-02-29","2026-3-1","2026-03-02","2026-03-01Z","0000-01-01")){
            assertThatThrownBy(()->service.detail(engineer,"week",bad,"nodeCompletion",1)).isInstanceOf(ServiceException.class);
        }
        assertThatThrownBy(()->service.home(fixture.post(org,"boss",null),"month")).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->service.home(engineer,"quarter")).isInstanceOf(ServiceException.class);
        currentPost.use(engineer);
        var mvc=MockMvcBuilders.standaloneSetup(new EngineeringHomePeriodController(currentPost,service)).build();
        mvc.perform(get("/franchise/home/engineering-period"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.range").value("month"));
        mvc.perform(get("/franchise/home/engineering-period/metrics/nodeCompletion")
                        .param("range","week").param("asOf",TODAY))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.summary.planned").value(7));
        mvc.perform(get("/franchise/home/engineering-period/metrics/nodeCompletion").param("range","week"))
                .andExpect(status().isBadRequest());
    }

    @Test @Transactional
    void dueAmountAndOriginalStageExcludeEstimatesFutureCashAndUnverifiableSources() throws Exception {
        schema();
        var me=fixture.post(fixture.store().orgId(),"project-manager",null);
        var colleague=fixture.post(me.orgId(),"engineer",null);
        var other=fixture.post(fixture.store().orgId(),"engineer",null);
        long org=me.orgId();
        project(21,me,null,1L,2,"IN_PROGRESS");
        project(22,colleague,me.userId(),2L,1,"DELIVERED");
        project(23,me,null,3L,1,"IN_PROGRESS");
        project(24,colleague,null,3L,1,"IN_PROGRESS"); // hidden duplicate contract invalidates the first link too
        project(25,colleague,null,4L,1,"IN_PROGRESS");
        project(26,other,me.userId(),5L,1,"IN_PROGRESS");
        project(27,me,null,6L,1,"IN_PROGRESS");
        project(28,me,null,null,1,"IN_PROGRESS");
        project(29,me,null,7L,1,"IN_PROGRESS");
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=DATE '2026-02-10' WHERE id BETWEEN 21 AND 29");
        jdbc.update("UPDATE fr_eng_project SET customer_id=279,payment_plan_version=1 WHERE id=27");
        jdbc.update("""
            INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date,payment_plan_version) VALUES
            (1,?,101,'SIGNED','2026-02-04',2),(2,?,102,'SIGNED','2026-02-04',1),
            (3,?,103,'SIGNED','2026-02-04',1),(4,?,104,'SIGNED','2026-02-04',1),
            (5,?,105,'SIGNED','2026-02-04',1),(6,?,106,'SIGNED','2026-02-04',1),
            (7,?,107,'VOIDED','2026-02-04',1)
            """,org,org,org,org,other.orgId(),org,org);
        jdbc.update("""
            INSERT INTO fr_eng_plan_node(id,company_id,project_id,name,node_index,status,milestone,baseline_end_date,end_date,completed_at) VALUES
             (200,?,21,'实际开工',1,'DONE','START','2026-02-10','2026-02-10','2026-02-10'),
             (201,?,21,'节点实际完成',2,'DONE','TOPPING','2026-02-12','2026-02-25','2026-02-26'),
             (202,?,21,'未来施工',3,'PENDING',NULL,'2026-02-28','2026-02-28',NULL),
             (203,?,22,'另一项目已完成',1,'DONE','START','2026-02-10','2026-02-10','2026-02-10')
            """,org,org,org,org);
        jdbc.update("INSERT INTO fr_eng_closure VALUES (?,22,'2026-03-01',101,102,'交付人')",org);
        term(org,301,1,2,10000,"DATE",null,"2026-02-25",false);
        term(org,302,1,2,8000,"NODE_COMPLETED",2,null,false);
        term(org,303,1,2,8000,"NODE_COMPLETED",3,null,false);
        term(org,304,1,2,999,"BEFORE_START",null,null,false);
        term(org,305,1,2,999,"DATE",null,"2026-03-02",false);
        term(org,306,2,1,3000,"DATE",null,"2026-02-27",true);
        term(org,307,1,1,999,"DATE",null,"2026-03-01",false); // stale stage version
        term(org,308,3,1,999,"DATE",null,"2026-03-01",false);
        term(org,309,4,1,999,"DATE",null,"2026-03-01",false);
        term(other.orgId(),310,5,1,999,"DATE",null,"2026-03-01",false);
        term(org,311,6,1,999,"DATE",null,"2026-03-01",false); // mismatched project/customer
        term(org,312,7,1,999,"DATE",null,"2026-03-01",false); // voided contract
        term(org,313,1,2,999,"DATE",null,"2026-02-27",false); // original receipt missing date
        term(org,314,1,2,4000,"DATE",null,"2026-03-01",false); // fully paid later restored by dated refund
        term(org,315,1,2,999,"DATE",null,"2026-02-26",true); // no formal delivery
        term(org,316,1,2,999,"MANUAL",null,null,false);
        term(org,317,1,2,8000,"DATE",null,"2026-02-25",false); // equal amount, distinct original
        term(org,318,1,2,1100,"ON_SIGN",null,null,false); // counts in month, not week
        term(org,320,1,2,1500,"DATE",null,"2026-02-26",false);
        jdbc.update("UPDATE fr_sale_payment_stage SET status='SETTLED' WHERE id IN (314,320)");
        term(org,319,2,1,1300,"ON_FINISH",null,null,false); // actual final completion was outside the week
        jdbc.update("""
             INSERT INTO fr_fin_receipt(id,company_id,project_id,customer_id,amount_cents,status,received_date)
             VALUES (501,?,21,101,5000,'已登记','2026-02-20'),
                    (502,?,21,101,700,'已登记','2026-03-02'),
                    (503,?,21,101,1000,'待登记','2026-03-01'),
                    (504,?,21,101,1000,'已登记','2026-02-27'),
                    (505,?,21,101,999,'已登记',NULL),
                    (506,?,21,101,4000,'已登记','2026-02-27')
             """,org,org,org,org,org,org);
        for(long[] link:new long[][]{{301,501,4000},{301,502,700},{301,503,1000},{301,504,1000},{313,505,999},{314,506,4000}}){
            jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES (?,1,?,?,?)",org,link[0],link[1],link[2]);
        }
        jdbc.update("INSERT INTO fr_fin_fund_movement VALUES (?,'TRANSFER',504,NULL)",org);
        jdbc.update("""
            INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction)
            VALUES (601,?,501,800,'已核实','2026-03-01','client'),
                   (602,?,501,600,'已核实','2026-03-02','client'),
                   (603,?,501,550,'已核实','2026-03-01','expense'),
                   (604,?,506,300,'已核实','2026-03-01','client')
            """,org,org,org,org);
        jdbc.update("INSERT INTO fr_sale_collection_declaration VALUES (?,301,2000,'PENDING')",org);
        jdbc.update("INSERT INTO fr_eng_collection_term VALUES (?,28,'START',70000,now(),700)",org);
        var service=home();
        var week=service.home(me,"week");
        var cash=map(map(week.get("metrics")).get("unreceived"));
        assertThat(cash).containsEntry("amountCents","26100").containsEntry("total",5L).containsEntry("reviewCount",2L);
        var data=service.detail(me,"week",TODAY,"unreceived",1);
        assertThat(data.get("summary")).isEqualTo(cash);
        assertThat(rows(data)).extracting(row->row.get("id")).containsExactly("306","314","302","301","317");
        assertThat(map(service.record(me,"week",TODAY,"unreceived",21,301,1L,2).get("row")))
                .containsEntry("amountCents","6800").containsEntry("planVersion",2)
                .containsEntry("contractId","1");
        for(long bad:new long[]{303,304,305,307,308,309,310,311,312,313,315,316,318,319,320}){
            assertThatThrownBy(()->service.record(me,"week",TODAY,"unreceived",21,bad,1L,2)).isInstanceOf(ServiceException.class);
        }
        assertThatThrownBy(()->service.record(other,"week",TODAY,"unreceived",21,301,1L,2)).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->service.record(me,"week",TODAY,"unreceived",21,301,2L,2)).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->service.record(me,"week",TODAY,"unreceived",21,301,1L,1)).isInstanceOf(ServiceException.class);
        jdbc.update("UPDATE fr_eng_project SET manager_user_id=? WHERE id=21",colleague.userId());
        assertThatThrownBy(()->service.record(me,"week",TODAY,"unreceived",21,301,1L,2)).isInstanceOf(ServiceException.class);
        currentPost.use(me);
        var mvc=MockMvcBuilders.standaloneSetup(new EngineeringHomePeriodController(currentPost,service)).build();
        mvc.perform(get("/franchise/home/engineering-period/metrics/unreceived/record")
                    .param("range","week").param("asOf",TODAY).param("projectId","22").param("id","306")
                    .param("contractId","2").param("planVersion","1"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.row.dueOn").value(TODAY));
    }

    @Test @Transactional
    void currentStatesKeepTheOriginalReceivingAndPagesShareOneOrderedCohort() throws Exception {
        schema();
        var me=fixture.post(fixture.store().orgId(),"engineer",null);
        var peer=fixture.post(me.orgId(),"engineer",null);
        long org=me.orgId();
        project(31,me,null,null,1,"IN_PROGRESS");
        project(32,me,null,null,1,"PENDING_START");
        project(33,peer,null,null,1,"PENDING_START");
        jdbc.update("INSERT INTO fr_customer(id,company_id,name) VALUES (71,?,'待接收客户'),(72,?,'未处理的业务')",org,org);
        // The test directory creates departments in memory; the legacy receiving SQL verifies the real tenant row.
        jdbc.update("INSERT INTO system_dept(id,name,status,deleted,tenant_id) VALUES(?,'工程统计门店',0,0,1) ON CONFLICT(id) DO NOTHING",org);
        long tenant=jdbc.queryForObject("SELECT tenant_id FROM system_dept WHERE id=?",Long.class,org);
        jdbc.update("""
            INSERT INTO fr_customer_engineering_handover VALUES
              (81,?,?,71,1,'PENDING',?,now()),(82,?,?,71,2,'PENDING',?,now()),
              (83,?,?,72,1,'PENDING',?,now()),(84,?,?,72,2,'RETURNED',?,now())
            """,tenant,org,me.userId(),tenant,org,me.userId(),
                tenant,org,me.userId(),tenant,org,me.userId());
        jdbc.update("INSERT INTO fr_commission VALUES (90,?,71,'业务移交',2)",org);
        jdbc.update("INSERT INTO fr_commission_handover VALUES (91,?,90,1,'PENDING',?,now()),(92,?,90,2,'PENDING',?,now())",
                org,me.userId(),org,me.userId());
        jdbc.update("""
            INSERT INTO fr_eng_plan_node(id,company_id,project_id,name,node_index,status,baseline_end_date,end_date)
            SELECT 350+n,?,31,'同名节点',n,'PENDING','2026-02-25','2026-03-02' FROM generate_series(1,32) n
            """,org);
        var service=home();
        var before=service.current(me);
        assertThat(map(before.get("current"))).containsEntry("building",1L).containsEntry("preparing",1L).containsEntry("receiving",2L);
        assertThat(service.home(me,"day")).doesNotContainKey("current");
        assertThat(service.current(me)).isEqualTo(before);
        assertThat(map(service.current(peer).get("current"))).containsEntry("receiving",0L);
        var one=service.detail(me,"week",TODAY,"overdueNodes",1);
        var two=service.detail(me,"week",TODAY,"overdueNodes",2);
        assertThat(rows(one)).hasSize(30);
        assertThat(rows(two)).hasSize(2).noneMatch(rows(one)::contains);
        assertThat(two.get("summary")).isEqualTo(one.get("summary"));
        assertThat(rows(service.detail(me,"week",TODAY,"overdueNodes",3))).isEmpty();
        assertThatThrownBy(()->service.detail(me,"week",TODAY,"materialBudget",1)).isInstanceOf(ServiceException.class);
        currentPost.use(me);
        var mvc=MockMvcBuilders.standaloneSetup(new EngineeringHomePeriodController(currentPost,service)).build();
        mvc.perform(get("/franchise/home/engineering-period/current"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.current.receiving").value(2));
    }

    @Test @Transactional
    void actualStartAndRoofDatesDriveNewTermsWithoutPlanDates() {
        schema();
        var me=fixture.post(fixture.store().orgId(),"project-manager",null);
        long org=me.orgId();
        project(21,me,null,1L,2,"PENDING_START");
        jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date,payment_plan_version) VALUES(1,?,101,'SIGNED','2026-02-04',2)",org);
        term(org,301,1,2,10000,"ON_START",null,"2026-02-23",false);
        term(org,302,1,2,8000,"ON_TOPPING",null,"2026-02-24",false);
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,name,node_index,status,milestone,baseline_end_date,end_date,completed_at)
                VALUES(201,?,21,'主体封顶',8,'DONE','TOPPING','2026-02-24','2026-02-25','2026-02-27')
                """,org);
        var service=home();
        assertThat(rows(service.detail(me,"week",TODAY,"unreceived",1))).isEmpty();
        jdbc.update("UPDATE fr_eng_project SET actual_start_at='2026-02-25',status='IN_PROGRESS' WHERE id=21");
        assertThat(rows(service.detail(me,"week",TODAY,"unreceived",1))).extracting(r->r.get("id"))
                .containsExactly("302","301");
        assertThat(map(service.record(me,"week",TODAY,"unreceived",21,301,1L,2).get("row")))
                .containsEntry("dueOn","2026-02-25");
        assertThat(map(service.record(me,"week",TODAY,"unreceived",21,302,1L,2).get("row")))
                .containsEntry("dueOn","2026-02-27");
        jdbc.update("UPDATE fr_eng_plan_node SET completed_at='2026-02-24' WHERE id=201");
        assertThat(rows(service.detail(me,"week",TODAY,"unreceived",1))).extracting(r->r.get("id")).containsExactly("301");
        jdbc.update("UPDATE fr_eng_project SET payment_plan_version=1 WHERE id=21");
        assertThat(rows(service.detail(me,"week",TODAY,"unreceived",1))).isEmpty();
    }

    private void project(long id,PostSnapshot owner,Long assigned,Long contract,int version,String status){
        jdbc.update("""
            INSERT INTO fr_eng_project(id,company_id,customer_id,sale_contract_id,manager_user_id,
                 assigned_engineer_user_id,name,status,source_type,payment_plan_version)
            VALUES (?,?,?,?,?,?,'合成同名工程',?,'MANUAL',?)
            """,id,owner.orgId(),contract==null?null:100+contract,contract,owner.userId(),assigned,status,version);
    }
    private void term(long org,long id,long contract,int plan,long cents,String trigger,Integer node,String due,boolean delivery){
        jdbc.update("""
            INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,customer_id,amount_cents,status,
                   stage,label,sequence,plan_version,trigger_type,trigger_node_index,due_date,after_delivery)
            VALUES (?,?,?,?,?,'PENDING',?, '相同的合同期次名称', 1,?,?,?,CAST(? AS date),?)
            """,id,org,contract,100+contract,cents,"STAGE_"+id,plan,trigger,node,due,delivery);
    }

    @SuppressWarnings("unchecked")
    private static Map<String,Object> map(Object value) { return (Map<String,Object>)value; }
    @SuppressWarnings("unchecked")
    private static List<Map<String,Object>> rows(Map<String,Object> data) { return (List<Map<String,Object>>)data.get("rows"); }

    private void schema() {
        // Only this transaction sees the synthetic writer facts. The performance module owns no writer schema.
        jdbc.execute("""
           CREATE TEMP TABLE fr_customer(id bigint,company_id bigint,name text,summary text);
           CREATE TEMP TABLE fr_commission(id bigint,company_id bigint,customer_id bigint,customer_name text,handover_version int);
           CREATE TEMP TABLE fr_commission_handover(id bigint,company_id bigint,commission_id bigint,version int,status text,manager_user_id bigint,create_time timestamptz);
           CREATE TEMP TABLE fr_customer_engineering_handover(id bigint,tenant_id bigint,company_id bigint,customer_id bigint,version int,status text,manager_user_id bigint,created_at timestamptz);
           CREATE TEMP TABLE pf_command_event(domain text,aggregate_type text,aggregate_id bigint,org_id bigint,revision bigint,command text,occurred_at timestamptz);
           CREATE TEMP TABLE fr_fin_fund_movement(company_id bigint,kind text,receipt_id bigint,payment_id bigint);
           CREATE TEMP TABLE fr_fin_receipt(id bigint,company_id bigint,amount_cents bigint,status text,received_date date,name text,source_type text,source_ref text,
               deleted boolean DEFAULT false, book_id bigint,customer_id bigint,project_id bigint,transaction_no text,voucher_file_id bigint,method text DEFAULT 'bank');
           CREATE TEMP TABLE fr_fin_payment(id bigint,company_id bigint,payable_id bigint,amount_cents bigint,pending_link_cents bigint,status text,pay_date date,funding_type text,
               operator_user_id bigint,voided_at timestamptz,deleted boolean DEFAULT false,project_id bigint,transaction_no text,voucher_file_id bigint);
           CREATE TEMP TABLE fr_fin_refund(id bigint,company_id bigint,receipt_id bigint,payment_id bigint,amount_cents bigint,status text,date date,
               replaced_by_id bigint,refund_direction text,funding_type text,deleted boolean DEFAULT false,transaction_no text,voucher_file_id bigint,reason text);
           CREATE TEMP TABLE fr_fin_payable(id bigint,company_id bigint,total_cents bigint,source_type text,source_ref text,
               due_date date,recipient text,status text,deleted boolean DEFAULT false,project_id bigint,customer_id bigint,stage text);
           CREATE TEMP TABLE fr_fin_purchase_allocation(company_id bigint,payment_id bigint,transaction_no text);
           CREATE TEMP TABLE fr_sale_contract(id bigint,company_id bigint,customer_id bigint,status text,deleted boolean DEFAULT false,signed_date date,payment_plan_version int,total_cents bigint);
           CREATE TEMP TABLE fr_sale_payment_stage(id bigint,company_id bigint,contract_id bigint,amount_cents bigint,deleted boolean DEFAULT false,due_date date,customer_id bigint,
               stage text,status text,label text,sequence int,plan_version int,trigger_type text,trigger_node_index int,after_delivery boolean);
           CREATE TEMP TABLE fr_sale_stage_receipt(company_id bigint,contract_id bigint,stage_id bigint,receipt_id bigint,amount_cents bigint);
           CREATE TEMP TABLE fr_sale_stage_before_change(company_id bigint,stage_id bigint,contract_revision bigint,effective_on date,amount_cents bigint,due_date date,deleted boolean);
           CREATE TEMP TABLE fr_sale_collection_declaration(company_id bigint,stage_id bigint,amount_cents bigint,status text);
           CREATE TEMP TABLE fr_eng_project(id bigint,company_id bigint,sale_contract_id bigint,customer_id bigint,source_commission_id bigint,name text,
               customer_name text,manager_user_id bigint,assigned_engineer_user_id bigint,parent_project_id bigint,status text,source_type text,
               actual_start_at date,payment_plan_version int,create_time timestamptz DEFAULT now());
           CREATE TEMP TABLE fr_eng_collection_term(company_id bigint,project_id bigint,stage text,amount_cents bigint,create_time timestamptz,id bigint);
           CREATE TEMP TABLE fr_eng_collection(company_id bigint,project_id bigint,stage text,amount_cents bigint,receipt_id bigint,occurred_at date,id bigint);
           CREATE TEMP TABLE fr_eng_plan_node(id bigint,company_id bigint,project_id bigint,name text,milestone text,status text,node_index int,start_date date,
               end_date date,baseline_end_date date,completed_at date);
           CREATE TEMP TABLE fr_eng_closure(company_id bigint,project_id bigint,delivered_at date,delivered_by bigint,file_asset_id bigint,recipient text);
           """);
    }
}
