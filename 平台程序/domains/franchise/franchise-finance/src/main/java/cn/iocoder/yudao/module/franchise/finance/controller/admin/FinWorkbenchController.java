package cn.iocoder.yudao.module.franchise.finance.controller.admin;
import cn.iocoder.yudao.module.franchise.finance.*;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.web.bind.annotation.*;
import org.springframework.security.access.prepost.PreAuthorize;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;
import java.util.*;
@RestController
@RequestMapping("/franchise/finance/workbench")
public class FinWorkbenchController {
    private final FinWorkbenchService service;private final CurrentPost current;
    public FinWorkbenchController(FinWorkbenchService service,CurrentPost current){this.service=service;this.current=current;}
    @GetMapping("/desk") @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<FinWorkbenchService.Desk> desk(){return success(service.desk(current.require()));}
    @GetMapping("/payment-options") @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<FinWorkbenchService.PaymentOptions> paymentOptions(){return success(service.paymentOptions(current.require()));}
    @GetMapping("/books") @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> books(@RequestParam(required=false) String keyword){return success(service.books(current.require().orgId(),keyword));}
    @PostMapping("/books") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> create(@RequestHeader("Idempotency-Key") String key,@RequestBody FinWorkbenchService.BookCommand cmd){return success(Map.of("id",String.valueOf(service.createBook(current.require(),key,cmd))));}
    @GetMapping("/book-sources") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> sources(@RequestParam(required=false) String keyword,@RequestParam(required=false) Long customerId){return success(service.bookSources(current.require().orgId(),keyword,customerId));}
    @PostMapping("/books/{id}/project/{project}") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> link(@PathVariable long id,@PathVariable long project,@RequestHeader("Idempotency-Key") String key,@RequestBody(required=false) FinWorkbenchService.BookSource source){service.linkProject(current.require(),id,project,key,source);return success(true);}
    @GetMapping("/ledger") @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> ledger(@RequestParam String scope,@RequestParam(required=false) String month){return success(month==null?service.ledger(current.require().orgId(),scope):service.ledger(current.require().orgId(),scope,month));}
    @GetMapping("/reimbursements") @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> reimbursements(){return success(service.reimbursements(current.require().orgId()));}
    @PostMapping("/reimbursements/{id}/recover") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> recover(@PathVariable long id,@RequestHeader("Idempotency-Key") String key,@RequestBody FinWorkbenchService.Recovery cmd){return success(Map.of("receiptId",String.valueOf(service.recoverEmployee(current.require(),id,key,cmd))));}
    @PostMapping("/entries/{id}/supplement") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> supplement(@PathVariable long id,@RequestHeader("Idempotency-Key") String key,@RequestBody FinWorkbenchService.Supplement cmd){service.supplement(current.require(),id,key,cmd);return success(true);}
    @GetMapping("/staff") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> staff(){return success(service.staff(current.require().orgId()));}
    @GetMapping("/payables/{id}/terms") @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> terms(@PathVariable long id){return success(service.payableTerms(current.require(),id));}
    @PostMapping("/payables/{id}/adjust") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> adjust(@PathVariable long id,@RequestHeader("Idempotency-Key") String key,@RequestBody FinWorkbenchService.PayableAdjustment cmd){service.adjustPayable(current.require(),id,key,cmd);return success(true);}
    @PostMapping("/payables/{id}/assign") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> assign(@PathVariable long id,@RequestHeader("Idempotency-Key") String key,@RequestBody FinWorkbenchService.Assignment cmd){service.assignPayable(current.require(),id,key,cmd);return success(true);}
    @PostMapping("/entries") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> register(@RequestHeader("Idempotency-Key") String key,@RequestBody FinWorkbenchService.EntryCommand cmd){
        try {
            return success(Map.of("id",String.valueOf(service.register(current.require(),key,cmd))));
        } catch (FinWorkbenchService.DuplicateExpenseReview review) {
            CommonResult<Map<String,Object>> result=CommonResult.error(
                    cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.DUPLICATE_EXPENSE_REVIEW);
            result.setData(Map.of("state","DUPLICATE_EXPENSE_REVIEW","candidates",review.candidates()));
            return result;
        }
    }
    // Old servers ignore unknown JSON properties. Only this route proves support for validating directory IDs.
    @PostMapping("/receipt-accounts/entries") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> directoryReceipt(@RequestHeader("Idempotency-Key") String key,@RequestBody FinWorkbenchService.EntryCommand cmd){
        if(cmd.receiptAccountId()==null) throw cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception(
                cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.RECEIPT_ACCOUNT_UNAVAILABLE);
        return success(Map.of("id",String.valueOf(service.register(current.require(),key,cmd))));
    }
    @PostMapping("/entries/candidates") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> expenseCandidates(@RequestBody FinWorkbenchService.EntryCommand cmd){
        return success(Map.of("candidates",service.expenseCandidates(current.require(),cmd)));
    }
    @GetMapping("/entries/registration-result") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> registrationResult(@RequestParam("key") String key,
                                               @RequestParam(value="reimbursementId",required=false) Long reimbursementId){
        var post=current.require();
        return success(reimbursementId==null ? service.registrationResult(post,key)
                : service.employeeRecoveryRegistrationResult(post,reimbursementId,key));
    }
}
