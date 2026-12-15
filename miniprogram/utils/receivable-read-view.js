const http=require('../api/http');
const receivableView='verified-v1';
const confirmsReceivableView=result=>result?.receivableView===receivableView;

// Negotiate the read shape only; no version flag belongs in a write or permission check.
function read(path,data){
 return http.get(path,{...data,receivableView}).then(result=>confirmsReceivableView(result)
  ?result:{...result,oldReceivableView:true});
}
module.exports={read,confirmsReceivableView};
