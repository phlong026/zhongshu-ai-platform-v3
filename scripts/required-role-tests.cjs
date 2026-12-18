const {spawnSync}=require('node:child_process');
const path=require('node:path');

// Include only named cases: node --test exits zero when a name vanishes or is skipped.
function requireCases(file,names) {
  if (!names.length || new Set(names).size!==names.length) throw Error('empty or duplicate required names');
  const pattern=names.map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
  const env={...process.env};delete env.NODE_TEST_CONTEXT;
  const child=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-name-pattern','^(?:'+pattern+')$',file],{env,encoding:'utf8'});
  const lines=String(child.stdout||'').split(/\r?\n/);
  if(child.error||child.status!==0)throw Error('Required tests failed: '+file+'\n'+(child.error||child.stderr||'')+lines.join('\n'));
  for(const name of names){
    if(lines.filter(line=>/^ok \d+ - /.test(line)&&line.replace(/^ok \d+ - /,'')===name).length!==1)
      throw Error('Required case missing, skipped, TODO or duplicated: '+name+' ('+file+')');
    console.log('PASS '+name);
  }
}
const gates={
  'sales-publication':['live-manual-publication','link backfill uses a registered account ID and captures the lead with the publication source'],
  'sales-creation-chain':['studio-lists','digital submit hands tracking to the live task-center page, saves once, and never polls the creator'],
  'sales-design':['customer-flow-page','05测量没有设计委托或设计合同入口，06默认展示设计和报价原件及全部必办字段'],
  'business-four-flows':['customer-flow-page','进度卡与全部步骤按原单状态显示，跨步补录与切换保留草稿','八步都完成后默认查看开工原单，单一未完成步骤保留待办状态','07 正式合同签后直达本客户工程移交，首次打开不创建委托'],
  'guest-home-role-nav':['launch-experience','未登录访客仍然看到带图的平台首页和登录入口','已登录冷启动：停留骨架 → 并行预下载落地分包 → 任职复核通过后进入工作台'],
  'sales-todo-order':['todo-preview','业务待办保留服务端先后、已核期次与原单，等待事项不能办理'],
  'finance-todo-order':['todo-preview','财务待办保留服务端先后、已核期次与原单，等待事项不能办理','门店财务首页仅预览第一项，保留金额、状态、真实操作与原单，切岗收起'],
  'owner-business-kpi':['boss-home','老板首页和业务部门的待移交同用明细项数，不改变原单范围'],
  'owner-business-performance':['performance-cycle-review','复核只针对本组织他人，保留精确原单和金额，签名变化以退回结果显示','前台刷新隐藏旧团队资料，岗位切换后早到和晚到响应均不会恢复旧权限']
};
function run(key){const [suite,...names]=gates[key];requireCases(path.join(__dirname,'verify-'+suite+'.cjs'),names);}
module.exports={requireCases,run};
if(require.main===module)for(const key of Object.keys(gates))run(key);
