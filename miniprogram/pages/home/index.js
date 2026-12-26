const Access=require('../../utils/access');
const auth=require('../../api/auth');
const http=require('../../api/http');
const O=require('../../utils/organization');
const Preload=require('../../utils/subpackage-preload');
const {STATIC_ASSET_BASE}=require('../../config/env');
// 弱网下任职复核可能很慢：骨架停留超过这个时长才出一行提示，平时不打扰。
const RESUME_SLOW_MS=1200;
require('../../utils/sales-native-tab').register('creation', {
 data:{staticBase:STATIC_ASSET_BASE,roles:[{name:'业务',description:'内容获客 · 客户跟进',icon:'team'},{name:'工程',description:'节点管理 · 项目交付',icon:'home-engineer-icon'},{name:'财务',description:'收支办理 · 账目协同',icon:'money'},{name:'门店负责人',description:'团队协作 · 经营掌握',icon:'home-chart-icon'}],steps:[{name:'创作获客',icon:'home-video-icon'},{name:'客户经营',icon:'team'},{name:'工程交付',icon:'home-engineer-icon'},{name:'财务协同',icon:'money'}],resuming:!!http.token(),resumeSlow:false,resumeFailed:false,resumeId:''},
 onShow(){
  const seq=this.__resumeSeq=(this.__resumeSeq||0)+1;
  this.clearResumeTimer();
  if(http.token()){
   // 复核期间只渲染启动骨架，不渲染未登录首页；同时按上次岗位预下载落地工作台所在分包，与复核并行。
   Preload.preload([Preload.landingPackage(auth.currentApiPost())]);
   this.setData({resuming:true,resumeSlow:false,resumeFailed:false});this.armResumeTimer(seq);
   return auth.restoreSession().then(post=>{
    if(seq!==this.__resumeSeq)return;
    if(!post){this.finishResume(seq,false);return;}
    const home=O.navigation(O.apiContext(post)).tabs[0];
    const options={url:home.url,success:()=>{this.__launchHome=false;},fail:()=>this.finishResume(seq,true)};
    // 导航命令不等于目标页显示：继续保留骨架，实际离开本页时 onHide 才清除。
    return home.native?wx.switchTab(options):wx.reLaunch(options);
   }).catch(e=>{this.finishResume(seq,!!http.token(),e?.resumeId);});
  }
  if(this.data.resuming||this.data.resumeSlow||this.data.resumeFailed)this.setData({resuming:false,resumeSlow:false,resumeFailed:false});
  const actor=Access.context();if(actor.loggedIn){wx.switchTab({url:'/pages/'+Access.home()+'/index'});return;}if(this.getTabBar()){this.getTabBar().refresh?.();this.getTabBar().setData({selected:0,hidden:false});}
 },
 onHide(){this.__resumeSeq=(this.__resumeSeq||0)+1;this.clearResumeTimer();this.setData({resuming:false,resumeSlow:false,resumeFailed:false});},
 onUnload(){this.__resumeSeq=(this.__resumeSeq||0)+1;this.clearResumeTimer();},
 finishResume(seq,retry,resumeId=''){if(seq!==this.__resumeSeq)return;this.clearResumeTimer();this.setData({resuming:retry,resumeSlow:false,resumeFailed:retry,resumeId:retry?resumeId:''});},
 armResumeTimer(seq){this.clearResumeTimer();this.__resumeTimer=setTimeout(()=>{this.__resumeTimer=null;if(seq===this.__resumeSeq)this.setData({resumeSlow:true});},RESUME_SLOW_MS);},
 clearResumeTimer(){if(this.__resumeTimer){clearTimeout(this.__resumeTimer);this.__resumeTimer=null;}},
 learnPlatform(){wx.showModal({title:'众墅之家AI赋能平台',content:'围绕乡墅门店经营，连接内容创作、方案设计、客户跟进、工程交付与财务协同。登录后，按已授权岗位进入自己的工作台。',showCancel:false,confirmText:'知道了',confirmColor:'#75451f'});},
 login(){if(http.token())return this.onShow();wx.navigateTo({url:'/pages/account/index?view=login'});}
});
