// 新约定只开放这四项。旧节点由各页面按原约定回显，不能把“开工前”解释成实际开工。
const milestones = {
  ON_SIGN: '合同签约',
  ON_START: '工程开工',
  ON_TOPPING: '主体封顶',
  ON_FINISH: '整房交付'
};

// 老合同也可能使用 ON_FINISH，显式 false 表示全部工程节点完成即到期。
function originalFinish(row) {
  return (row.trigger || row.trigger_type) === 'ON_FINISH' && (row.afterDelivery ?? row.after_delivery) === false;
}
function milestoneLabel(row) {
  return originalFinish(row) ? '工程完工（原约定）' : milestones[row.trigger || row.trigger_type];
}
module.exports = { milestones, milestoneLabel, originalFinish };
