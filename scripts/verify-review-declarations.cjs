const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { render } = require('./role-page-runtime.cjs');

const root = path.resolve(__dirname, '..');
const mini = path.join(root, 'miniprogram');
const read = file => fs.readFileSync(path.join(mini, file), 'utf8');
const providers = [
  ['Diadi', '分享链接', '解析', 'gateway.diadi.cn'],
  ['DashScope', '音视频', '转写', 'dashscope.aliyuncs.com', 'fun-asr', 'fun-asr-flash-2026-06-15'],
  ['DeepSeek', '文案', '改写', 'api.deepseek.com', 'deepseek-chat'],
  ['HiFly', '声音样本', '口播', 'hfw-api.hifly.cc'],
  ['Metaso', '参考图', '生成视频', 'metaso.cn', 'MiniMax-H3']
];

test('登录前阅读政策只显示一个标题，指引入口与返回确认同时可用', () => {
  const nodes = render(path.join(mini, 'pages/account/index.wxml'), {
    view: 'login', consentOpen: true, consentDocument: 'policy', form: {}
  });
  const flatten = list => list.flatMap(n => [n, ...flatten(n.children || [])]);
  const visible = flatten(nodes);
  assert.equal(visible.filter(n => n.text === '隐私政策').length, 1);
  const buttons = visible.filter(n => n.tag === 'button').map(n => n.attrs.bindtap);
  assert(buttons.includes('openPrivacyGuide'));
  assert(buttons.includes('backToConsent'));
  assert(!buttons.includes('confirmLoginConsent'));
});

test('隐私政策逐项说明创作服务、素材与用途，克隆确认前可知接收方', () => {
  const policy = read('pages/account/index.wxml').split('<template name="loginPrivacy">')[1].split('</template>')[0];
  const paragraphs = policy.match(/<text\b[^>]*>[^<]*<\/text>/g);
  for (const [name, data, purpose] of providers) {
    assert(paragraphs.some(p => p.includes(name) && p.includes(data) && p.includes(purpose)), name + ' 的用途或素材未说明');
  }
  for (const topic of ['MiniMax-H3', '企业积分', '拨打', '转发', '保存', '粘贴']) assert(policy.includes(topic), topic);
  const consent = read('pages/studio/characters/index.wxml').split('class="clone-consent"')[1].split('<checkbox-group')[0];
  assert.match(consent, /HiFly/);
});

