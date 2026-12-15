const model = require('./model');
const { toDate } = require('../../utils/platform-crm');

const supported = ['INVITATION', 'INTRODUCTION', 'SITE_VISIT'];
const text = value => typeof value === 'string' ? value.trim() : '';
const revoked = error => error?.postInvalid || [401, 403, 404, 1110000000, 1110000001].includes(Number(error?.code));
const fresh = step => step.canWrite && step.status === 'TODO' && step.revision === 0 && !step.occurredOn && !step.completedAt
  && !step.note && !step.attachments?.length && !Object.values(step.fields || {}).some(v => v !== '' && v != null);

function defaultDate(step, form, now = Date.now()) {
  if (supported.includes(step.code) && fresh(step)) form.occurredOn = toDate(now);
}
function appointmentTimes(now = Date.now()) {
  const today = toDate(now), tomorrow = toDate(now + 86400000);
  const clock = new Date(now + 8 * 3600000).toISOString().slice(11, 16);
  const options = [];
  for (const date of [today, tomorrow]) {
    for (const time of ['09:00', '14:00', '16:00']) {
      if (date !== today || time > clock) options.push({ date, time, label: (date === today ? '今天 ' : '明天 ') + date.slice(5) + ' ' + time });
    }
  }
  return options.slice(0, 3);
}
function visitSites(records, context, existing = []) {
  const sites = existing.slice();
  for (const row of records || []) {
    if (!row || row.stepCode !== 'SITE_VISIT' || row.type !== 'COMPLETE' || !model.id(row.id)) continue;
    if (row.customerId != null && model.id(row.customerId) !== context.customer) continue;
    if (row.companyId != null && model.id(row.companyId) !== context.company) continue;
    const name = text(row.fields?.siteName), address = text(row.fields?.address);
    if (name && !sites.some(site => site.name === name && site.address === address)) {
      sites.push({ id: model.id(row.id), name, address, label: [name, address].filter(Boolean).join(' · ') });
    }
  }
  return sites;
}
function current(page, context) {
  return page._visitEntry === context && page._visible && page.alive(context.scope) && page.customerId === context.customer
    && page.selectedCode === context.code && page.data.workflow?.revision === context.revision && page.data.step?.canWrite;
}
// 只看实测地址是否仍可补齐。先填日期、测量人或上传原件都不代表已决定地址。
function needsMeasurementAddress(page) {
  const { step, form, conflict, uncertain, correcting } = page.data;
  return step.canWrite && ['TODO', 'DRAFT'].includes(step.status) && !step.completedAt && !correcting
    && !conflict && !uncertain && !page._pending && !page._measurementAddressCleared && !text(form.fields.address);
}
function applySource(page, context, key, value) {
  if (!current(page, context) || page._request !== context.read || page._pending || !value || page.data.expanded[key]) return;
  if (context.code === 'MEASUREMENT') {
    // 上一步完成回执切换表单时 busy 尚未解除，提交是否仍在进行以 _pending 为准。
    if (!needsMeasurementAddress(page)) return;
  } else if (!page.editable() || page.data.dirty || page.data.form.fields[key]) return;
  const form = { ...page.data.form, fields: { ...page.data.form.fields, [key]: value } };
  if (context.code === 'MEASUREMENT') {
    form.fields.checked = false;
    const draft = page._drafts[context.code];
    if (draft) draft.form.fields = { ...form.fields };
  }
  const fields=model.fieldRows(context.code,form), field=fields.find(row=>row.key===key);
  const expanded=field?.choiceCustom ? {...page.data.expanded,[key]:true} : page.data.expanded;
  page.setData({form,fields,expanded,completionIssues:model.completionIssues(context.code,form,page.data.workflow),readyToFinish:model.readyToFinish(context.code,form,page.data.workflow)});

}
/** 客户详情预填映射：店面讲解带建房需求，现场测量带客户登记时的建房地址，不再让经办人重抄一遍。 */
const customerPrefill = { INTRODUCTION: 'requirements', MEASUREMENT: 'address' };
const registrationAddress = customer => text([customer.province, customer.city, customer.district, customer.town,
  customer.village, customer.addressDetail].filter(Boolean).join(' '));
