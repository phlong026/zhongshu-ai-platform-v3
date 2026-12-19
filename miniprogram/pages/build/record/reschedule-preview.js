const http=require('../../../api/http');
const {dateOf}=require('../../../utils/platform-engineering');
const labels={UNORDERED_CANDIDATE:'未下单候选',KEEP_ORIGINAL:'保留原约定',SOURCE_REVIEW:'需核原单'};
const options=p=>(p?.plan?.nodes||[]).filter(n=>n.active&&n.status!=='已完成'&&n.start&&n.end&&Number.isSafeInteger(n.nodeIndex));
function permitted(page){
 return !page.__disposed&&!page.__inactive&&page.data.view==='project'&&page.data.planEditable&&page.data.own
  &&!page.data.busy&&!page.data.paymentUncertain&&page.__recordScope===page.recordScope()&&page.data.p?.id===String(page.id);
}
function dates(a,b){return dateOf(a)===dateOf(b)?dateOf(a):dateOf(a)+' 至 '+dateOf(b);}
function clear(page){page.__rescheduleRead=null;if(page.data.reschedulePreview)page.setData({reschedulePreview:null});}
function invalidate(page){
 page.__rescheduleRead=null;
 if(!page.data.reschedulePreview)return;
 const {index,name,date}=page.data.reschedulePreview;
 page.setData({reschedulePreview:{index,name,date}});
}
function open(page){
 if(!permitted(page))return;
 const nodes=options(page.data.p);if(!nodes.length)return;
 page.__rescheduleRead=null;
 page.setData({rescheduleNodes:nodes,reschedulePreview:{index:0,name:nodes[0].name,date:nodes[0].start}});
}
function change(page,e,key){
 const field=page.data.reschedulePreview,nodes=options(page.data.p);if(!permitted(page)||!field)return;
 const index=key==='index'?Number(e.detail.value):field.index,selected=nodes[index];
 if(!Number.isInteger(index)||!selected)return;
 page.__rescheduleRead=null;
 page.setData({reschedulePreview:{index,name:selected.name,date:key==='date'?String(e.detail.value):selected.start}});
}
async function read(page){
 const f=page.data.reschedulePreview,node=options(page.data.p)[f?.index],token=page.data.form?.constructionPlanToken;
 if(!permitted(page)||!f||f.loading||!node)return;
 if(!token||!/^\d{4}-\d{2}-\d{2}$/.test(f.date)||f.date===node.start){
  page.setData({'reschedulePreview.error':!token?'请先重新读取已保存的施工计划':'请选择与原计划不同的日期'});return;
 }
 const scope=page.recordScope(),id=String(page.id),request=page.__rescheduleRead={};
 page.setData({reschedulePreview:{index:f.index,name:node.name,date:f.date,loading:true}});
 const current=()=>page.__rescheduleRead===request&&permitted(page)&&page.recordScope()===scope&&String(page.id)===id;
 try{
  const row=await http.get('/franchise/engineering/'+id+'/plan/reschedule/preview',{nodeIndex:node.nodeIndex,newStart:f.date});
  if(!current())return;
  if(row?.projectId!==id||row.previewOnly!==true||row.constructionPlanToken!==token||!Array.isArray(row.nodes)||!Array.isArray(row.materials)
    ||!row.nodes.some(n=>n.nodeId===node.id&&dateOf(n.proposedStart)===f.date)
    ||row.nodes.some(n=>!n?.nodeId||![n.previousStart,n.previousEnd,n.proposedStart,n.proposedEnd].every(dateOf))
    ||row.materials.some(m=>!m?.materialId||!dateOf(m.previousRequiredDate)||!dateOf(m.proposedRequiredDate)||!Object.prototype.hasOwnProperty.call(labels,m.disposition)))throw Error('原计划或材料依据无法核实，请重新读取后预览');
  const nodes=row.nodes.map(n=>({id:n.nodeId,name:n.name,before:dates(n.previousStart,n.previousEnd),after:dates(n.proposedStart,n.proposedEnd)}));
  const materials=row.materials.map(m=>({id:m.materialId,name:m.name,label:labels[m.disposition],before:dateOf(m.previousRequiredDate),
   candidate:m.disposition==='UNORDERED_CANDIDATE'?dateOf(m.proposedRequiredDate):'',promise:dateOf(m.originalPromiseDate)||''}));
  page.setData({reschedulePreview:{index:f.index,name:node.name,date:f.date,nodes,materials,loaded:true}});
 }catch(error){
  if(current())page.setData({reschedulePreview:{index:f.index,name:node.name,date:f.date,error:error?.message||'暂不能读取影响，请稍后重试；没有修改原计划'}});
 }
}
module.exports={options,clear,invalidate,open,change,read};
