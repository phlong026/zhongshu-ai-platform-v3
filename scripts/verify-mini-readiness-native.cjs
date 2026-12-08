// Use a separate local-only WeChat DevTools copy with API_BASE pointed at this fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const automator = require('miniprogram-automator');

const id = '990043';
const prefix = '/franchise/engineering/';
const projectUrl = prefix + id;
const recordUrl = '/pages/build/record/index?id=' + id;
const issueUrl = projectUrl + '/rectifications/843';
const post = { userId:'43', postId:'143', orgId:'243', tenantId:'1', roleCode:'engineer', orgType:'store',
  permissions:['franchise:engineering:query','franchise:engineering:write'] };
const nodes = Array.from({length:12}, (_, i) => ({id:String(440+i), nodeIndex:i, status:'PENDING',
  name:i === 0 ? '正式开工' : i === 2 ? '主体封顶' : '合成工序 ' + i,
  milestone:i === 0 ? 'START' : i === 2 ? 'TOPPING' : null}));
const project = { id, nodes, status:'PENDING_START', name:'合成工程 · 开工验收', managerUserId:post.userId, managerName:'合成项目经理' };
const issue = { id:'843', title:'合成整改 · 屋面细部复核', state:'REVIEW', ownerName:'合成工程员', ownerUserId:'43', dueDate:'2026-12-15',
  history:['create','assign','submit','return','submit'].map((action, i) => ({id:String(i+1), action, actorName:'合成经办人',
    occurredAt:'2026-12-08 10:00:00', note:'合成记录 ' + (i+1) + '。复查收口和固定连接，复验意见与原记录逐项核对。',
    ...(action==='assign' ? {ownerName:'合成工程员',dueDate:'2026-12-15'} : {})})) };
const auth = { 'zs-api-token-v1':'fixture-mini-43', 'zs-api-post-v1':post.postId, 'zs-api-posts-v1':[post] };
const phase = process.argv[2];
assert.ok(['before','after'].includes(phase) && process.argv[3], 'Usage: npm run check:mini-readiness:native -- before|after evidence-directory');
const out = path.resolve(process.argv[3]);
const apiPort = 19443;
const keys = Object.keys(auth);

