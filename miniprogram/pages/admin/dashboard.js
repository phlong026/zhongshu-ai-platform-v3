const Home = require('../../utils/home-metrics');
const OwnerPeriod = require('../../utils/owner-home-period');

const groups = {
  business: ['signed', 'customerNet', 'newCustomers', 'visits', 'budgets', 'handover'],
  engineering: ['building', 'delivered', 'overdueNodes', 'rectifications', 'materials', 'attention']
};
const labels = {
  signed: '合同签约', customerNet: '合同与工程净回款', delivered: '本月交付',
  rectifications: '待整改复验', commissions: '新发委托', receivable: '应收余额', payable: '应付余额'
};

// Only a month is shared across the owner tabs. Never cache metrics across identities.
let selection;
function period(scope, month) {
  const now = Home.currentPeriod();
  if (!scope || scope !== selection?.scope || selection.now !== now) selection = {scope, now, month:now};
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= now) selection.month = month;
  return selection.month;
}
const monthLabel = month => month ? month.slice(0,4) + '年' + Number(month.slice(5)) + '月' : '';
const valid = value => typeof value === 'string' ? /^-?\d+$/.test(value) : Number.isSafeInteger(value);
function amount(value, signed = false) {
  if (!valid(value)) return {value:'—', unit:'', known:false};
  const m = Home.money(value);
  const positive = Number(value) > 0;
  return {value:(signed && positive ? '+' : '') + m.value, unit:m.unit, known:true,
    tone:Number(value) < 0 ? 'red' : positive ? 'green' : '', exact:Home.money(value, false).value + '元'};
}
function metrics(result, period) {
  const raw = result?.metrics || {};
  const metric = key => {
    const item = Home.metric(key, raw[key], 'owner', result?.oldReceivableView);
    const label = key === 'delivered' && period !== Home.currentPeriod() ? '当月交付' : labels[key] || item.label;
    if (item.known && key==='materialPayableReview') item.reviewText=item.caption;
    if (key==='payable' && Number(raw.materialPayableReview?.total)>0) {
      const pending=Home.metric('materialPayableReview',raw.materialPayableReview,'owner');
      if(pending.known) item.reviewText='含取消待核 '+raw.materialPayableReview.total+' 笔 · '+pending.value+pending.unit;
    }
    return {...item, label, unit:!item.known ? '' : ['budgets','handover'].includes(key) ? '单' : key === 'materials' ? '项' : item.unit};
  };
  const business = groups.business.map(metric), engineering = groups.engineering.map(metric);
  const due = raw.dueReceipt;
  const overdue = amount(due?.overdueCentsExact ?? due?.overdue_cents);
  return {
    large:business.slice(0,2), business:business.slice(2), engineering:[{...engineering[0],label:'在建项目'}, ...engineering.slice(2,5)],
    engineeringLarge:engineering.slice(0,2), engineeringSmall:engineering.slice(2), attention:engineering[5],
    counts:[{...business[0],label:'签约',value:business[0].known ? String(raw.signed.total) : '—',unit:business[0].known ? '单' : ''},
      metric('commissions'), {...engineering[1],label:'工程交付'}],
    overdue, overdueCount:overdue.known ? Number(due.overdue_count) : 0,
    balances:[metric('receivable'),metric('payable')], unposted:metric('unpostedExpense'), soon:metric('soonPayable'),
    extra:['projectDue','projectDueReview','undatedReceipt','undatedPayable','materialPayableReview'].map(metric)
      .filter(item => item.known && (item.reviewCount || item.oldReceivableView || Number(raw[item.key].total) > 0)),
    asOf:result?.asOf ? result.asOf.slice(5).replace('-', '月') + '日' : '今天'
  };
}
// 首页的四格与部门页各自保留，不改部门卡片或既有的当天预警。
function homeMetrics(today,result,projectDue) {
  const items=today?.metrics||{}, ranged=result?.metrics||{}, board=metrics(today,Home.currentPeriod());
  const periodic=key=>OwnerPeriod.metric(key,ranged[key],result?.verified);
  const current=(key,label,unit)=> {
    const item=Home.metric(key,items[key],'owner',today?.oldReceivableView);
    return {...item,label,unit:item.known?unit:''};
  };
  const added=periodic('newCustomers'), signed=periodic('signed');
  const building=current('building','在建项目','个'), delivery=current('toDeliver','待交付','个');
  const signedCount={...signed,label:'新增签约',value:signed.known?String(ranged.signed.total):'—',unit:signed.known?'单':''};
  const due=OwnerPeriod.metric('projectDueAmount',projectDue?.metric,projectDue?.verified);
  const review=Home.metric('projectDueReview',items.projectDueReview,'owner');
  if(due.known&&review.known&&Number(items.projectDueReview.total)>0)due.caption='已关联工程';
  return {...board,large:[signed,periodic('customerNet')],counts:[added,signedCount,building,delivery],
    business:[added,periodic('visits'),periodic('videoPublications'),current('handover','待移交','单')],
    engineering:[building,current('overdueNodes','逾期节点','个'),due,
      {key:'materialDifference',label:OwnerPeriod.labels.materialDifference,value:'—',unit:'',known:false,caption:'待建预算'}]};
}
const count = n => (typeof n === 'string' ? /^\d+$/.test(n) : Number.isSafeInteger(n)) &&
  Number.isSafeInteger(Number(n)) && Number(n) >= 0 ? Number(n) : null;