const files = [
  'pages/ai-video/index', 'pages/build/record/index', 'pages/contract-documents/index',
  'pages/customer-flow/index', 'pages/customer-flow/supplements/index', 'pages/external-entrust/files',
  'pages/external-handover/files', 'pages/studio/characters/clone-upload', 'pages/studio/material-library',
  'pages/workflow/commission/index', 'pages/workflow/payment-plan/index', 'utils/finance-voucher'
];
const exportFiles = ['pages/admin/finance-desk/month-reconciliation-export', 'utils/business-document'];
const reviewed = {
  chooseMessageFile: files,
  chooseMedia: [...files, 'pages/account/index', 'pages/build/issues/index', 'pages/build/material-flow/index', 'pages/studio/publication-cover'],
  chooseImage: ['pages/studio/publication-cover'],
  saveImageToPhotosAlbum: ['design-migration/pages/ai-design/result', 'design-migration/utils/budget-share',
    'pages/workflow/commission/order-sheet', 'pages/workflow/quote-export/index'],
  getClipboardData: ['utils/sales-creation-page'],
  setClipboardData: ['pages/account/index', 'pages/admin/finance-desk/index', 'pages/admin/owner-page', 'pages/profile/profile-page', 'pages/studio/index'],
  makePhoneCall: ['utils/sales-customers-page'],
  shareFileMessage: [...exportFiles, 'pages/account/training/index', 'pages/build/record/index', 'pages/headquarters/files', 'pages/workflow/quote-export/index'],
  saveFileToDisk: exportFiles,
  getDeviceInfo: [...exportFiles, 'api/runtime-base'],
  requestVirtualPayment: ['pages/wallet/company-recharge/index']
};
const pendingReview = [
  'getLocation', 'chooseLocation', 'getFuzzyLocation', 'startLocationUpdate', 'startLocationUpdateBackground',
  'onLocationChange', 'choosePoi', 'chooseContact', 'addPhoneContact', 'chooseAddress', 'getUserInfo', 'getUserProfile',
  'getRecorderManager', 'startRecord', 'createCameraContext', 'chooseVideo', 'saveVideoToPhotosAlbum', 'getWeRunData'
];
// 部分调用由包装器按字符串派发，不能只检查 wx. 前缀。
const apiPattern = new RegExp('\\b(' + [...Object.keys(reviewed), ...pendingReview].join('|') + ')\\b', 'g');
function checkFile(file, source) {
  if (file.endsWith('.wxml')) {
    const components = /<web-view\b|<(?:camera|live-pusher)\b|\bshow-location\b|(?:open-type|type)\s*=\s*["'](?:getPhoneNumber|getRealtimePhoneNumber|chooseAvatar|getUserInfo|nickname)["']/gi;
    for (const [hit] of source.matchAll(components)) {
      if (/^<web-view/i.test(hit) && file === 'pages/studio/characters/transfer.wxml') continue;
      if (/["'](?:getPhoneNumber|chooseAvatar|nickname)["']$/i.test(hit) && file === 'pages/account/index.wxml') continue;
      assert.fail(file + ' 新增隐私组件，需复核申报：' + hit);
    }
    return;
  }
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const api of new Set(code.match(apiPattern))) {
    assert(reviewed[api]?.includes(file.slice(0, -3)), file + ' 新增隐私调用，需复核申报：' + api);
  }
}

test('敏感能力按实际调用文件核对，新增用途需同步核对隐私指引', () => {
  const app = JSON.parse(read('app.json'));
  assert.deepEqual(app.requiredPrivateInfos || [], []);
  assert.deepEqual(app.permission || {}, {});
  for (const file of fs.readdirSync(mini, { recursive: true })) {
    if (/\.(js|wxml)$/.test(file)) checkFile(file.replaceAll('\\', '/'), read(file));
  }
});

test('可识别包装调用、动态属性和额外采集组件，同一接口不能扩展到未核对的页面', () => {
  checkFile('utils/sales-creation-page.js', "call(wx, 'getClipboardData')");
  for (const code of ["call(wx, 'getClipboardData')", "wx['getLocation']()", 'wx.getRecorderManager()']) {
    assert.throws(() => checkFile('app.js', code), /需复核申报/);
  }
  assert.throws(() => checkFile('pages/account/index.wxml', '<camera/>'), /需复核申报/);
});

test('申报对照表保留接入地址、模型和隐私接口，便于逐项核验材料', () => {
  const table = fs.readFileSync(path.join(root, 'docs/微信审核与隐私申报.md'), 'utf8');
  for (const [name, , , host, ...models] of providers) {
    const row = table.split('\n').find(line => line.includes(host));
    for (const item of [name, ...models]) assert(row?.includes(item), item);
  }
  for (const api of [...Object.keys(reviewed), 'getPhoneNumber', 'chooseAvatar', 'nickname']) assert(table.includes(api), api);
});

// 配对任务把后端固定在工作区，小程序位于独立工作树。单端检查无需下载后端。
const backend = process.env.WECHAT_REVIEW_BACKEND || (process.env.BACKEND_REV && process.env.GITHUB_WORKSPACE);
if (backend) test('配对后端的创作客户端、服务地址和模型与本次申报范围一致', () => {
  const source = path.join(backend, '平台程序/domains/franchise/franchise-content/src/main/java/cn/iocoder/yudao/module/franchise/content');
  const java = file => fs.readFileSync(path.join(source, file + '.java'), 'utf8');
  const properties = java('provider/ContentProviderProperties');
  const hosts = [...properties.matchAll(/\bbaseUrl\s*=\s*"https:\/\/([^"]+)"/g)].map(m => m[1]);
  const models = [...(properties + java('provider/MetasoH3Client')).matchAll(/\b(?:model|flashModel|MODEL)\s*=\s*"([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(hosts.sort(), providers.map(row => row[3]).sort());
  assert.deepEqual(models.sort(), providers.flatMap(row => row.slice(4)).sort());
  const clients = [...java('provider/ContentProviderConfiguration').matchAll(/new\s+(\w+Client)\s*\(/g)].map(m => m[1]);
  assert.deepEqual(clients.sort(), ['DashScopeAsrClient', 'DeepSeekChatClient', 'DiadiLinkClient', 'HiflyOralClient', 'MetasoH3Client']);
  for (const service of ['ContentCloneService', 'ContentCloneUploadService']) {
    assert.match(java('content/' + service), /new HiflyCloneClient\(properties\.getHifly\(\)/);
  }
});
