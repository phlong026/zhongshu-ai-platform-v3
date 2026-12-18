const controller = require('../../profile/profile-page')(4);
const scope = require('../workspace-scope'), auth = require('../../../api/auth');
const allowed = () => ['engineer','project-manager'].includes(auth.currentApiPost()?.roleCode);
const {data,onShow,onHide,onUnload,...actions} = controller;
Component({
  options:{styleIsolation:'apply-shared'},
  properties:{
    active:{type:Boolean,value:false,observer(){this.syncProfile();}},
    identity:{type:String,value:'',observer(){this.syncProfile();}}
  },
  data:{...data,profilePaneReady:false},
  lifetimes:{
    attached(){this.__attached=true;this.__onPage=true;this.syncProfile();},
    detached(){this.__attached=false;this.__visible=false;onUnload.call(this);}
  },
  pageLifetimes:{
    show(){this.__onPage=true;this.syncProfile();},
    hide(){this.__onPage=false;this.syncProfile();}
  },
  methods:{
    // Reuse the native profile actions but never dispatch an event from a hidden or replaced role.
    ...Object.fromEntries(Object.entries(actions).map(([name,action])=>[name,function(...args){
      if(this.__visible&&this.__identity===scope()&&allowed())return action.apply(this,args);
    }])),
    onHide,
    onShow(){
      if(this.__visible&&this.__identity===scope()&&allowed())return onShow.call(this);
      return this.syncProfile();
    },
    syncProfile(){
      if(!this.__attached)return;
      const key=this.properties.identity,same=key&&key===scope()&&allowed();
      const visible=!!(same&&this.__onPage&&this.properties.active);
      if(this.__visible&&(!visible||key!==this.__identity))onHide.call(this);
      if(this.__visible===visible&&this.__identity===key&&same)return;
      this.__visible=visible;
      if(key!==this.__identity||!same)this.setData({...data,profilePaneReady:false});
      this.__identity=key;
      if(!visible)return;
      onShow.call(this);
      if(!this.data.profilePaneReady)this.setData({profilePaneReady:true});
    },
    receivePostRecovery(event){
      // Hidden panes can receive only the terminal state; profile-page decides whether to navigate.
      if(this.__visible||this.__profileRecovery)this.profilePostRecovery?.call(this,event);
    }
  }
});