function financeSummary(data) {
  const month = data?.month, profit = data?.managementProfit;
  const contribution = amount(profit?.confirmedContributionCents), expense = amount(profit?.companyExpenseCents);
  const incomplete = count(profit?.incompleteCount);
  const reviewCount = incomplete > 0 ? incomplete : null;
  const canReview = reviewCount !== null && profit.reviewAvailable === true;
  const value = incomplete === 0 && contribution.known && expense.known ? amount(profit.profitCents) : amount(null);
  if (reviewCount) value.value = '待核 ' + reviewCount + ' 项';
  const large = [{key:'profit',label:'公司经营利润',...value},
    {key:'net',label:'公司净现金流',...amount(month?.netCashCents,true)}];
  let explanation = reviewCount ? '待核 ' + reviewCount + ' 项，请财务核对原单。' : '核算依据不完整，暂不展示金额，不代表利润为零。';
  if (value.known) {
    const projects = count(profit.projectCount);
    explanation = (projects === null ? '' : '结项确认 ' + projects + ' 个项目\n') + '贡献利润 ' + contribution.exact
      + '\n减去公司费用 ' + expense.exact + '\n经营利润 ' + value.exact;
  }
  return {
    large, explanation, reviewCount, canReview,
    counts:[{key:'received',label:'净收款',...amount(month?.netReceiptsCents)},
      {key:'paid',label:'净付款',...amount(month?.netPaymentsCents)}]
  };
}
function status(reason, stage) {
  if (reason?.includes('节点逾期')) return {text:'节点逾期',tone:'red'};
  if (reason?.includes('整改未销项')) return {text:'整改复验',tone:'amber'};
  if (reason?.includes('材料质量异常')) return {text:'材料异常',tone:'amber'};
  if (reason === '' && stage === 'IN_PROGRESS') return {text:'正常施工',tone:'green'};
  return {text:({PENDING_START:'待开工', IN_PROGRESS:'在建', READY_DELIVER:'待交付'})[stage] || stage || '查看详情',tone:''};
}
function customerStatus(row) {
  if (row.awaiting_handover) return {text:'待移交',tone:'green'};
  if (row.following_due) return {text:'待跟进',tone:'amber'};
  return {text:row.due ? '约 ' + row.due.slice(5) : '查看详情',tone:''};
}
// Older deployments omit the two focus flags. Only match IDs returned by the
// metric drill-down. A partial page cannot prove that a project is healthy.
async function focusStatus(area, rows, period, details) {
  const engineering = area === 'engineering';
  if (!rows.some(row => engineering ? row.attention_reason == null : row.awaiting_handover == null)) return rows;
  const read = async key => {
    try {
      const result = await details('owner', period, key, 1);
      if (result?.period === period && Array.isArray(result.rows)) return result;
    } catch (error) {
      if (error?.postInvalid || [error?.code,error?.status,error?.statusCode].some(c => [401,403,1103000002].includes(Number(c)))) throw error;
    }
    return null;
  };
  if (engineering) {
    const projects = await read('attention');
    if (!projects) return rows;
    const reasons = new Map(projects.rows.map(row => [String(row.project_id),row.subtitle]));
    return rows.map(row => ({...row, attention_reason:row.attention_reason ?? reasons.get(String(row.id))
      ?? (Number(projects.total) === projects.rows.length ? '' : null)}));
  }
  const [handover, follow] = await Promise.all([read('handover'),read('followups')]);
  const customers = result => new Set((result?.rows || []).map(row => String(row.customer_id)));
  const transfers = customers(handover), pending = customers(follow);
  return rows.map(row => ({...row, awaiting_handover:row.awaiting_handover ?? transfers.has(String(row.id)),
    following_due:row.following_due ?? pending.has(String(row.id))}));
}
module.exports = {focusStatus,period,monthLabel,metrics,homeMetrics,financeSummary,amount,status,customerStatus};
