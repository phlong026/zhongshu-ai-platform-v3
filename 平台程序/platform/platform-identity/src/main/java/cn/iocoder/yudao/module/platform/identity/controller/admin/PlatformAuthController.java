package cn.iocoder.yudao.module.platform.identity.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.ratelimiter.core.annotation.RateLimiter;
import cn.iocoder.yudao.framework.ratelimiter.core.keyresolver.impl.ClientIpRateLimiterKeyResolver;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.module.platform.identity.FranchiseAccountAuthService;
import cn.iocoder.yudao.module.platform.identity.StaffSmsLoginService;
import cn.iocoder.yudao.module.platform.identity.StaffWechatExplicitBindingService;
import cn.iocoder.yudao.module.platform.identity.StaffWechatLoginService;
import cn.iocoder.yudao.module.platform.identity.WechatLoginResult;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.AccountLoginReqVO;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.AccountLoginRespVO;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.AccountMatchReqVO;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.AccountMatchesRespVO;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.SmsCaptchaSendReqVO;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.SmsLoginReqVO;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.SmsLoginRespVO;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.WechatBindReqVO;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.WechatLoginReqVO;
import cn.iocoder.yudao.module.platform.identity.controller.admin.vo.WechatLoginRespVO;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.annotation.Resource;
import jakarta.annotation.security.PermitAll;
import jakarta.validation.Valid;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.GetMapping;
import cn.iocoder.yudao.module.platform.identity.LoginPolicy;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

/**
 * 员工登录。员工是后台用户，Web 与小程序都走 /admin-api；请求需带租户头 tenant-id。
 */
@Tag(name = "平台 - 员工登录")
@RestController
@RequestMapping("/platform/auth")
@Validated
public class PlatformAuthController {

    @Resource
    private StaffWechatLoginService staffWechatLoginService;
    @Resource
    private StaffSmsLoginService staffSmsLoginService;
    @Resource
    private FranchiseAccountAuthService franchiseAccountAuthService;
    @Resource
    private StaffWechatExplicitBindingService explicitBindingService;

    @GetMapping("/login-policy")
    @PermitAll
    public CommonResult<LoginPolicy.Policy> loginPolicy() { return success(LoginPolicy.current()); }

    @PostMapping("/account/matches")
    @PermitAll
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    @Operation(summary = "兼容旧客户端：匿名账号候选已停用")
    public CommonResult<AccountMatchesRespVO> accountMatches(@Valid @RequestBody AccountMatchReqVO req) {
        return success(new AccountMatchesRespVO(java.util.List.of(), false));
    }

    @PostMapping("/account/login")
    @PermitAll
    // [2026-12-01 安全整改，审计 raw/01 C9] 密码锁定是 per-user 的（5 次/15 分钟），无 IP 限流时
    // 攻击者可周期性重锁任意老板账号或对海量账号低速喷洒。与 C 端 AppAuthController 同口径。
    @RateLimiter(time = 60, count = 30, keyResolver = ClientIpRateLimiterKeyResolver.class)
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    @Operation(summary = "加盟商账号密码登录；初始密码首次使用时强制修改")
    public CommonResult<AccountLoginRespVO> accountLogin(@Valid @RequestBody AccountLoginReqVO req) {
        LoginPolicy.require(req.getConsent(), req.getLoginVersion());
        FranchiseAccountAuthService.LoginResult result = req.getLoginName() != null && !req.getLoginName().isBlank()
                ? franchiseAccountAuthService.loginByName(req.getLoginName(), req.getPassword(), req.getNewPassword())
                : franchiseAccountAuthService.login(req.getAccountId(), req.getPassword(), req.getNewPassword());
        AccountLoginRespVO resp = new AccountLoginRespVO().setRequirePasswordChange(result.requirePasswordChange())
                .setUserId(result.userId()).setPreferredPostId(result.preferredPostId()).setAccountId(result.accountId())
                .setLoginName(result.loginName()).setOrgName(result.orgName());
        if (result.token() != null) resp.setAccessToken(result.token().accessToken())
                .setRefreshToken(result.token().refreshToken()).setExpiresTime(result.token().expiresTime());
        return success(resp);
    }

    @PostMapping("/wechat-bind")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    @Operation(summary = "将当前已登录账号与微信绑定")
    public CommonResult<Boolean> bindWechat(@Valid @RequestBody WechatBindReqVO req) {
        explicitBindingService.bind(req.getAppid(), req.getLoginCode(), SecurityFrameworkUtils.getLoginUserId());
        return success(true);
    }

    @PostMapping("/wechat-login")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    @PermitAll
    // [2026-12-01 安全整改，审计 raw/01 C9] code2session 是微信侧计费/限频调用，需挡 IP 级滥用。
    @RateLimiter(time = 60, count = 30, keyResolver = ClientIpRateLimiterKeyResolver.class)
    @Operation(summary = "小程序员工微信登录")
    public CommonResult<WechatLoginRespVO> wechatLogin(@Valid @RequestBody WechatLoginReqVO req) {
        LoginPolicy.require(req.getConsent(), req.getLoginVersion());
        WechatLoginResult result = staffWechatLoginService.login(req.getAppid(), req.getLoginCode(), req.getPhoneCode());
        WechatLoginRespVO resp = new WechatLoginRespVO().setNeedPhone(result.needPhone()).setUserId(result.userId());
        if (result.token() != null) {
            resp.setAccessToken(result.token().accessToken())
                    .setRefreshToken(result.token().refreshToken())
                    .setExpiresTime(result.token().expiresTime());
        }
        return success(resp);
    }

    @PostMapping("/sms/send")
    @PermitAll
    // [2026-12-01 安全整改，审计 raw/01 C9] 手机号维度的 60s/日限流已有；IP 维度收紧到 10 次/分，
    // 防止单一来源对大量手机号轮喷验证码（短信轰炸/费用面）。
    @RateLimiter(time = 60, count = 10, keyResolver = ClientIpRateLimiterKeyResolver.class)
    @Operation(summary = "发送登录短信验证码（60s 一条、每日上限，内置限流）")
    public CommonResult<Boolean> sendSmsCaptcha(@Valid @RequestBody SmsCaptchaSendReqVO req) {
        staffSmsLoginService.sendCaptcha(req.getMobile());
        return success(true);
    }

    @PostMapping("/sms/login")
    @PermitAll
    // [2026-12-01 安全整改，审计 raw/01 C9] 验证码一次性（错 5 次作废）已限手机号维度；IP 维度防扫号。
    @RateLimiter(time = 60, count = 30, keyResolver = ClientIpRateLimiterKeyResolver.class)
    @Operation(summary = "小程序员工手机号验证码登录")
    public CommonResult<SmsLoginRespVO> smsLogin(@Valid @RequestBody SmsLoginReqVO req) {
        WechatLoginResult result = staffSmsLoginService.login(req.getMobile(), req.getCaptcha());
        SmsLoginRespVO resp = new SmsLoginRespVO().setUserId(result.userId());
        if (result.token() != null) {
            resp.setAccessToken(result.token().accessToken())
                    .setRefreshToken(result.token().refreshToken())
                    .setExpiresTime(result.token().expiresTime());
        }
        return success(resp);
    }

}
