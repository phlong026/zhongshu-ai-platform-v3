// Offline, operator-observed measurements for ONE device, network, tab and path.
// No recording, telemetry or application data. Never certifies a deployment.
const fs = require('node:fs');

const percentile95 = values => values.sort((a,b) => a-b)[Math.ceil(values.length*0.95)-1] ?? null;
function measure(batch) {
  const {source,device,network,mode,action,attempts,samples} = batch;
  if (!['device','synthetic'].includes(source) || !['ios','android'].includes(device)
    || !['normal','weak'].includes(network) || !['warm','cold','first'].includes(mode)
    || !['normal','burst','inflight'].includes(action)
    || !Array.isArray(samples) || !samples.length || attempts!==samples.length) throw Error('检查来源、终端、网络、场景和样本数');
  const highlights=[], paints=[], arrivals=[], issues=new Set();
  let maxOffset=null, failed=0;
  for (const [i,s] of samples.entries()) {
    const {tap,highlight,usable,data,offset,defects}=s;
    // Incomplete timing is only legal for an explicitly recorded failure.
    // Preserve every available timestamp, including long tails on failed runs.
    const partial=s.failed===true;
    const timeOk=t=>partial && t==null || Number.isFinite(t) && t>=tap;
    if (!Number.isFinite(tap) || tap<0 || ![highlight,usable,data].every(timeOk)
      || (usable!=null && highlight!=null && usable<highlight)
      || !Array.isArray(defects) || (partial && !defects.length)
      || (offset!==null && !(partial && offset===undefined) && !Number.isFinite(offset))) {
      throw Error('第 '+(i+1)+' 条缺时点、时序不符或缺偏移/异常记录');
    }
    if (defects.length) {
      failed++;
      issues.add('存在失败、可见异常或重复操作');
    }
    if (offset!=null) maxOffset=Math.max(maxOffset||0,Math.abs(offset));
    if (highlight!=null) highlights.push(highlight-tap);
    if (usable!=null) paints.push(usable-tap);
    if (data!=null) arrivals.push(data-tap);
  }
  const usableP95=percentile95(paints);
  if (mode==='warm' && paints.length<20) issues.add('单个热切 Tab 不足 20 次');
  if (mode==='warm' && usableP95>300) issues.add('热切稳定可用 P95 超过 300ms');
  if (maxOffset>4) issues.add('滚动偏差超过 4px');
  return {source,device,network,mode,action,attempts,failed,n:paints.length,highlightP95:percentile95(highlights),usableP95,
    usableMax:paints.at(-1) ?? null,over300:paints.filter(t=>t>300).length,
    dataP95:percentile95(arrivals),maxOffset,issues:[...issues]};
}
module.exports=measure;

if (require.main===module) {
  try {
    const result=measure(JSON.parse(fs.readFileSync(0,'utf8')));
    console.log(JSON.stringify(result,null,2));
    if (result.issues.length) process.exitCode=1;
  } catch {
    console.error('请从标准输入提供同一场景的完整计时 JSON，格式参见 docs/workspace-stability.md');
    process.exitCode=2;
  }
}
