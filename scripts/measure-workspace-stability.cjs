// Offline, operator-observed measurements for ONE device, network, tab and path.
// No recording, telemetry or application data. Never certifies a deployment.
const fs = require('node:fs');

const percentile95 = values => values.sort((a,b) => a-b)[Math.ceil(values.length*0.95)-1];
function measure(batch) {
  const {source,device,network,mode,samples} = batch;
  if (!['device','synthetic'].includes(source) || !['ios','android'].includes(device)
    || !['normal','weak'].includes(network) || !['warm','cold','first'].includes(mode)
    || !Array.isArray(samples) || !samples.length) throw Error('检查来源、终端、网络、场景和样本数');
  const highlights=[], paints=[], arrivals=[], issues=new Set();
  let maxOffset=null;
  for (const [i,s] of samples.entries()) {
    const {tap,highlight,usable,data,offset,defects}=s;
    if (![tap,highlight,usable,data].every(Number.isFinite) || tap<0 || highlight<tap || usable<highlight || data<tap
      || !Array.isArray(defects) || (offset!==null && !Number.isFinite(offset))) {
      throw Error('第 '+(i+1)+' 条缺时点、时序不符或缺偏移/异常记录');
    }
    if (defects.length) issues.add('存在可见异常或重复操作');
    if (offset!==null) maxOffset=Math.max(maxOffset||0,Math.abs(offset));
    highlights.push(highlight-tap); paints.push(usable-tap); arrivals.push(data-tap);
  }
  const usableP95=percentile95(paints);
  if (mode==='warm' && samples.length<20) issues.add('单个热切 Tab 不足 20 次');
  if (mode==='warm' && usableP95>300) issues.add('热切稳定可用 P95 超过 300ms');
  if (maxOffset>4) issues.add('滚动偏差超过 4px');
  return {source,device,network,mode,n:samples.length,highlightP95:percentile95(highlights),usableP95,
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