async function main() {
  const writes = [];
  const server = http.createServer(async (req, res) => {
    const route = new URL(req.url,'http://localhost').pathname;
    const routes = {
      '/platform/auth/login-policy':{agreementVersion:'fixture-43',privacyVersion:'fixture-43'},
      [prefix+'projects']:[project], [prefix+'projects/contract-filing']:false,
      [projectUrl]:project, [projectUrl+'/materials/summary']:{plans:[]}, [projectUrl+'/collections']:{stages:[],records:[]},
      [projectUrl+'/settle-summary']:{}, [projectUrl+'/followups']:[],
      [projectUrl+'/payment-plan']:{paymentPlan:null,needsRefresh:false,contractChanged:false},
      [projectUrl+'/rectifications']:[issue], [projectUrl+'/rectifications/handlers']:[{id:post.userId,name:'合成工程员'}], [issueUrl]:issue
    };
    let result = {code:404,msg:'合成接口未配置'};
    if (req.method==='GET' && Object.hasOwn(routes, route)) result={code:0,data:routes[route]};
    if (req.method==='PUT' && route===projectUrl+'/plan' && req.headers['x-post-id']===post.postId) {
      let body='';
      for await (const chunk of req) body+=chunk;
      const value=JSON.parse(body);
      writes.push(value);
      value.nodes.forEach((row, i) => { nodes[i].startDate=row.startDate; nodes[i].endDate=row.endDate; });
      result={code:0,data:{nodes}};
    }
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(result));
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(apiPort,'127.0.0.1',resolve));
  let app, installed=false;
  try {
    await fs.mkdir(out,{recursive:true});
    app=await automator.connect({wsEndpoint:process.env.MINI_43_WS || 'ws://127.0.0.1:19444'});
    const setup=await app.evaluate(({keys,token})=>{
      const env=wx.getAccountInfoSync().miniProgram.envVersion;
      const hasApiOverride=wx.getStorageInfoSync().keys.includes('zs-api-base');
      if(env==='develop'&&!hasApiOverride&&wx.getStorageSync('zs-api-token-v1')===token) {
        keys.forEach(key=>wx.removeStorageSync(key));
      }
      return {env,hasAuth:hasApiOverride||wx.getStorageInfoSync().keys.some(key=>keys.includes(key))};
    },{keys,token:auth['zs-api-token-v1']});
    assert.deepEqual(setup,{env:'develop',hasAuth:false},'请使用未登录的独立模拟器副本');
    const shot = async name => { await wait(400); await app.screenshot({path:path.join(out,name+'.png')}); };
    async function find(selector) {
      for (let end=Date.now()+12000; Date.now()<end;) {
        try { const el=await (await app.currentPage()).$(selector); if(el)return el; } catch (_) {}
        await wait(150);
      }
      throw Error('模拟器没有显示 '+selector);
    }
    async function dateChange(selector, value) {
      const page=await app.currentPage();
      const picker=await find(selector);
      const key=await picker.attribute('data-key'), index=Number(await picker.attribute('data-index'));
      await picker.trigger('change',{value});
      await page.waitFor(async()=> (await page.data('form')).nodes[index][key]===value);
      return (await page.data('form')).nodes[index];
    }
    async function showControl(selector, top=340) {
      const control=await find(selector);
      const offset=await control.offset();
      await app.pageScrollTo(Math.max(0,offset.top + await (await app.currentPage()).scrollTop() - top));
      await wait(200);
      return control;
    }
    await app.reLaunch('/pages/account/index?view=login');
    await find('.remember-account');
    const login=await app.currentPage();
    await login.waitFor(async()=>!!await login.data('loginPolicy'));
    assert.equal((await login.data('loginPolicy')).agreementVersion,'fixture-43','请先在模拟器副本配置回环 API');
    await shot('login');
    await app.evaluate(values=>Object.entries(values).forEach(([key,value])=>wx.setStorageSync(key,value)),auth);
    installed=true;
    await app.reLaunch(recordUrl+'&view=overview');
    await find('.hub-action');
    await shot('overview');
    if(phase==='after') await (await find('.start-guide-link')).tap();
    else await app.reLaunch(recordUrl+'&view=start');
    if(phase==='after') assert.match(await (await find('.start-readiness')).text(),/尚未保存[\s\S]*尚未排期[\s\S]*暂无法核实/);
    await shot('start');
    await app.reLaunch(recordUrl+'&view=project');
    await (await find('button[data-url*="/pages/build/issues/index"]')).tap();
    await (await find('.row[data-id="843"]')).tap();
    await find('[data-action="pass"]');
    await shot('rectification');
    const passSize=await (await find('[data-action="pass"]')).size();
    const returnSize=await (await find('[data-action="return"]')).size();
    await showControl('[data-action="pass"]');
    await shot('rectification-actions');
    await app.reLaunch(recordUrl+'&view=prepare');
    const links=await (await app.currentPage()).$$('.eng-link');
    const toggle=(await Promise.all(links.map(async link=>[await link.text(),link]))).find(([label])=>label==='查看或调整');
    assert.ok(toggle,'施工计划查看或调整入口');
    await toggle[1].tap();
    await (await find('.schedule-summary')).tap();
    const selector='.schedule-editor picker';
    const picker=await showControl(selector);
    await shot('picker');
    await (await find('.schedule-editor picker .zs-select-trigger')).tap();
    await shot('picker-tap');
    const {windowWidth,windowHeight}=await app.systemInfo();
    const result={phase,windowWidth,windowHeight,passSize,returnSize,picker:{...await picker.offset(),...await picker.size()},disabled:await picker.property('disabled')};
    if(phase==='after') {
      assert.ok(Math.min(passSize.height,returnSize.height,result.picker.height)>=44);
      assert.equal(result.disabled,'false');
      assert.equal((await dateChange(selector,'2026-12-18')).end,'2026-12-18');
      await app.reLaunch(recordUrl+'&view=project');
      await (await find('.schedule-summary')).tap();
      await dateChange(selector,'2026-12-18');
      const summaries=await (await app.currentPage()).$$('.schedule-summary');
      await summaries[1].tap();
      await dateChange('.schedule-editor picker[data-index="1"][data-key="start"]','2026-12-20');
      await dateChange('.schedule-editor picker[data-index="1"][data-key="end"]','2026-12-22');
      await (await find('[data-action="plan"]')).tap();
      for(let end=Date.now()+10000; !writes.length&&Date.now()<end;) await wait(150);
      assert.equal(writes[0]?.nodes[0].startDate,'2026-12-18');
      assert.equal(writes[0]?.nodes[0].endDate,'2026-12-18');
      assert.equal(writes[0]?.nodes[1].startDate,'2026-12-20');
      assert.equal(writes[0]?.nodes[1].endDate,'2026-12-22');
      await app.reLaunch(recordUrl+'&view=project');
      assert.match(await (await find('.schedule-summary')).text(),/2026-12-18/);
      await shot('picker-saved');
      result.writes=writes.length;
    }
    const reader={...post,postId:'144',userId:'44',roleCode:'boss',permissions:['franchise:engineering:query']};
    await app.evaluate(reader=>{
      wx.setStorageSync('zs-api-post-v1',reader.postId); wx.setStorageSync('zs-api-posts-v1',[reader]);
    },reader);
    await app.reLaunch(recordUrl+'&view=overview');
    assert.equal(await (await find('.hub-action')).text(),'查看施工计划');
    await shot('overview-readonly');
    if(phase==='after') {
      await (await find('.start-guide-link')).tap();
      assert.match(await (await find('.start-readonly')).text(),/无权办理/);
      await shot('start-readonly');
      await app.reLaunch(recordUrl+'&view=project');
      await (await find('.schedule-summary')).tap();
      const readPicker=await showControl(selector);
      assert.equal(await readPicker.property('disabled'),'true');
      assert.equal(await (await app.currentPage()).$('[data-action="plan"]'),null);
      await shot('picker-readonly');
      result.readOnly=true;
    }
    await fs.writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2)+'\n');
    console.log(result);
  } finally {
    try { if(installed)await app.evaluate(keys=>{keys.forEach(key=>wx.removeStorageSync(key));return true;},keys); }
    finally { await app?.disconnect(); server.close(); server.closeAllConnections(); }
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
