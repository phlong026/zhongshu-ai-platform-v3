package cn.iocoder.yudao.module.franchise.finance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.finance.FinCostAllocationService;
import cn.iocoder.yudao.module.franchise.finance.FinFundMovementService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/finance/workbench")
public class FinLedgerBusinessController {
    private final FinCostAllocationService allocations;
    private final FinFundMovementService funds;
    private final CurrentPost current;

    public FinLedgerBusinessController(FinCostAllocationService allocations, FinFundMovementService funds, CurrentPost current) {
        this.allocations = allocations;
        this.funds = funds;
        this.current = current;
    }

    @GetMapping("/allocation-sources")
    @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> allocationSources(@RequestParam String month, @RequestParam(defaultValue="1") int pageNo,
                                             @RequestParam(defaultValue="30") int pageSize) {
        return success(allocations.candidates(current.require().orgId(), month, pageNo, pageSize));
    }

    @GetMapping("/payables/{id}/allocations")
    @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> allocation(@PathVariable long id) {
        return success(allocations.read(current.require().orgId(), id));
    }

    @PostMapping("/payables/{id}/allocations")
    @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> allocate(@PathVariable long id, @RequestHeader("Idempotency-Key") String key,
                                    @RequestBody FinCostAllocationService.Save command) {
        return success(allocations.save(current.require(), key, id, command));
    }

    @GetMapping("/fund-movements")
    @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> funds(@RequestParam String month) {
        return success(funds.list(current.require().orgId(), month));
    }

    @GetMapping("/fund-movements/{id}")
    @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> fund(@PathVariable long id) {
        return success(funds.detail(current.require().orgId(), id));
    }

    @PostMapping("/fund-movements/{id}/corrections")
    @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> proposeTransferCorrection(@PathVariable long id,@RequestHeader("Idempotency-Key") String key,
                                     @RequestBody FinFundMovementService.TransferProposal command) {
        return success(funds.proposeTransferCorrection(current.require(),key,id,command));
    }

    @PostMapping("/fund-movements/{id}/corrections/{correction}/review")
    @PreAuthorize("@post.has('franchise:fin:payment-void')")
    public CommonResult<?> reviewTransferCorrection(@PathVariable long id,@PathVariable long correction,
                                      @RequestHeader("Idempotency-Key") String key,
                                      @RequestBody FinFundMovementService.TransferReview command) {
        return success(funds.reviewTransferCorrection(current.require(),key,id,correction,command));
    }

    @PostMapping("/fund-movements/{id}/reverse")
    @PreAuthorize("@post.has('franchise:fin:payment-void')")
    public CommonResult<?> reverseFund(@PathVariable long id, @RequestHeader("Idempotency-Key") String key,
                                       @RequestBody FinFundMovementService.Reversal command) {
        return success(funds.reverse(current.require(),key,id,command));
    }

    @GetMapping("/fund-movements/registration-result")
    @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> fundRegistration(@RequestParam String key) {
        return success(funds.registrationResult(current.require(), key));
    }

    @PostMapping("/fund-movements")
    @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> funds(@RequestHeader("Idempotency-Key") String key, @RequestBody FinFundMovementService.Entry command) {
        return success(funds.register(current.require(), key, command));
    }
}
