// 登录双通道改造静态验证：账号密码登录 + 微信一键登录 + tenant-id。
// 用法：node scripts/verify-login-dual-channel.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const wxml = read('miniprogram/pages/account/index.wxml');
const js = read('miniprogram/pages/account/index.js');
const auth = read('miniprogram/api/auth.js');
const http = read('miniprogram/api/http.js');
const wxss = read('miniprogram/pages/account/index.wxss');

// 1) 双通道 UI：完整账号/密码面板 + 微信一键按钮
assert(wxml.includes("loginMode===(index===0?'account':'wechat')"), '登录页提供账号/微信双通道切换');
assert(wxml.includes('请输入管理员提供的完整账号')&&!wxml.includes('findAccounts'), '账号通道以完整账号密码认证，不匿名匹配');
assert(wxml.includes("'accountLogin'"), '账号通道提供密码登录');
assert(wxml.includes('bindtap="wechatLogin"') && wxml.includes('open-type="getPhoneNumber"'), '微信通道提供一键登录及首次官方手机号授权');
// 切生产剔除批：演示账号入口已下线——断言反向（不得再出现演示登录入口）
assert(!wxml.includes('data-handler="login" bindtap="login"'), '演示账号入口已下线（切生产）');

// 2) 登录逻辑：防重复提交、协议校验、首次微信手机号自动识别
assert(js.includes('if(this.data.loginBusy)return'), '登录动作防重复提交');
assert(js.includes("ensureLoginConsent('account')") && js.includes("ensureLoginConsent('wechat')"), '两种登录方式使用同一协议弹窗守卫');
assert(js.includes('result.needPhone') && js.includes('onWechatPhoneNumber') && !js.includes('bindWechatAfterLogin'), '首次微信手机号授权自动登录');
assert(js.includes("auth.appId()"), '微信登录回传小程序 AppID 供后端白名单校验');
assert(js.includes('auth.myPosts()') && js.includes('preferredPostId'), '登录成功后拉取任职并优先进入默认门店岗位');

// 3) API 层：账号与微信绑定接口、请求头契约
assert(!auth.includes('/platform/auth/account/matches') && auth.includes('accountLoginByName') && auth.includes("'/platform/auth/account/login'"), 'auth.js 仅在密码认证时发送完整账号');
assert(!auth.includes('/platform/auth/wechat-bind') && auth.includes('phoneCode: opts.phoneCode'), '客户端不手动绑定，仅提交微信授权 code');
assert(auth.includes('getAccountInfoSync().miniProgram.appId'), 'auth.js 提供 appId 读取');
assert(http.includes("'tenant-id': tenantId()"), 'http 层所有请求带 tenant-id 头');
assert(http.includes('zs-api-tenant-v1'), 'tenant-id 支持通过 storage 覆盖（默认 1）');

// 4) 快捷登录沿用账号密码登录的品牌主按钮，保留完整账号表单
for (const [, selector, style] of wxss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  if (/login|wechat|\.solid\b/i.test(selector)) {
    assert.doesNotMatch(style, /#07c160\b|wechat-logo\.png/i, '登录按钮不使用官方绿或官方图标');
  }
}
assert(wxss.includes('.account-search')&&!wxss.includes('.account-match'), '仅保留完整账号输入样式');

console.log('verify-login-dual-channel: 全部断言通过（账号密码/微信双通道契约完整）');
