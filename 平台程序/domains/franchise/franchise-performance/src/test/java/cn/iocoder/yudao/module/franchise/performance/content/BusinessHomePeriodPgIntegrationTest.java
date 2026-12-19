package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.franchise.performance.controller.admin.BusinessHomePeriodController;
import cn.iocoder.yudao.module.franchise.performance.controller.admin.OwnerHomePeriodController;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.OrgService;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class BusinessHomePeriodPgIntegrationTest extends FranchisePgIntegrationTest {
    @Resource JdbcTemplate jdbc;
    @Resource OrgService orgService;
    @Resource StaffPostService staffPosts;

    private final LocalDate anchor = LocalDate.of(2026, 3, 1);
    private BusinessHomePeriod window(String kind) {
        // A Sunday immediately after a new month; requests return the original date bounds even on Monday.
        return BusinessHomePeriod.at(kind, anchor.toString(), anchor.plusDays(1));
    }

    @Test
    void shanghaiCalendarRangesStopAfterAnchorAndRejectInvalidOrFutureDates() {
        assertThat(window("day").startDate()).isEqualTo("2026-03-01");
        assertThat(window("week").startDate()).isEqualTo("2026-02-23");
        assertThat(window("month").startDate()).isEqualTo("2026-03-01");
        assertThat(window("year").startDate()).isEqualTo("2026-01-01");
        assertThat(window("week").endDateExclusive()).isEqualTo("2026-03-02");
        var monday = BusinessHomePeriod.at("week", "2026-03-02", anchor.plusDays(1));
        assertThat(monday.startDate()).isEqualTo("2026-03-02");
        assertThat(monday.endDateExclusive()).isEqualTo("2026-03-03");
        var leap = BusinessHomePeriod.at("month", "2024-02-29", anchor);
        assertThat(leap.endDateExclusive()).isEqualTo("2024-03-01");
        var newYear = BusinessHomePeriod.at("week", "2026-01-01", anchor);
        assertThat(newYear.startDate()).isEqualTo("2025-12-29");
        for (String invalid : List.of("", "2026-3-1", "2026-02-29", "2026-03-02", "2026-03-01Z", "0000-01-01")) {
            assertThatThrownBy(() -> BusinessHomePeriod.at("day", invalid, anchor)).isInstanceOf(ServiceException.class);
        }
        assertThatThrownBy(() -> BusinessHomePeriod.at("quarter", anchor.toString(), anchor)).isInstanceOf(ServiceException.class);
    }

    @Test @Transactional
    void rangeCardsDetailsAndOriginalCashUseTheSameAuthorizedFacts() throws Exception {
        schema();
        jdbc.execute("SET LOCAL TIME ZONE 'UTC'");
        var store = fixture.store();
        var sales = fixture.post(store.orgId(), "sales", store.salesTeamA());
        var partner = fixture.post(store.orgId(), "sales", store.salesTeamB());
        var other = fixture.post(fixture.store().orgId(), "sales", null);
        long org=sales.orgId(), me=sales.userId(), team=store.salesTeamA();
        jdbc.update("""
            INSERT INTO fr_customer(id,company_id,name,owner_user_id,team_id,create_time,last_follow_at,next_visit_date) VALUES
             (1,?,'旧签约',?,?,'2026-01-04 16:00+00',now(),current_date-1),
             (2,?,'边界客户一',?,?,'2026-02-22 16:00+00',now(),current_date-2),
             (3,?,'边界客户二',?,?,'2026-02-28 16:00+00',now(),current_date+30),
             (4,?,'超出区间',?,?,'2026-03-01 16:00+00',now(),current_date+30),
             (5,?,'同店其他岗',?,?,'2026-02-22 16:00+00',now(),current_date+30),
             (6,?,'跨店同名',?,?,'2026-02-22 16:00+00',now(),current_date-1)
            """,org,me,team,org,me,team,org,me,team,org,me,team,org,partner.userId(),store.salesTeamB(),
                other.orgId(),me,team);
        jdbc.update("""
            INSERT INTO fr_sale_contract(id,company_id,customer_id,total_cents,status,signed_date,deleted) VALUES
             (200,?,1,1000000,'SIGNED','2026-02-20',false),
             (201,?,2,65000000,'SIGNED','2026-02-25',false),
             (202,?,3,65000000,'SIGNED','2026-03-01',false),
             (203,?,3,9000000,'VOIDED','2026-02-28',false),
             (204,?,3,8000000,'SIGNED','2026-03-01',true),
             (205,?,4,8000000,'SIGNED','2026-03-02',false),
             (206,?,5,65000000,'SIGNED','2026-03-01',false),
             (207,?,6,65000000,'SIGNED','2026-03-01',false)
            """,org,org,org,org,org,org,org,other.orgId());
        // Multiple signed-contract events and a schedule revision do not become extra signed rows.
        jdbc.update("""
            INSERT INTO pf_command_event(domain,aggregate_type,aggregate_id,org_id,revision,command,occurred_at,id)
            VALUES ('franchise','fr-sale-contract',201,?,1,'sale-contract-sign','2026-02-25 10:10+08',91),
                   ('franchise','fr-sale-contract',201,?,2,'sale-payment-plan-amend','2026-02-28 13:10+08',92)
            """,org,org);
        jdbc.update("""
            INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,customer_id,stage,amount_cents)
            VALUES (300,?,200,1,'SIGN_AFTER',1000000),(301,?,206,5,'SIGN_AFTER',1000000)
            """,org,org);
        jdbc.update("""
            INSERT INTO fr_fin_receipt(id,company_id,customer_id,name,amount_cents,status,received_date,source_type,source_ref)
            VALUES (501,?,1,'原合同实收',200000,'已登记','2026-02-24','business','sale:200'),
                   (502,?,1,'同额无合同归属',200000,'已登记','2026-02-24','manual',NULL),
                   (503,?,5,'同额其他业务员',200000,'已登记','2026-02-24','business','sale:206'),
                   (504,?,1,'期外原合同实收',200000,'已登记','2026-02-22','business','sale:200')
            """,org,org,org,org);
        jdbc.update("""
            INSERT INTO fr_sale_stage_receipt(company_id,contract_id,stage_id,receipt_id,amount_cents)
            VALUES (?,200,300,501,200000),(?,206,301,503,200000),(?,200,300,504,200000)
            """,org,org,org);
        jdbc.update("""
            INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction,replaced_by_id)
            VALUES (601,?,501,5000,'已核实','2026-03-01','client',NULL),
                   (602,?,501,8000,'已核实','2026-03-01','client',601),
                   (603,?,501,1000,'已核实','2026-03-02','client',NULL)
            """,org,org,org);
        jdbc.update("INSERT INTO fr_customer_workflow VALUES (71,?,2,'ACTIVE'),(72,?,3,'ACTIVE')",org,org);
        jdbc.update("""
            INSERT INTO fr_customer_workflow_step VALUES (71,?,'INTRODUCTION','COMPLETED','2026-02-27'),
                   (72,?,'INTRODUCTION','DRAFT','2026-03-01'),(72,?,'INVITATION','COMPLETED','2026-03-01')
            """,org,org,org);
        jdbc.update("""
            INSERT INTO fr_customer_follow VALUES (2,?,'VISIT','2026-03-01'),(2,?,'VISIT','2026-02-25'),
                (3,?,'FOLLOW','2026-03-01'),(5,?,'VISIT','2026-03-01'),(6,?,'VISIT','2026-03-01')
            """,org,org,org,org,other.orgId());
        jdbc.update("""
            INSERT INTO fr_content_publication VALUES (81,?,'已回填一','wechat','published','2026-02-22 16:00+00',?,92),
               (82,?,'期末已回填','douyin','published','2026-02-28 16:00+00',?,93),
               (83,?,'回执还没登记','douyin','verify','2026-02-28 16:00+00',?,94),
               (84,?,'期后回填','wechat','published','2026-03-01 16:00+00',?,95)
            """,org,me,org,me,org,me,org,me);
        var home = new HomeMetricsService(jdbc);
        var week=window("week");
        var board=home.businessHome(sales,week,true);
        assertThat(board).containsEntry("range","week").containsEntry("startDate","2026-02-23")
                .containsEntry("asOf","2026-03-01").containsEntry("endDateExclusive","2026-03-02").doesNotContainKey("period");
        var metrics=map(board.get("metrics"));
        assertThat(metrics.keySet()).containsExactly("signed","customerNet","newCustomers","visits","publications","followups","handover");
        var published=rows(home.businessDetail(sales,week,"publications",1));
        assertThat(published).extracting(row->row.get("id")).containsExactly("82","81");
        assertThat(published.get(0)).containsEntry("source_id","93");
        assertThat(rows(home.businessDetail(sales,week,"newCustomers",1))).extracting(row->row.get("id")).containsExactly("3","2");
        assertThat(rows(home.businessDetail(sales,week,"visits",1))).singleElement()
                .satisfies(row->assertThat(row).containsEntry("customer_id","2").containsEntry("date","2026-03-01"));
        var sign=home.businessDetail(sales,week,"signed",1);
        var net=home.businessDetail(sales,week,"customerNet",1);
        assertThat(sign).containsEntry("total",2L).containsEntry("centsExact","130000000");
        assertThat(rows(sign)).extracting(row->row.get("id")).containsExactly("202","201");
        assertThat(net).containsEntry("total",2L).containsEntry("centsExact","195000");
        assertThat((String)net.get("note")).contains("归入所选期间").doesNotContain("归月");
        assertThat(map(metrics.get("customerNet"))).containsEntry("note",net.get("note"));
        assertThat((String)home.detail(sales,"business","2026-03","customerNet",1).get("note")).contains("归月");
        assertThat(rows(net)).extracting(row->row.get("id")).containsExactly("601","501");
        for (String key : List.of("signed","customerNet","newCustomers","visits","publications","followups","handover")) {
            var metric=home.businessDetail(sales,week,key,1);
            assertThat(map(metrics.get(key)).get("total")).isEqualTo(metric.get("total"));
            assertThat(map(metrics.get(key)).get("centsExact")).isEqualTo(metric.get("centsExact"));
        }
        assertThat(home.businessDetail(sales,window("day"),"customerNet",1)).containsEntry("centsExact","-5000");
        assertThat(map(home.businessHome(sales,window("month"),true).get("metrics")).get("followups")).isEqualTo(metrics.get("followups"));
        assertThat(map(home.businessHome(sales,window("year"),false).get("metrics"))).doesNotContainKeys("followups","handover");
        assertThat(home.businessCashRecord(sales,week,"receipt",501)).containsEntry("id","501").containsEntry("original_cents",200000L);
        assertThat(home.businessCashRecord(sales,week,"refund",601)).containsEntry("id","601").containsEntry("amount",-5000L);
        for (long denied : new long[]{502,503,504}) {
            assertThatThrownBy(()->home.businessCashRecord(sales,week,"receipt",denied)).isInstanceOf(ServiceException.class);
        }
        for (String key:List.of("opportunities","paid","budgets")) {
            assertThatThrownBy(()->home.businessDetail(sales,week,key,1)).isInstanceOf(ServiceException.class);
        }
        var leadLabelOnly=new PostSnapshot(sales.postId(),me,org,"store","sales-lead",null,false,Set.of(store.salesTeamB()));
        assertThat(home.businessDetail(leadLabelOnly,week,"signed",1)).containsEntry("total",2L);
        assertThat(home.detail(leadLabelOnly,"business","2026-03","signed",1)).containsEntry("total",3L).containsEntry("period","2026-03").doesNotContainKey("range");
        var assignedLead=new PostSnapshot(sales.postId(),me,org,"store","sales-lead",team,true,Set.of(store.salesTeamB()));
        assertThat(home.businessDetail(assignedLead,week,"signed",1)).containsEntry("total",3L);

        var publisher=fixture.post(org,"sales",store.salesTeamB());
        var leadWithoutClients=new PostSnapshot(publisher.postId(),publisher.userId(),org,"store",
                "sales-lead",store.salesTeamB(),false,Set.of());
        jdbc.update("""
            INSERT INTO fr_content_publication VALUES
               (85,?,'本人发布，无已分客户','wechat','published','2026-02-28 16:00+00',?,96),
               (86,?,'同团队他人发布','wechat','published','2026-02-28 16:00+00',?,97)
            """,org,publisher.userId(),org,partner.userId());
        assertThat(rows(home.businessDetail(leadWithoutClients,week,"publications",1)))
                .extracting(row->row.get("id")).containsExactly("85");
        assertThat(map(map(home.businessHome(leadWithoutClients,week,false).get("metrics")).get("publications")))
                .containsEntry("total",1L);
        assertThat(home.detail(leadWithoutClients,"business","2026-03","publications",1)).containsEntry("total",0L);

        assertThatThrownBy(()->home.businessHome(fixture.post(org,"finance",null),week,true)).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->home.businessCashRecord(other,week,"receipt",501)).isInstanceOf(ServiceException.class);

        currentPost.use(sales);
        var mvc=MockMvcBuilders.standaloneSetup(new BusinessHomePeriodController(currentPost,home)).build();
        String url="/franchise/home/business-period/metrics";
        mvc.perform(get(url+"/customerNet").param("range","week").param("asOf",anchor.toString()))
           .andExpect(status().isOk()).andExpect(jsonPath("$.data.startDate").value("2026-02-23"))
           .andExpect(jsonPath("$.data.centsExact").value("195000"))
           .andExpect(jsonPath("$.data.note").value(net.get("note")));
        mvc.perform(get(url+"/customerNet/record").param("range","week").param("asOf",anchor.toString())
                        .param("type","receipt").param("id","501"))
           .andExpect(status().isOk()).andExpect(jsonPath("$.data.id").value("501"));
        mvc.perform(get(url+"/customerNet").param("range","week")).andExpect(status().isBadRequest());
    }

    @Test @Transactional
    void publicationScopeFollowsActiveSalesMembershipWithoutAssignedCustomers() throws Exception {
        schema();
        var store=fixture.store();
        var other=fixture.store();
        long org=store.orgId(), team=store.salesTeamA();
        long child=orgService.createTeam(org,team,"业务一组下级","sales");
        var lead=fixture.post(org,"sales-lead",team);
        var member=fixture.post(org,"sales",team);
        fixture.postFor(member.userId(),org,"sales-lead",team);
        var childLead=fixture.post(org,"sales-lead",child);
        var sibling=fixture.post(org,"sales",store.salesTeamB());
        var revoked=fixture.post(org,"sales",team);
        var disabled=fixture.post(org,"sales",team);
        var finance=fixture.post(org,"finance",team);
        var foreign=fixture.post(other.orgId(),"sales",other.salesTeamA());
        var unassigned=fixture.post(org,"sales-lead",null);
        staffPosts.revokePost(revoked.postId(),lead.userId());
        assertThat(lead.managedTeamIds()).containsExactlyInAnyOrder(team,child);
        assertThat(unassigned.lead()).isTrue();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_customer",Long.class)).isZero();

        // FakeSystemDirectory has real PostgreSQL posts but in-memory user accounts; model their SQL state.
        jdbc.execute("CREATE TEMP TABLE system_users(id bigint PRIMARY KEY,tenant_id bigint,status int,deleted int)");
        jdbc.update("""
            INSERT INTO system_dept(id,tenant_id) VALUES(?,?),(?,?)
            ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id
            """,org,org,other.orgId(),other.orgId());
        for (var author : List.of(lead,member,childLead,sibling,revoked,disabled,finance,foreign)) {
            jdbc.update("INSERT INTO system_users VALUES(?,?,?,0)",author.userId(),author.orgId(),author.equals(disabled)?1:0);
        }
        jdbc.update("""
            INSERT INTO fr_content_publication VALUES
                (701,?,'本人发布','wechat','published','2026-03-01 13:00+08',?,801),
                (702,?,'同组兼岗人员发布','wechat','published','2026-03-01 13:00+08',?,802),
                (703,?,'下级业务组长发布','douyin','published','2026-03-01 13:00+08',?,803),
                (704,?,'其他业务组发布','wechat','published','2026-03-01 13:00+08',?,804),
                (705,?,'已撤销业务岗发布','wechat','published','2026-03-01 13:00+08',?,805),
                (706,?,'用户停用但任职尚在','douyin','published','2026-03-01 13:00+08',?,806),
                (707,?,'非业务岗发布','wechat','published','2026-03-01 13:00+08',?,807),
                (708,?,'仅外店任职作者','wechat','published','2026-03-01 13:00+08',?,808),
                (709,?,'本人外店发布','wechat','published','2026-03-01 13:00+08',?,809)
            """,org,lead.userId(),org,member.userId(),org,childLead.userId(),org,sibling.userId(),org,revoked.userId(),
                org,disabled.userId(),org,finance.userId(),org,foreign.userId(),other.orgId(),lead.userId());

        var home=new HomeMetricsService(jdbc);
        var week=window("week");
        var grouped=home.businessDetail(lead,week,"publications",1);
        assertThat(grouped).containsEntry("total",3L).containsEntry("unit","条");
        assertThat(rows(grouped)).extracting(row->row.get("id")).containsExactly("701","702","703");
        assertThat(rows(grouped)).extracting(row->row.get("source_id")).containsExactly("801","802","803");
        assertThat(map(map(home.businessHome(lead,week,false).get("metrics")).get("publications")))
                .containsEntry("total",3L);
        assertThat(rows(home.businessDetail(member,week,"publications",1)))
                .extracting(row->row.get("id")).containsExactly("702");
        assertThat(home.businessDetail(unassigned,week,"publications",1)).containsEntry("total",8L);
        assertThat(home.detail(unassigned,"business","2026-03","publications",1)).containsEntry("total",8L);
        assertThat(home.detail(lead,"business","2026-03","publications",1)).containsEntry("total",0L);

        // CRM ownership is not a team-membership source; nor can a stale user row authorize a publication.
        jdbc.update("INSERT INTO fr_customer(id,company_id,name,owner_user_id,team_id) VALUES(99,?,'合成客户',?,?)",
                org,sibling.userId(),team);
        assertThat(home.detail(lead,"business","2026-03","publications",1)).containsEntry("total",1L);
        jdbc.update("UPDATE system_users SET status=0,deleted=1 WHERE id=?",disabled.userId());
        assertThat(home.businessDetail(lead,week,"publications",1)).containsEntry("total",3L);
        jdbc.update("UPDATE system_users SET deleted=0,tenant_id=? WHERE id=?",other.orgId(),disabled.userId());
        assertThat(home.businessDetail(lead,week,"publications",1)).containsEntry("total",3L);
        var emptyScope=new PostSnapshot(lead.postId(),lead.userId(),org,"store","sales-lead",team,true,Set.of());
        assertThat(rows(home.businessDetail(emptyScope,week,"publications",1)))
                .extracting(row->row.get("id")).containsExactly("701");

        currentPost.use(lead);
        var mvc=MockMvcBuilders.standaloneSetup(new BusinessHomePeriodController(currentPost,home)).build();
        String homeUrl="/franchise/home/business-period";
        mvc.perform(get(homeUrl+"/metrics/publications").param("range","week").param("asOf",anchor.toString()))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(3))
                .andExpect(jsonPath("$.data.rows[1].id").value("702"));
        var today=BusinessHomePeriod.today();
        jdbc.update("UPDATE fr_content_publication SET published_at=?::date::timestamp AT TIME ZONE 'Asia/Shanghai'",today);
        mvc.perform(get(homeUrl).param("range","day")).andExpect(status().isOk())
                .andExpect(jsonPath("$.data.asOf").value(today.toString()))
                .andExpect(jsonPath("$.data.metrics.publications.total").value(3));
    }

    @Test @Transactional
    void moreThanOnePageDeduplicatesByOriginalCustomerBeforePagination() {
        schema();
        var sales=fixture.post(fixture.store().orgId(),"sales",null);
        long org=sales.orgId(),me=sales.userId();
        jdbc.update("""
            INSERT INTO fr_customer(id,company_id,name,owner_user_id,create_time)
            SELECT n,?,n::text,?,'2026-02-24T01:00:00+08' FROM generate_series(1,32) n
            """,org,me);
        jdbc.update("""
            INSERT INTO fr_customer_follow
            SELECT n,?,'VISIT',d FROM generate_series(1,32) n
            CROSS JOIN (VALUES (DATE '2026-02-25'),(DATE '2026-03-01')) dates(d)
            """,org);
        var home=new HomeMetricsService(jdbc);
        var week=window("week");
        var first=home.businessDetail(sales,week,"visits",1);
        var next=home.businessDetail(sales,week,"visits",2);
        assertThat(first).containsEntry("total",32L).containsEntry("pageSize",30);
        assertThat(next).containsEntry("total",32L).containsEntry("asOf","2026-03-01");
        assertThat(rows(first)).hasSize(30);
        assertThat(rows(next)).hasSize(2).noneMatch(rows(first)::contains);
        assertThat(rows(home.businessDetail(sales,week,"visits",3))).isEmpty();
    }

    private void ownerSchema() {
        schema();
        jdbc.execute("""
            SET LOCAL TIME ZONE 'UTC';
            ALTER TABLE fr_content_publication ADD published_url text;
            CREATE TEMP TABLE fr_content_draft(id bigint,company_id bigint,author_user_id bigint,task_id bigint,kind text,deleted boolean);
            CREATE TEMP TABLE fr_content_task(id bigint,company_id bigint,author_user_id bigint,kind text,status text,result_url text,result_snapshot jsonb);
            ALTER TABLE fr_sale_contract ADD payment_plan_version int DEFAULT 2;
            ALTER TABLE fr_sale_payment_stage ADD plan_version int DEFAULT 2, ADD status text DEFAULT 'PENDING',
              ADD trigger_type text DEFAULT 'DATE', ADD trigger_node_index int, ADD after_delivery boolean DEFAULT false,
              ADD label text, ADD sequence int DEFAULT 1;
            ALTER TABLE fr_eng_project ADD parent_project_id bigint, ADD source_type text DEFAULT 'HANDOVER',
              ADD actual_start_at date, ADD payment_plan_version int DEFAULT 2,
              ADD manager_user_id bigint, ADD assigned_engineer_user_id bigint;
            ALTER TABLE fr_eng_plan_node ADD completed_at date;
            CREATE TEMP TABLE fr_eng_closure(company_id bigint,project_id bigint,delivered_at date,delivered_by bigint,file_asset_id bigint,recipient text)
            """);
    }

    @Test @Transactional
    void ownerDepartmentsUseStorePeriodsForResultsAndKeepCurrentWorkIndependent() throws Exception {
        ownerSchema();
        jdbc.execute("""
            CREATE TEMP TABLE fr_customer_scheme(id bigint,company_id bigint,customer_id bigint,kind text,version int,title text,create_time timestamptz,total_cents bigint,confirmed_at timestamptz);
            ALTER TABLE fr_eng_project ADD status text, ADD create_time timestamptz, ADD customer_name text;
            ALTER TABLE fr_eng_plan_node ADD name text;
            CREATE TEMP TABLE fr_eng_material(id bigint,company_id bigint,project_id bigint,quantity numeric,status text);
            CREATE TEMP TABLE fr_eng_supply(id bigint,company_id bigint,project_id bigint,material_id bigint,supplier text,promise_date date,status text,payable_id bigint,unit_price_cents bigint,basis text);
            CREATE TEMP TABLE fr_eng_supply_receipt(id bigint,company_id bigint,project_id bigint,supply_id bigint,kind text,actual_quantity numeric,quality text,quality_resolution jsonb,occurred_at date);
            CREATE TEMP TABLE fr_eng_rectification_event(id bigint,issue_id bigint,actor_id bigint,action text,create_time timestamptz);
            CREATE TEMP TABLE fr_eng_rectification(id bigint,company_id bigint,project_id bigint,title text,state text,owner_user_id bigint,due_date date)
            """);
        long org=fixture.store().orgId(),other=fixture.store().orgId();
        var boss=fixture.post(org,"boss",null);
        var home=new HomeMetricsService(jdbc);
        var mvc=MockMvcBuilders.standaloneSetup(new OwnerHomePeriodController(currentPost,home)).build();
        currentPost.use(boss);
        String base="/franchise/home/owner-period", asOf="2026-03-03";
        jdbc.update("""
            INSERT INTO fr_customer(id,company_id,name,owner_user_id,create_time) VALUES
              (1,?,'年初',1,'2026-01-01 00:00+08'),(2,?,'月初',2,'2026-03-01 00:00+08'),
              (3,?,'周一',3,'2026-03-02 00:00+08'),(4,?,'周二',4,'2026-03-03 23:59+08'),
              (5,?,'次日',5,'2026-03-04 00:00+08'),(6,?,'其他店',6,'2026-03-03 00:00+08')
            """,org,org,org,org,org,other);
        jdbc.execute("""
            INSERT INTO fr_eng_project(id,company_id,name,customer_id,manager_user_id,status,create_time)
              SELECT id,company_id,name,id,owner_user_id,'DELIVERED',create_time FROM fr_customer;
            INSERT INTO fr_eng_closure(company_id,project_id,delivered_at)
              SELECT company_id,id,(create_time AT TIME ZONE 'Asia/Shanghai')::date FROM fr_customer;
            INSERT INTO fr_customer_scheme(id,company_id,customer_id,kind,version,title,create_time,total_cents)
              SELECT id,company_id,id,'BUDGET',1,name,create_time,100 FROM fr_customer WHERE id IN (1,6);
            """);
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status,create_time) VALUES (7,?,'存量在建','IN_PROGRESS','2025-01-01')",org);
        for(var expected:Map.of("day",1,"week",2,"month",3,"year",4).entrySet()) {
            String range=expected.getKey();
            mvc.perform(get(base).param("department","business").param("range",range).param("asOf",asOf))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.data.department").value("business"))
                    .andExpect(jsonPath("$.data.role").value("owner")).andExpect(jsonPath("$.data.range").value(range))
                    .andExpect(jsonPath("$.data.metrics.length()").value(7))
                    .andExpect(jsonPath("$.data.metrics.videoPublications.unit").value("条"))
                    .andExpect(jsonPath("$.data.metrics.signed.centsExact").value("0"))
                    .andExpect(jsonPath("$.data.metrics.customerNet.monthly").value(true))
                    .andExpect(jsonPath("$.data.metrics.visits.monthly").value(true))
                    .andExpect(jsonPath("$.data.metrics.handover.monthly").value(false))
                    .andExpect(jsonPath("$.data.metrics.newCustomers.total").value(expected.getValue()))
                    .andExpect(jsonPath("$.data.metrics.budgets.monthly").value(false))
                    .andExpect(jsonPath("$.data.metrics.budgets.total").value(1));
            mvc.perform(get(base).param("department","engineering").param("range",range).param("asOf",asOf).param("includeCurrent","true"))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.data.department").value("engineering"))
                    .andExpect(jsonPath("$.data.asOf").value(asOf)).andExpect(jsonPath("$.data.endDateExclusive").value("2026-03-04"))
                    .andExpect(jsonPath("$.data.metrics.length()").value(6))
                    .andExpect(jsonPath("$.data.metrics.building.total").value(1))
                    .andExpect(jsonPath("$.data.metrics.overdueNodes.monthly").value(false))
                    .andExpect(jsonPath("$.data.metrics.rectifications.monthly").value(false))
                    .andExpect(jsonPath("$.data.metrics.materials.monthly").value(false))
                    .andExpect(jsonPath("$.data.metrics.attention.monthly").value(false))
                    .andExpect(jsonPath("$.data.metrics.delivered.total").value(expected.getValue()))
                    .andExpect(jsonPath("$.data.metrics.delivered.monthly").value(true));
            mvc.perform(get(base+"/metrics/delivered").param("range",range).param("asOf",asOf))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.data.rows.length()").value(expected.getValue()))
                    .andExpect(jsonPath("$.data.total").value(expected.getValue()))
                    .andExpect(jsonPath("$.data.pageSize").value(30))
                    .andExpect(jsonPath("$.data.label").value("交付项目"))
                    .andExpect(jsonPath("$.data.rows[0].project_id").value("4"))
                    .andExpect(jsonPath("$.data.rows[0].date").value(asOf))
                    .andExpect(jsonPath("$.data.rows[0].source_type").value("project"));
        }
        assertThatThrownBy(()->mvc.perform(get(base).param("department","finance").param("range","day").param("asOf",asOf)))
                .hasRootCauseInstanceOf(ServiceException.class);
        currentPost.use(fixture.post(org,"sales",null));
        assertThatThrownBy(()->mvc.perform(get(base).param("department","business").param("range","day").param("asOf",asOf)))
                .hasRootCauseInstanceOf(ServiceException.class);
        assertThatThrownBy(()->mvc.perform(get(base+"/metrics/delivered").param("range","day").param("asOf",asOf)))
                .hasRootCauseInstanceOf(ServiceException.class);
    }

    @Test @Transactional
    void ownerRangesUseStoreOriginalsAndProveBothVideoAndEngineeringAmounts() throws Exception {
        ownerSchema();
        jdbc.execute("CREATE TEMP TABLE fr_customer_scheme(id bigint,company_id bigint,customer_id bigint,kind text,version int,title text,create_time timestamptz,total_cents bigint,confirmed_at timestamptz)");
        long org=fixture.store().orgId(),other=fixture.store().orgId();
        var boss=fixture.post(org,"boss",null);
        var sales=fixture.post(org,"sales",null);
        var engineer=fixture.post(org,"engineer",null);
        jdbc.update("""
            INSERT INTO fr_customer(id,company_id,name,owner_user_id,create_time) VALUES
             (1,?,'第一位',9,'2026-02-22 16:00+00'),(2,?,'第二位',8,'2026-02-28 16:00+00'),
             (3,?,'次日',9,'2026-03-01 16:00+00'),(4,?,'别门店',9,'2026-02-28 16:00+00')
            """,org,org,org,other);
        jdbc.update("""
            INSERT INTO fr_sale_contract(id,company_id,customer_id,total_cents,status,signed_date) VALUES
             (201,?,1,65000000,'SIGNED','2026-02-23'),(202,?,2,35000000,'SIGNED','2026-03-01'),
             (203,?,3,77777,'SIGNED','2026-03-02'),(204,?,4,66666,'SIGNED','2026-03-01'),
             (205,?,1,99999,'VOIDED','2026-03-01')
            """,org,org,org,other,org);
        jdbc.update("""
            INSERT INTO fr_eng_project(id,company_id,sale_contract_id,customer_id,name,actual_start_at,manager_user_id)
             VALUES(11,?,201,1,'已封顶工程','2026-02-24',?)
            """,org,engineer.userId());
        jdbc.update("""
            INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,milestone,status,completed_at)
             VALUES(91,?,11,2,'TOPPING','DONE','2026-02-26')
            """,org);
        jdbc.update("""
            INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,customer_id,stage,amount_cents,due_date,
                  trigger_type,trigger_node_index,plan_version,after_delivery,status) VALUES
             (9223372036854775801,?,201,1,'CAP_DONE',10000,NULL,'NODE_COMPLETED',2,2,false,'PENDING'),
             (302,?,202,2,'SIGN_AFTER',90000,NULL,'ON_SIGN',NULL,2,false,'PENDING'),
             (303,?,201,1,'tail',999999,'2026-02-25','DATE',NULL,2,true,'PENDING'),
             (304,?,201,1,'legacy',1000,'2026-02-28','DATE',NULL,1,false,'PENDING'),
             (305,?,201,1,'future',3333,'2099-04-01','DATE',NULL,2,false,'PENDING'),
             (306,?,201,1,'unverified',4000,'2026-03-01','DATE',NULL,2,false,'OPEN')
            """,org,org,org,org,org,org);
        jdbc.update("""
            INSERT INTO fr_fin_receipt(id,company_id,customer_id,name,amount_cents,status,received_date,source_type,source_ref) VALUES
             (501,?,1,'原单',4000,'已登记','2026-02-24','business','sale:201'),
             (502,?,1,'同额未核归属',4000,'已登记','2026-03-01','manual',NULL)
            """,org,org);
        jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,201,9223372036854775801,501,4000)",org);
        jdbc.update("""
            INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES
             (601,?,501,1000,'已核实','2026-03-01','client')
            """,org);
        jdbc.update("""
            INSERT INTO fr_content_task(id,company_id,author_user_id,kind,status,result_url,result_snapshot)
            SELECT id,?::bigint,9,kind,'SUCCEEDED',url,jsonb_build_object('videoUrl',saved)
            FROM (VALUES
              (1,'digital','http://media.example.test/render/1','http://media.example.test/render/1'),
              (2,'ai_video','HTTPS://media.example.test/render/2?token=ab%2Bc','HTTPS://media.example.test/render/2?token=ab%2Bc'),
              (3,'digital',NULL,''),(4,'digital','https:///render/4','https:///render/4'),
              (5,'ai_video','http://media.example.test/render/5','http://media.example.test/render/5'),
              (6,'digital','https://media.example.test/render/6','https://media.example.test/other'),
              (7,'copy',NULL,NULL),(8,'digital',' ',' ')
            ) t(id,kind,url,saved)
            """,org);
        jdbc.execute("""
            INSERT INTO fr_content_draft
            SELECT id+10,company_id,author_user_id,id,CASE WHEN kind='copy' THEN 'remix' ELSE kind END,false FROM fr_content_task;
            INSERT INTO fr_content_publication
            SELECT 9223372036854775700+id,company_id,kind,'douyin','published',
                CASE WHEN id=1 THEN '2026-02-22 16:00+00'::timestamptz ELSE '2026-02-28 16:00+00'::timestamptz END,
                author_user_id,id+10,'https://published.example.test/'||id FROM fr_content_task
            """);
        var home=new HomeMetricsService(jdbc);
        assertThatThrownBy(()->home.ownerHome(sales,window("week"),false)).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->home.ownerRecord(boss,window("day"),"customerNet","receipt",501,null,null,null)).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->home.ownerRecord(boss,window("week"),"customerNet","receipt",502,null,null,null)).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->home.ownerRecord(boss,window("week"),"projectDueAmount","receivable",302,202L,2,11L)).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->home.ownerRecord(boss,window("week"),"projectDueAmount","receivable",9223372036854775801L,201L,1,11L))
            .isInstanceOf(ServiceException.class);
        for(long excluded:new long[]{303,304,305,306}) {
            assertThatThrownBy(()->home.ownerRecord(boss,window("week"),"projectDueAmount","receivable",excluded,201L,2,11L))
                .isInstanceOf(ServiceException.class);
        }
        assertThatThrownBy(()->home.ownerDetail(boss,window("week"),"budgets",1)).isInstanceOf(ServiceException.class);

        for(String range:List.of("day","week","month","year")) {
            var metrics=map(home.ownerHome(boss,window(range),true).get("metrics"));
            boolean wide=range.equals("week")||range.equals("year");
            assertThat(map(metrics.get("signed"))).containsEntry("total",wide?2L:1L)
                    .containsEntry("centsExact",wide?"100000000":"35000000");
            assertThat(map(metrics.get("newCustomers"))).containsEntry("total",wide?2L:1L);
            assertThat(map(metrics.get("customerNet"))).containsEntry("centsExact",wide?"3000":"-1000");
            var department=map(home.ownerHome(boss,window(range),false,"business").get("metrics"));
            assertThat(department.get("videoPublications")).isEqualTo(metrics.get("videoPublications"));
            assertThat(map(department.get("budgets"))).containsEntry("unit","项");
            assertThat(map(metrics.get("videoPublications"))).containsEntry("total",wide?2L:1L).containsEntry("unclassifiedCount",5L);
            assertThat(map(metrics.get("projectDueAmount"))).containsEntry("total",2L).containsEntry("centsExact","97000").containsEntry("reviewCount",1L);
        }
        assertThat(map(home.ownerHome(boss,window("day"),false).get("metrics"))).doesNotContainKey("projectDueAmount");
        var historical=home.home(boss,"owner","2026-02",true,"business");
        assertThat(historical.get("videoAsOf")).isEqualTo("2026-02-28");
        assertThat(map(historical.get("metrics")).get("videoPublications")).isEqualTo(
            map(home.ownerHome(boss,BusinessHomePeriod.anchored("month","2026-02-28"),false).get("metrics")).get("videoPublications"));
        var ownerDue=rows(home.ownerDetail(boss,window("week"),"projectDueAmount",1));
        assertThat(ownerDue).extracting(row->row.get("id")).containsExactly("302","9223372036854775801");
        assertThat(ownerDue.get(0)).containsEntry("project_id",null).containsEntry("amount_cents","90000");
        assertThat(ownerDue.get(1)).containsEntry("stage_id","9223372036854775801").containsEntry("project_id","11")
                .containsEntry("date_source","CONTRACT_TRIGGER").containsEntry("amount_cents","7000")
                .containsEntry("date","2026-02-26").containsEntry("plan_version",2);
        assertThat(home.ownerRecord(boss,window("week"),"projectDueAmount","receivable",9223372036854775801L,201L,2,11L))
                .containsEntry("id","9223372036854775801").containsEntry("amount",7000L).containsEntry("original_cents",10000L);
        assertThat(home.ownerRecord(boss,window("week"),"projectDueAmount","receivable",302,202L,2,null))
                .containsEntry("id","302").containsEntry("amount",90000L).containsEntry("project_id",null);

        // The exact same officially completed node is due in both roles; a scheduled delivery without a
        // receipt, the old plan and future dates do not become due. Only the boss sees the unfiled signing.
        var eng=new EngineeringHomePeriodService(jdbc,home,java.time.Clock.fixed(
            java.time.Instant.parse("2026-03-01T00:00:00Z"),java.time.ZoneOffset.UTC));
        var engDue=eng.detail(engineer,"week",anchor.toString(),"unreceived",1);
        assertThat(map(engDue.get("summary"))).containsEntry("reviewCount",1L).containsEntry("amountCents","7000");
        assertThat(rows(engDue)).singleElement().satisfies(row->assertThat(row)
                .containsEntry("id",ownerDue.get(1).get("id")).containsEntry("dueOn",ownerDue.get(1).get("date"))
                .containsEntry("amountCents",ownerDue.get(1).get("amount_cents")));
        assertThat(map(eng.record(engineer,"week",anchor.toString(),"unreceived",11,9223372036854775801L,201L,2).get("row")))
                .containsEntry("amountCents","7000").containsEntry("planVersion",2);
        currentPost.use(boss);
        var mvc=MockMvcBuilders.standaloneSetup(new OwnerHomePeriodController(currentPost,home)).build();
        String base="/franchise/home/owner-period";
        var exchanges=new java.util.LinkedHashMap<String,String>();
        for(String key:List.of("signed","videoPublications","projectDueAmount","customerNet")){
            exchanges.put(key,mvc.perform(get(base+"/metrics/"+key).param("range","week").param("asOf",anchor.toString()))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.key").value(key)).andReturn().getResponse().getContentAsString());
        }
        exchanges.put("overview",mvc.perform(get(base).param("range","week").param("asOf",anchor.toString()).param("includeCurrent","true"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.startDate").value("2026-02-23"))
            .andExpect(jsonPath("$.data.metrics.videoPublications.total").value(2)).andReturn().getResponse().getContentAsString());
        exchanges.put("installment",mvc.perform(get(base+"/metrics/projectDueAmount/record").param("range","week").param("asOf",anchor.toString())
                .param("type","receivable").param("id","9223372036854775801")
                .param("contractId","201").param("planVersion","2").param("projectId","11"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.type").value("receivable")).andReturn().getResponse().getContentAsString());
        var output=System.getProperty("owner.period.metrics.output");
        if(output!=null)java.nio.file.Files.writeString(java.nio.file.Path.of(output),
            new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(exchanges));
    }

    @SuppressWarnings("unchecked")
    private static Map<String,Object> map(Object value) { return (Map<String,Object>)value; }

    @SuppressWarnings("unchecked")
    private static List<Map<String,Object>> rows(Map<String,Object> data) { return (List<Map<String,Object>>)data.get("rows"); }

    private void schema() {
        // The performance test module doesn't import the writer domains. Temp facts only live in this transaction.
        jdbc.execute("""
           CREATE TEMP TABLE fr_customer(id bigint,company_id bigint,name text,summary text,create_time timestamptz,owner_user_id bigint,team_id bigint,last_follow_at timestamptz,next_visit_date date);
           CREATE TEMP TABLE fr_customer_workflow(id bigint,company_id bigint,customer_id bigint,status text);
           CREATE TEMP TABLE fr_customer_workflow_step(workflow_id bigint,company_id bigint,step_code text,status text,occurred_on date);
           CREATE TEMP TABLE fr_customer_follow(customer_id bigint,company_id bigint,contact_kind text,occurred_on date);
           CREATE TEMP TABLE fr_content_publication(id bigint,company_id bigint,title text,platform text,status text,published_at timestamptz,author_user_id bigint,work_id bigint);
           CREATE TEMP TABLE fr_commission(id bigint,company_id bigint,customer_id bigint,status text,workflow_mode text,create_time timestamptz,handover_version int,customer_name text);
           CREATE TEMP TABLE fr_commission_handover(id bigint,company_id bigint,commission_id bigint,version int,status text,manager_user_id bigint,create_time timestamptz);
           CREATE TEMP TABLE fr_customer_engineering_handover(id bigint,tenant_id bigint,company_id bigint,customer_id bigint,version int,status text,manager_user_id bigint,created_at timestamptz);
           CREATE TEMP TABLE pf_command_event(domain text,aggregate_type text,aggregate_id bigint,org_id bigint,revision bigint,command text,occurred_at timestamptz,id bigint,payload jsonb);
           CREATE TEMP TABLE fr_fin_fund_movement(company_id bigint,kind text,receipt_id bigint,payment_id bigint);
           CREATE TEMP TABLE fr_fin_receipt(id bigint,company_id bigint,amount_cents bigint,status text,received_date date,source_type text,source_ref text,name text,registrar_user_id bigint,deleted boolean DEFAULT false,book_id bigint,customer_id bigint,project_id bigint,transaction_no text,voucher_file_id bigint,method text DEFAULT 'bank');
           CREATE TEMP TABLE fr_fin_book(id bigint,company_id bigint,project_id bigint,customer_id bigint,commission_id bigint);
           CREATE TEMP TABLE fr_fin_payment(id bigint,company_id bigint,payable_id bigint,amount_cents bigint,pending_link_cents bigint,status text,pay_date date,funding_type text,operator_user_id bigint,voided_at timestamptz,deleted boolean DEFAULT false,project_id bigint,transaction_no text,voucher_file_id bigint);
           CREATE TEMP TABLE fr_fin_refund(id bigint,company_id bigint,receipt_id bigint,payment_id bigint,amount_cents bigint,status text,date date,replaced_by_id bigint,refund_direction text,funding_type text,deleted boolean DEFAULT false,transaction_no text,voucher_file_id bigint,reason text);
           CREATE TEMP TABLE fr_fin_payable_terms(company_id bigint,payable_id bigint,version bigint,effective_date date,total_cents bigint,due_date date,kind text);
           CREATE TEMP TABLE fr_fin_payable(id bigint,company_id bigint,total_cents bigint,source_type text,source_ref text,business_date date,create_time timestamptz DEFAULT now(),due_date date,recipient text,status text DEFAULT '进行中',update_time timestamptz,deleted boolean DEFAULT false,project_id bigint,customer_id bigint,stage text);
           CREATE TEMP TABLE fr_fin_purchase_allocation(company_id bigint,payment_id bigint,transaction_no text);
           CREATE TEMP TABLE fr_sale_contract(id bigint,company_id bigint,customer_id bigint,status text,deleted boolean DEFAULT false,signed_date date,total_cents bigint);
           CREATE TEMP TABLE fr_sale_payment_stage(id bigint,company_id bigint,contract_id bigint,amount_cents bigint,deleted boolean DEFAULT false,due_date date,customer_id bigint,stage text);
           CREATE TEMP TABLE fr_sale_stage_receipt(company_id bigint,contract_id bigint,stage_id bigint,receipt_id bigint,amount_cents bigint);
           CREATE TEMP TABLE fr_sale_stage_before_change(company_id bigint,stage_id bigint,contract_revision bigint,effective_on date,amount_cents bigint,due_date date,deleted boolean);
           CREATE TEMP TABLE fr_eng_project(id bigint,company_id bigint,sale_contract_id bigint,customer_id bigint,source_commission_id bigint,name text);
           CREATE TEMP TABLE fr_eng_collection_term(company_id bigint,project_id bigint,stage text,amount_cents bigint,create_time timestamptz,id bigint);
           CREATE TEMP TABLE fr_eng_collection(company_id bigint,project_id bigint,stage text,amount_cents bigint,receipt_id bigint,occurred_at date,id bigint GENERATED ALWAYS AS IDENTITY);
           CREATE TEMP TABLE fr_eng_plan_node(id bigint,company_id bigint,project_id bigint,milestone text,status text,node_index int,start_date date,end_date date,baseline_end_date date);
           """);
    }
}
