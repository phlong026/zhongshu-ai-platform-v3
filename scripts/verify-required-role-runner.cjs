const {requireCases}=require('./required-role-tests.cjs'),assert=require('node:assert/strict');
const {mkdtempSync,writeFileSync,rmSync}=require('node:fs'),os=require('node:os'),path=require('node:path');
const dir=mkdtempSync(path.join(os.tmpdir(),'v3-required-case-'));
try{
 const file=path.join(dir,'cases.cjs');
 writeFileSync(file,"const t=require('node:test');t('real',()=>{});t.skip('skipped',()=>{});t.todo('later');t('broken',()=>{throw Error('broken')});");
 requireCases(file,['real']);
 for(const name of ['renamed','skipped','later','broken'])assert.throws(()=>requireCases(file,[name]));
 console.log('PASS 缺失、跳过、待实现和失败用例都能阻断');
}finally{rmSync(dir,{recursive:true,force:true});}
