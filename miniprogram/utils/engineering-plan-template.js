// 标准一级节点按楼层展开；只恢复结构，不替工程人员填写日期。
const X=require('./access');
const TEMPLATE=[{name:'开工准备'},{name:'施工准备'},{name:'主材确认'},{name:'基础工程'},{name:'主体层',perFloor:true},{name:'封顶验收',milestone:'topping'},{name:'屋面施工'},{name:'外墙包柱、内外粉'},{name:'门窗安装'},{name:'外墙涂料、文化石'},{name:'收尾工程'},{name:'竣工验收'}];
function scheduleTemplates(companyId){
 const rows=X.rawBook(companyId)?.operations?.scheduleTemplates;
 return rows?.length?rows:[{id:'standard-villa',name:'合家美宅标准进度计划',nodes:TEMPLATE}];
}
function applyTemplate(project,template){
 const stages=(template||scheduleTemplates(project.companyId)[0]).nodes;
 const floors=Math.max(1,Math.min(5,Number(project.floors)||2)),rows=[];
 for(const stage of stages){
  const names=stage.perFloor?Array.from({length:floors},(_,i)=>(i+1)+'层主体'):[stage.name];
  for(const name of names)rows.push({id:'n'+(rows.length+1),name,start:'',end:'',status:'待开工',milestone:stage.milestone==='topping'||name==='主体封顶'?'topping':''});
 }
 X.assert(rows.some(n=>n.milestone==='topping'),'模板缺少封顶验收节点');
 return rows;
}
module.exports={scheduleTemplates,applyTemplate};
