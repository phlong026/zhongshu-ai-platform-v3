const monthPattern=/^\d{4}-(0[1-9]|1[0-2])$/;
const incomplete='对账汇总金额或笔数不完整，请重新读取';
const cancelled=error=>/cancel|取消/i.test(String(error?.errMsg||error?.message||''));

function centsText(cents){
 const digits=String(Math.abs(cents)).padStart(3,'0');
 return (cents<0?'-':'')+digits.slice(0,-2)+'.'+digits.slice(-2);
}
function textCell(value){
 const text=String(value);
 // Text is quoted and never interpreted as a spreadsheet formula. Signed amounts use numeric cells.
 const literal=/^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text)?"'"+text:text;
 return '"'+literal.replace(/"/g,'""')+'"';
}
const storeCode=require('../../../utils/export-store-code');
function csv(month,rows,code){
 if(!monthPattern.test(month)||!Array.isArray(rows)||!rows.length)throw Error(incomplete);
 const head=[
  ['月末对账汇总','',''],['对账月份',month+'（自然月）',''],['数据范围','当前门店',code?'导出标识 '+code:''],
  ['说明','已入账收支不含内部互转；导出不代表确认对账。',''],['项目','金额（元）','笔数']
 ].map(row=>row.map(textCell).join(','));
 const data=rows.map(({label,amountCents,count})=>{
  if(typeof label!=='string'||!Number.isSafeInteger(amountCents)||(count!==undefined&&(!Number.isSafeInteger(count)||count<0)))throw Error(incomplete);
  return [textCell(label),centsText(amountCents),count??''].join(',');
 });
 return '\ufeff'+head.concat(data).join('\r\n')+'\r\n';
}

function fileOutput(wx,code){
 if(!/^[0-9A-F]{12}$/.test(code))throw Error('门店信息未核实，请重新进入');
 const root=wx.env?.USER_DATA_PATH;
 const platform=String(wx.getDeviceInfo?.()?.platform||wx.getSystemInfoSync?.()?.platform||'').toLowerCase();
 const useDisk=['windows','mac'].includes(platform)&&typeof wx.saveFileToDisk==='function';
 if(!root||typeof wx.getFileSystemManager!=='function'||(!useDisk&&typeof wx.shareFileMessage!=='function'))return null;
 const fs=wx.getFileSystemManager();
 if(typeof fs?.writeFileSync!=='function'||typeof fs.unlinkSync!=='function')return null;
 return async (month,data,alive)=>{
  if(!alive())return;
  const base='月末对账-'+month+'-'+code,name=base+'.csv';
  const filePath=root+'/'+base+'-'+Date.now()+'-'+Math.random().toString(36).slice(2,8)+'.csv';
  try{
   try{fs.writeFileSync(filePath,data,'utf8');}catch{throw Error('写入对账表格失败，请重试');}
   if(!alive())return;
   // Native Save As / recipient picker only. No recipient is selected by the mini-program.
   await new Promise((success,reject)=>{
    const fail=error=>cancelled(error)?success():reject(Error('文件保存或发送未完成，请重试'));
    try{
     if(useDisk)wx.saveFileToDisk({filePath,success,fail});
     else wx.shareFileMessage({filePath,fileName:name,success,fail});
    }catch(error){fail(error);}
   });
  }finally{
   // Wait for the native dialog to finish reading from the local file before removing it.
   try{fs.unlinkSync(filePath);}catch{}
  }
 };
}
module.exports={csv,fileOutput,storeCode};
