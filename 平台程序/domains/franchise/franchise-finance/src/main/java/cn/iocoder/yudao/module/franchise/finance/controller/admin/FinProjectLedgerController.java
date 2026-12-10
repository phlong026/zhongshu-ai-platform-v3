package cn.iocoder.yudao.module.franchise.finance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.finance.FinPermissions;
import cn.iocoder.yudao.module.franchise.finance.FinProjectAccountingService;
import cn.iocoder.yudao.module.franchise.finance.FinProjectLedgerService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@Validated
@RequestMapping("/franchise/finance/projects/{projectId}/ledger")
public class FinProjectLedgerController {
    private final CurrentPost currentPost;
    private final FinProjectLedgerService ledger;
    private final FinProjectAccountingService accounting;

    public FinProjectLedgerController(CurrentPost currentPost, FinProjectLedgerService ledger,
                                      FinProjectAccountingService accounting) {
        this.currentPost = currentPost;
        this.ledger = ledger;
        this.accounting = accounting;
    }

    @GetMapping("/manager")
    @PreAuthorize("@post.has('franchise:engineering:query')")
    public CommonResult<FinProjectLedgerService.ManagerLedger> managerLedger(
            @PathVariable("projectId") @Positive long projectId,
            @RequestParam(value = "pageNo", defaultValue = "1") @Positive int pageNo,
            @RequestParam(value = "pageSize", defaultValue = "20") @Min(1) @Max(100) int pageSize,
            @RequestParam(value = "section", defaultValue = "") String section) {
        return success(ledger.managerPage(currentPost.require(), projectId, pageNo, pageSize, section, accounting));
    }

    @GetMapping("/manager-access")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<FinProjectLedgerService.ManagerAccess> managerAccess(@PathVariable("projectId") @Positive long projectId) {
        return success(ledger.managerAccess(currentPost.require(), projectId));
    }

    public record ManagerAccessRequest(@NotNull @Positive Long managerUserId,
                                       @NotNull @Size(max = 4) List<@NotNull String> sections) {}

    @PutMapping("/manager-access")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<FinProjectLedgerService.ManagerAccess> saveManagerAccess(
            @PathVariable("projectId") @Positive long projectId, @Valid @RequestBody ManagerAccessRequest request) {
        return success(ledger.saveManagerAccess(currentPost.require(), projectId, request.managerUserId(), request.sections()));
    }
}
