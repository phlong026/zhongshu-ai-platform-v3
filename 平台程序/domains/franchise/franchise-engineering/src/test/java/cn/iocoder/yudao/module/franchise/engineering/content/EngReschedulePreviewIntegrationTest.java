package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.engineering.EngineeringPermissions;
import cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngPlanController;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Collectors;

import static cn.iocoder.yudao.module.franchise.engineering.content.EngReschedulePreviewService.MaterialDisposition.*;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.ENGINEERING_FORBIDDEN;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.ENGINEERING_INPUT_INVALID;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.PLAN_INVALID;
import static cn.iocoder.yudao.module.franchise.test.FranchiseAssertions.assertError;
import static org.assertj.core.api.Assertions.assertThat;

@Import({EngReschedulePreviewService.class, EngProjectService.class, FranchiseCommands.class, CommandLogImpl.class})
class EngReschedulePreviewIntegrationTest extends FranchisePgIntegrationTest {
    private static final AtomicLong IDS = new AtomicLong(953_000_000_000L + System.nanoTime() % 1_000_000);
    private static final LocalDate START = LocalDate.of(2026, 12, 24);
    @Resource private JdbcTemplate jdbc;
    @Resource private EngReschedulePreviewService previews;
    private PostSnapshot owner;
    private long project;
    private long active;
    private long completed;

