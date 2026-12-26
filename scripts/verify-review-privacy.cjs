const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {render} = require('./role-page-runtime.cjs');
const root = path.resolve(__dirname, '../miniprogram');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const account = read('pages/account/index.wxml');

test('旧包即使请求到了新版政策号，也不能代替阅读新版隐私说明', t => {
 const login=require('../miniprogram/utils/account-login');
 const policy={agreementVersion:'2026-11-15',privacyVersion:'2026-12-26'};
 const saved=new Map([['zs-login-consent-v1',{accepted:true,...policy}]]);
 const previous=global.wx;
 t.after(()=>{if(previous===undefined)delete global.wx;else global.wx=previous;});
 global.wx={getStorageSync:key=>saved.get(key),setStorageSync:(key,value)=>saved.set(key,value)};
 assert.equal(login.consent(policy),null);
 login.saveConsent(policy);
 assert.deepEqual(login.consent(policy),{accepted:true,...policy});
 assert.equal(login.consent({...policy,privacyVersion:'next'}),null);
});

test('原生手机号组件只出现在已覆盖的快捷登录页，其他入口不能重复收集', () => {
 const found=[];
 for (const file of fs.readdirSync(root,{recursive:true}).filter(x=>x.endsWith('.wxml'))) {
  for(const match of read(file).matchAll(/open-type\s*=\s*['"]getPhoneNumber['"]/gi)) found.push(file.replaceAll('\\','/'));
 }
 assert.deepEqual(found,['pages/account/index.wxml']);
});

test('登录前和账号页共用隐私政策，说明授权、用途、受托处理和收回渠道', () => {
 const policy=account.split('<template name="loginPrivacy">')[1].split('</template>')[0];
 for(const topic of ['2026-12-26','手机号','自动关联','剪贴板','客户','声音','数字人','受托','撤回','注销','联系我们']) {
  assert(policy.includes(topic),'缺少政策说明 '+topic);
 }
 assert.match(account,/is="loginPrivacy"/);
 assert.match(account,/consentDocument==='agreement'\?'loginAgreement':'loginPrivacy'/);
 assert.match(account,/bindtap="openClosure"/);
 assert.match(account,/bindtap="cancelClosure"/);
 assert.match(account,/bindtap="submitClosure"/);
 assert.match(account,/closureReceipt/);
 assert.doesNotMatch(account,/data-key="delete"/);
});

test('总部未配置或非法主机时隐藏电脑核对，配置合法可用，门店导出保持可用', () => {
 const finance='pages/admin/finance-desk/';
 const FrLink=require('../miniprogram/utils/fr-web-link');
 const buttons=(hq,host)=>{
  const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
  const canCopyFrLink=!!FrLink.buildFromContext(host,'/fr/finance');
  const nodes=render(path.join(root,finance+'month-reconciliation.wxml'),{
   hq,canCopyFrLink,journeyEnabled:!hq,monthClosing:{currentRows:[],status:'ready'}
  });
  return flat(nodes).filter(node=>node.tag==='button').map(node=>node.attrs.bindtap);
 };
 assert(!buttons(true,'').includes('copyFrLink'));
 assert(!buttons(true,'http://test.invalid').includes('copyFrLink'));
 assert(buttons(true,'https://example.invalid').includes('copyFrLink'));
 assert(buttons(false,'').includes('exportMonthClosing'));
 assert(!buttons(false,'https://example.invalid').includes('copyFrLink'));
 assert.match(read(finance+'index.js'),/canCopyFrLink:\s*!!financeWebLink\(\)/);
 assert.doesNotMatch(FrLink.NOT_CONFIGURED,/FR_HOST|storage|env\.js/);
});