function prepare(page, step, draft, actor, user, api) {
  const context = page._visitEntry = { customer: page.customerId, company: model.id(page.data.workflow.companyId), scope: page._scope, read: page._request, code: step.code, revision: page.data.workflow.revision, page: 1, api };
  const show = step.canWrite && supported.includes(step.code);
  const feedbackChoices = model.choices(step.code,'feedback') || [];
  page.setData({ visitTimes: show && step.code === 'INVITATION' ? appointmentTimes() : [], visitFeedback: show ? feedbackChoices.slice(0,-1) : [],
    feedbackChoices,
    visitSites: show && step.code === 'SITE_VISIT' ? visitSites(page.data.workflow.events, context) : [],
    visitSiteMore: show && step.code === 'SITE_VISIT' && page.data.workflow.hasMoreEvents === true, visitSiteLoading: false, visitSiteError: '' });
  if (step.code === 'MEASUREMENT') {
    if (!needsMeasurementAddress(page)) return;
    const address = text(page.data.workflow.registrationAddress);
    if (address) return applySource(page, context, 'address', address);
  } else if (!customerPrefill[step.code] || draft || !fresh(step)) return;
  const prefillFailed = (error, label, key) => {
    if (!current(page, context) || page._request !== context.read) return;
    if (revoked(error)) return page.clear(model.errorText(error));
    if (context.code === 'MEASUREMENT' && !needsMeasurementAddress(page)) return;
    if (!page.data.form.fields[key]) wx.showToast({ title: label + '读取失败，请手动填写', icon: 'none' });
  };
  // A profile is usable only for the same account and active appointment as this authorized customer workflow.
  if (step.code === 'INTRODUCTION' && model.id(user) && model.id(actor?.userId) === model.id(user) && context.company && model.id(actor?.orgId) === context.company) {
    api.entryProfile().then(profile => {
      if (model.id(profile?.id) === model.id(user)) applySource(page, context, 'receptionist', text(profile.nickname));
    }).catch(error => prefillFailed(error, '接待人', 'receptionist'));
  }
  api.entryCustomer(context.customer).then(detail => {
    const customer = detail?.customer;
    if (model.id(customer?.id) !== context.customer || (customer.companyId != null && model.id(customer.companyId) !== context.company)) return;
    applySource(page, context, customerPrefill[context.code],
      context.code === 'INTRODUCTION' ? text(customer.summary) : registrationAddress(customer));
  }).catch(error => prefillFailed(error, context.code === 'INTRODUCTION' ? '建房需求' : '登记地址', customerPrefill[context.code]));
}
const actions = {
  pickVisitSite(event) { return this.chooseVisitEntry({currentTarget:{dataset:{kind:'site',index:Number(event.detail.value)}}}); },
  chooseVisitEntry(event) {
    const context = this._visitEntry;
    if (!context || !current(this, context) || !this.editable()) return;
    const { kind, index } = event.currentTarget.dataset;
    const form = { ...this.data.form, fields: { ...this.data.form.fields } };
    if (kind === 'time' && context.code === 'INVITATION') {
      const choice = this.data.visitTimes[index]; if (!choice) return;
      form.appointmentDate = choice.date; form.appointmentTime = choice.time;
    } else if (kind === 'site' && context.code === 'SITE_VISIT') {
      const site = this.data.visitSites[index]; if (!site) return;
      form.fields.siteName = site.name; form.fields.address = site.address;
    } else if (kind === 'feedback' && this.data.visitFeedback.length) {
      const choice = this.data.visitFeedback[index]; if (!choice) return;
      const previous = String(form.fields.feedback || '');
      if (previous.split('\n').includes(choice)) return;
      const next = previous ? previous + '\n' + choice : choice;
      if (next.length > 4000) return wx.showToast({ title: '反馈最多4000字', icon: 'none' });
      form.fields.feedback = next;
    } else return;
    this.change(form);
  },
  async moreVisitSites() {
    const context = this._visitEntry;
    if (!context || !current(this, context) || context.code !== 'SITE_VISIT' || !this.data.visitSiteMore || this.data.visitSiteLoading) return;
    const next = context.page + 1;
    this.setData({ visitSiteLoading: true, visitSiteError: '' });
    try {
      const result = await context.api.records(context.customer, next);
      if (!current(this, context)) return;
      if (!Array.isArray(result?.list)) throw Error('带看记录暂不可用，请重试');
      context.page = next;
      this.setData({ visitSites: visitSites(result.list, context, this.data.visitSites), visitSiteMore: result.list.length > 0 && next * 20 < Number(result.total), visitSiteLoading: false });
    } catch (error) {
      if (!current(this, context)) return;
      if (revoked(error)) return this.clear(model.errorText(error));
      this.setData({ visitSiteLoading: false, visitSiteError: model.errorText(error) });
    }
  }
};
module.exports = { defaultDate, appointmentTimes, prepare, actions };