    @BeforeEach
    void seed() {
        var org = fixture.store();
        owner = fixture.post(org.orgId(), "engineer", org.engineeringTeam());
        project = next();
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,name,source_type,manager_user_id,author_user_id,status,revision)
                VALUES (?,?,'仅供测试的工程','MANUAL',?,?,'IN_PROGRESS',7)
                """, project, owner.orgId(), owner.userId(), owner.userId());
        insertNode(0, START.minusDays(8), START.minusDays(3), "PENDING");
        active = insertNode(1, START, START.plusDays(3), "IN_PROGRESS");
        completed = insertNode(2, START.plusDays(1), START.plusDays(2), "DONE");
        insertNode(3, START.plusDays(4), START.plusDays(5), "PENDING");
        insertNode(4, null, null, "PENDING");
    }

    @Test
    void readOnlyPreviewSeparatesUnorderedFromCommittedAndUnknownWithoutEditingAnySource() {
        long unordered = material(active, "当前未下单", "SUBMITTED");
        long booked = material(active, "已有供货承诺", "SUBMITTED");
        long payable = material(active, "待核价但有原应付", "SUBMITTED");
        long received = material(active, "已有原到货", "SUBMITTED");
        long movement = material(active, "已发生原流转", "SUBMITTED");
        long cancelled = material(active, "已取消", "CANCELLED");
        long unknown = material(active, "缺原供应", "SUBMITTED");
        long duplicate = material(active, "两个原供应", "SUBMITTED");
        long mismatch = material(active, "原供需数量不一致", "SUBMITTED");
        long done = material(completed, "已完成节点材料", "SUBMITTED");
        supply(unordered, 3, "PENDING_TERMS", null, null);
        LocalDate promise = START.minusDays(3);
        supply(booked, 3, "PENDING_TERMS", promise, null);
        long originalPayable = next();
        jdbc.update("INSERT INTO fr_fin_payable(id,company_id,project_id,total_cents,recipient) VALUES (?,?,?,18000,'合成供应商')",
                originalPayable, owner.orgId(), project);
        supply(payable, 3, "PENDING_TERMS", null, originalPayable);
        long receiptsSupply = supply(received, 3, "PENDING_TERMS", null, null);
        jdbc.update("""
                INSERT INTO fr_eng_supply_receipt(id,company_id,project_id,supply_id,kind,transaction_no,
                    expected_quantity,actual_quantity,quality,occurred_at,file_asset_id,author_user_id)
                VALUES (?,?,?,?,'RECEIPT',?,3,1,'OK',?,?,?)
                """, next(), owner.orgId(), project, receiptsSupply, "synthetic-b07-" + receiptsSupply, START.minusDays(5), next(), owner.userId());
        supply(movement, 3, "PENDING_TERMS", null, null);
        for (long id : List.of(movement, unknown, duplicate)) {
            jdbc.update("""
                    INSERT INTO fr_eng_material_movement(id,company_id,project_id,material_id,kind,quantity,author_user_id)
                    VALUES (?,?,?,?,'CONSUME',1,?)
                    """, next(), owner.orgId(), project, id, owner.userId());
        }
        supply(duplicate, 3, "PENDING_TERMS", null, null);
        supply(duplicate, 3, "PENDING_TERMS", null, null);
        supply(mismatch, 2, "PENDING_TERMS", promise, null);
        supply(done, 3, "PENDING_TERMS", null, null);

        var before = sourceSnapshot();
        var result = previewAs(owner, 1, START.plusDays(4));
        assertThat(result.previewOnly()).isTrue();
        assertThat(result.projectId()).isEqualTo(Long.toString(project));
        assertThat(result.deltaDays()).isEqualTo(4);
        assertThat(result.constructionPlanToken()).matches("[a-f0-9]{64}");
        assertThat(result.nodes()).extracting(EngReschedulePreviewService.NodeChange::nodeIndex).containsExactly(1, 3);
        assertThat(result.nodes().get(0).proposedStart()).isEqualTo(START.plusDays(4));
        assertThat(result.nodes().get(0).proposedEnd()).isEqualTo(START.plusDays(7));
        var byMaterial = result.materials().stream().collect(Collectors.toMap(
                row -> Long.parseLong(row.materialId()), row -> row));
        assertThat(byMaterial).hasSize(9).doesNotContainKey(done);
        assertThat(byMaterial.get(unordered).disposition()).isEqualTo(UNORDERED_CANDIDATE);
        assertThat(byMaterial.get(unordered).proposedRequiredDate()).isEqualTo(START.plusDays(3));
        for (long protectedId : List.of(booked, payable, received, movement, cancelled)) {
            var line = byMaterial.get(protectedId);
            assertThat(line.disposition()).isEqualTo(KEEP_ORIGINAL);
            assertThat(line.proposedRequiredDate()).isEqualTo(line.previousRequiredDate());
        }
        assertThat(byMaterial.get(booked).originalPromiseDate()).isEqualTo(promise);
        for (long ambiguousId : List.of(unknown, duplicate, mismatch)) {
            var line = byMaterial.get(ambiguousId);
            assertThat(line.disposition()).isEqualTo(SOURCE_REVIEW);
            assertThat(line.proposedRequiredDate()).isEqualTo(line.previousRequiredDate());
        }
        assertThat(previewAs(owner, 1, START.plusDays(4))).isEqualTo(result);
        assertThat(sourceSnapshot()).isEqualTo(before);
    }

    @Test
    void wrongProjectOriginalReferencesRequireReviewWithoutTrustingOrExposingThem() {
        long anotherProject = next();
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,name,source_type,manager_user_id,author_user_id,status)
                VALUES (?,?,'合成另一个工程','MANUAL',?,?,'IN_PROGRESS')
                """, anotherProject, owner.orgId(), owner.userId(), owner.userId());
        long wrongSupply = material(active, "自身有错项目供应历史", "SUBMITTED");
        long wrongReceipt = material(active, "自身有错项目收货历史", "SUBMITTED");
        long wrongMovement = material(active, "自身有错项目领用历史", "SUBMITTED");
        long normal = material(active, "同店原据一致未采购", "SUBMITTED");
        long ordered = material(active, "同店真实已下单", "SUBMITTED");
        long localSupply = supply(wrongSupply, 3, "PENDING_TERMS", null, null);
        long currentSource = supply(wrongReceipt, 3, "PENDING_TERMS", null, null);
        supply(wrongMovement, 3, "PENDING_TERMS", null, null);
        supply(normal, 3, "PENDING_TERMS", null, null);
        LocalDate booked = START.plusDays(3);
        supply(ordered, 3, "READY_FINANCE", booked, null);
        long otherSource = next();
        jdbc.update("""
                INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,quantity,status,supplier)
                VALUES (?,?,?,?,3,'READY_FINANCE','别项目供应方禁止回显')
                """, otherSource, owner.orgId(), anotherProject, wrongSupply);
        jdbc.update("""
                INSERT INTO fr_eng_supply_receipt(id,company_id,project_id,supply_id,kind,transaction_no,
                    expected_quantity,actual_quantity,quality,occurred_at,file_asset_id,author_user_id)
                VALUES (?,?,?,?,'RECEIPT',?,3,1,'OK',?,?,?)
                """, next(), owner.orgId(), anotherProject, currentSource, "synthetic-b07-wrong-project-" + currentSource,
                START.minusDays(5), next(), owner.userId());
        jdbc.update("""
                INSERT INTO fr_eng_material_movement(id,company_id,project_id,material_id,kind,quantity,author_user_id)
                VALUES (?,?,?,?,'CONSUME',1,?)
                """, next(), owner.orgId(), anotherProject, wrongMovement, owner.userId());
        var outside = fixture.store();
        jdbc.update("""
                INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,quantity,status,supplier)
                VALUES (?,?,?,?,3,'READY_FINANCE','其他公司供应方禁止回显')
                """, next(), outside.orgId(), next(), normal);

        var before = sourceSnapshot();
        var result = previewAs(owner, 1, START.plusDays(2));
        var byMaterial = result.materials().stream().collect(Collectors.toMap(
                m -> Long.parseLong(m.materialId()), m -> m));
        assertThat(byMaterial.keySet()).containsExactlyInAnyOrder(wrongSupply, wrongReceipt, wrongMovement, normal, ordered);
        for (long id : List.of(wrongSupply, wrongReceipt, wrongMovement)) {
            var row = byMaterial.get(id);
            assertThat(row.disposition()).as("错项目原据 %s", row.name()).isEqualTo(SOURCE_REVIEW);
            assertThat(row.proposedRequiredDate()).isEqualTo(row.previousRequiredDate());
        }
        assertThat(byMaterial.get(normal).disposition()).isEqualTo(UNORDERED_CANDIDATE);
        assertThat(byMaterial.get(ordered).disposition()).isEqualTo(KEEP_ORIGINAL);
        assertThat(byMaterial.get(ordered).originalPromiseDate()).isEqualTo(booked);
        assertThat(result.toString()).doesNotContain(String.valueOf(anotherProject), String.valueOf(otherSource),
                "别项目供应方禁止回显", "其他公司供应方禁止回显");
        assertThat(sourceSnapshot()).isEqualTo(before);

        // New, valid local facts must not conceal the previously detected wrong-project evidence.
        jdbc.update("UPDATE fr_eng_supply SET promise_date=? WHERE company_id=? AND project_id=? AND id=?",
                booked, owner.orgId(), project, localSupply);
        jdbc.update("""
                INSERT INTO fr_eng_material_movement(id,company_id,project_id,material_id,kind,quantity,author_user_id)
                VALUES (?,?,?,?,'CONSUME',1,?)
                """, next(), owner.orgId(), project, wrongReceipt, owner.userId());
        var mixedBefore = sourceSnapshot();
        var mixed = previewAs(owner, 1, START.plusDays(2));
        var mixedRows = mixed.materials().stream().collect(Collectors.toMap(
                m -> Long.parseLong(m.materialId()), m -> m));
        for (long id : List.of(wrongSupply, wrongReceipt)) {
            var row = mixedRows.get(id);
            assertThat(row.disposition()).as("错项目原据与本项目有效原据同时存在").isEqualTo(SOURCE_REVIEW);
            assertThat(row.proposedRequiredDate()).isEqualTo(row.previousRequiredDate());
        }
        assertThat(mixedRows.get(wrongSupply).originalPromiseDate()).isEqualTo(booked);
        assertThat(mixedRows.get(ordered).disposition()).isEqualTo(KEEP_ORIGINAL);
        assertThat(mixed.toString()).doesNotContain(String.valueOf(anotherProject), String.valueOf(otherSource),
                "别项目供应方禁止回显", "其他公司供应方禁止回显");
        assertThat(sourceSnapshot()).isEqualTo(mixedBefore);
    }

    @Test
    void rejectsCompletedNodeSameStoreNonOwnerAndCrossStoreAndReturnsNoOpForUnchangedDate() {
        var before = sourceSnapshot();
        var org = fixture.store();
        var outsider = fixture.post(org.orgId(), "engineer", org.engineeringTeam());
        var sameStore = fixture.post(owner.orgId(), "engineer", owner.teamId());
        assertError(() -> previewAs(outsider, 1, START.plusDays(1)), ENGINEERING_INPUT_INVALID);
        assertError(() -> previewAs(sameStore, 1, START.plusDays(1)), ENGINEERING_FORBIDDEN);
        assertError(() -> previewAs(owner, 2, START.plusDays(1)), PLAN_INVALID);
        assertError(() -> previewAs(owner, 99, START.plusDays(1)), PLAN_INVALID);
        var unchanged = previewAs(owner, 1, START);
        assertThat(unchanged.deltaDays()).isZero();
        assertThat(unchanged.nodes()).isEmpty();
        assertThat(unchanged.materials()).isEmpty();
        assertThat(sourceSnapshot()).isEqualTo(before);

        jdbc.update("UPDATE fr_eng_project SET status='DELIVERED' WHERE id=?", project);
        assertError(() -> previewAs(owner, 1, START.plusDays(1)), ENGINEERING_FORBIDDEN);
    }

    @Test
    void routeIsGetOnlyAndUsesSameWritePermissionAsLegacyRescheduling() throws Exception {
        var route = EngPlanController.class.getMethod("reschedulePreview", long.class, int.class, LocalDate.class);
        assertThat(route.getAnnotation(GetMapping.class).value()).containsExactly("/{id}/plan/reschedule/preview");
        assertThat(route.getAnnotation(PreAuthorize.class).value()).isEqualTo("@post.has('" + EngineeringPermissions.WRITE + "')");
        var service = EngReschedulePreviewService.class.getMethod("preview", PostSnapshot.class, long.class,
                int.class, LocalDate.class).getAnnotation(Transactional.class);
        assertThat(service.readOnly()).isTrue();
        assertThat(service.isolation()).isEqualTo(Isolation.REPEATABLE_READ);
    }

    private EngReschedulePreviewService.Preview previewAs(PostSnapshot post, int nodeIndex, LocalDate start) {
        currentPost.use(post);
        try {
            return previews.preview(post, project, nodeIndex, start);
        } finally {
            currentPost.clear();
        }
    }

    private Map<String, String> sourceSnapshot() {
        return Map.of(
                "project", rows("fr_eng_project", "id"),
                "nodes", rows("fr_eng_plan_node", "project_id"),
                "versions", rows("fr_eng_plan_version", "project_id"),
                "materials", rows("fr_eng_material", "project_id"),
                "supplies", rows("fr_eng_supply", "project_id"),
                "receipts", rows("fr_eng_supply_receipt", "project_id"),
                "movements", rows("fr_eng_material_movement", "project_id"),
                "finance", rows("fr_fin_payable", "project_id"));
    }

    private String rows(String table, String projectColumn) {
        return Objects.toString(jdbc.queryForObject("SELECT jsonb_agg(to_jsonb(t) ORDER BY id)::text FROM "
                + table + " t WHERE company_id=? AND " + projectColumn + "=?", String.class, owner.orgId(), project), "");
    }

    private long insertNode(int index, LocalDate start, LocalDate end, String status) {
        long id = next();
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,start_date,end_date,status)
                VALUES (?,?,?,?,'合成节点',?,?,?)
                """, id, owner.orgId(), project, index, start, end, status);
        return id;
    }

    private long material(long node, String name, String status) {
        long id = next();
        jdbc.update("""
                INSERT INTO fr_eng_material(id,company_id,project_id,material_plan_id,node_id,name,unit,quantity,required_date,status)
                VALUES (?,?,?,?,?,?,'包',3,?,?)
                """, id, owner.orgId(), project, id, node, name, START.minusDays(1), status);
        return id;
    }

    private long supply(long materialId, int quantity, String status, LocalDate promise, Long payableId) {
        long id = next();
        jdbc.update("""
                INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,quantity,status,promise_date,payable_id)
                VALUES (?,?,?,?,?,?,?,?)
                """, id, owner.orgId(), project, materialId, quantity, status, promise, payableId);
        return id;
    }

    private static long next() { return IDS.incrementAndGet(); }
}
