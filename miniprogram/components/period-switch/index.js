const choices=[{key:'day',label:'日'},{key:'week',label:'周'},{key:'month',label:'月'},{key:'year',label:'年'}];

Component({
 properties:{value:{type:String,value:'month'},label:{type:String,value:'选择统计期间'}},
 data:{choices},
 methods:{
  select(e){
   const value=e.currentTarget.dataset.range;
   if(value!==this.data.value&&choices.some(choice=>choice.key===value))this.triggerEvent('change',{value});
  }
 }
});
