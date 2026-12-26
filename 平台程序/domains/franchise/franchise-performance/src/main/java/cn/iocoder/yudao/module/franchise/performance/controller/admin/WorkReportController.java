package cn.iocoder.yudao.module.franchise.performance.controller.admin;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.franchise.performance.PerformancePermissions;
import cn.iocoder.yudao.module.franchise.performance.report.WorkReportPeriod;
import cn.iocoder.yudao.module.franchise.performance.report.WorkReportSnapshotService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.annotation.Resource;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;
import static cn.iocoder.yudao.module.franchise.performance.controller.admin.PerfCommon.requireIdem;
import static cn.iocoder.yudao.module.franchise.performance.controller.admin.PerfCommon.str;

/**
 * 业务 / 工程 / 财务 工作报告（日报 / 周报 / 月报）REST API（前缀：/franchise/reports）。
 * 契约对齐小程序 miniprogram/api/franchise/reports.js 与任务书 §2.4。
 */
@Tag(name = "加盟 - 三线工作报告")
@RestController
@RequestMapping("/franchise/reports")
@Validated
public class WorkReportController {

    @Resource
    private CurrentPost currentPost;
    @Resource
    private WorkReportSnapshotService reports;

    private PostSnapshot post() {
        return currentPost.require();
    }

    @GetMapping("/card")
    @Operation(summary = "单线工作台报告卡片（方案 A）")
    @PreAuthorize("@post.has('" + PerformancePermissions.QUERY + "')")
    public CommonResult<Map<String, Object>> card(
            @RequestParam String line,
            @RequestParam String reportType,
            @RequestParam(required = false) String periodKey) {
        return success(reports.card(post(), line, reportType, periodKey));
    }

    @GetMapping("/overview")
    @Operation(summary = "老板工作台三线汇总看板（方案 D；仅 boss / owner）")
    @PreAuthorize("@post.has('" + PerformancePermissions.QUERY + "')")
    public CommonResult<Map<String, Object>> overview(
            @RequestParam String reportType,
            @RequestParam(required = false) String periodKey) {
        return success(reports.overview(post(), reportType, periodKey));
    }

    @GetMapping("/detail")
    @Operation(summary = "按线与周期获取完整报告详情（方案 C）")
    @PreAuthorize("@post.has('" + PerformancePermissions.QUERY + "')")
    public CommonResult<Map<String, Object>> detail(
            @RequestParam String line,
            @RequestParam String reportType,
            @RequestParam(required = false) String periodKey) {
        return success(reports.detail(post(), line, reportType, periodKey));
    }

    @GetMapping("/periods")
    @Operation(summary = "列出可用报告周期",
            description = "业务员、分组业务主管、工程师和项目经理仅返回授权范围内实时报告的自然周期 periodKey、label。具备对应组织报告权限的岗位返回本店已生成周期及快照 id、version、healthStatus。")
    @PreAuthorize("@post.has('" + PerformancePermissions.QUERY + "')")
    public CommonResult<List<Map<String, Object>>> periods(
            @RequestParam String line,
            @RequestParam String reportType,
            @RequestParam(defaultValue = "12") int limit) {
        return success(reports.periods(post(), line, reportType, limit));
    }

    @GetMapping("/{id:\\d+}")
    @Operation(summary = "按快照 ID 获取完整报告详情（严格校验租户/组织/岗位）")
    @PreAuthorize("@post.has('" + PerformancePermissions.QUERY + "')")
    public CommonResult<Map<String, Object>> getById(@PathVariable long id) {
        return success(reports.getById(post(), id));
    }

    @PostMapping("/{id:\\d+}/read")
    @Operation(summary = "幂等标记已阅（Header 必带 Idempotency-Key）")
    @PreAuthorize("@post.has('" + PerformancePermissions.QUERY + "')")
    public CommonResult<Map<String, Object>> markRead(
            @PathVariable long id,
            @RequestHeader(value = "Idempotency-Key", required = false) String idem) {
        requireIdem(idem);
        return success(reports.markRead(post(), id));
    }

    @PostMapping("/internal/generate")
    @Operation(summary = "手动补偿生成快照（仅门店老板/负责人；遵循 sourceSignature 幂等）")
    @PreAuthorize("@post.has('" + PerformancePermissions.MANAGE + "')")
    public CommonResult<Map<String, Object>> generate(@RequestBody Map<String, Object> body) {
        PostSnapshot actor = post();
        if (!FranchiseRoles.atStore(actor) || !FranchiseRoles.isBoss(actor)) {
            throw new ServiceException(403, "仅门店老板/负责人可手动触发报告快照生成");
        }
        Long tenantId = TenantContextHolder.getTenantId();
        if (tenantId == null || tenantId <= 0) {
            throw new ServiceException(403, "租户上下文缺失");
        }
        var period = WorkReportPeriod.resolve(str(body.get("reportType")), str(body.get("periodKey")), WorkReportPeriod.today());
        var snapshot = reports.generateSnapshot(tenantId, actor.orgId(), str(body.get("line")),
                period.reportType(), period.periodKey());
        // The snapshot transaction is committed here: replays and concurrent line repairs can complete the batch.
        if (period.monthlyDigestDue(WorkReportPeriod.now())) {
            reports.repairMissingMonthlyBossDigest(tenantId, actor.orgId(), period.periodKey());
        }
        return success(snapshot);
    }
}
