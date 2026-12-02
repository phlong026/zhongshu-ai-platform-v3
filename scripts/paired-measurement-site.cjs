const assert = require('node:assert/strict');
const { connect } = require('./role-page-runtime.cjs');
const auth = require('../miniprogram/api/auth');

module.exports = async function recordSiteObservations(fixture) {
  const runtime = await connect({lifecycles:true});
  const post = fixture.sales, notes = fixture.measurementSite;
  auth.saveLogin({accessToken:'paired-measurement',userId:post.userId});
  auth.savePosts([post]); auth.switchPost(post.postId);
  await runtime.callWxMethod('reLaunch',{url:'/pages/customer-flow/index?step=MEASUREMENT&customerId='+fixture.customerId});
  const page = getCurrentPages().at(-1), screen = await runtime.currentPage();
  for(let i=0;!page.data.step && !page.data.error && i<250;i++) await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(page.data.step?.status,'COMPLETED',page.data.error);
  assert.equal(page.data.form.fields.orientation,''); assert.equal(page.data.form.fields.siteElevationNote,'');
  if (fixture.legacyMeasurementNote) assert.equal(page.data.form.note,fixture.legacyMeasurementNote);
  wx.showModal = () => assert.fail('重新填写应在本步表单内办理');
  const beforeRevision = page.data.workflow.revision;
  await (await screen.$('.flow-reopen')).tap();
  assert.equal(page.data.correcting,true);
  assert.equal(page.data.workflow.revision,beforeRevision);
  assert.equal(page.data.workflow.completedCount,7);
  await (await screen.$('textarea[data-key="correctionReason"]')).input('复测现场朝向和道路高差');
  assert.equal(page.data.step.canWrite,true,page.data.error);
  for (const [key,value] of Object.entries({orientation:notes.orientation,siteElevationNote:notes.siteElevationNote,note:fixture.newMeasurementNote})) {
    if (!value) continue;
    const options=key==='note'?page.data.noteChoices:page.data.fields.find(field=>field.key===key).choices;
    await (await screen.$('picker[data-key="'+key+'"]')).trigger('change',{value:options.indexOf('自定义填写')});
    await (await screen.$('textarea[data-key="'+key+'"]')).input(value);
  }
  assert.equal(page.data.form.fields.orientation,notes.orientation);
  assert.equal(page.data.form.fields.siteElevationNote,notes.siteElevationNote);
  assert.equal(page.data.form.fields.checked,false);
  await (await screen.$('switch[data-key="checked"]')).trigger('change',{value:true});
  assert.equal(page.data.readyToFinish,true,'现场事实与原件齐全即可完成，无需另外安排跟进');
  await (await screen.$('button[data-action="complete"]')).tap();
  assert.equal(page.data.workflow.steps.find(step => step.code === 'MEASUREMENT').status,'COMPLETED',page.data.error);
  assert.equal(page.data.workflow.completedCount,7);
  assert.equal(page.data.workflow.currentStepCode,'START');
  assert.equal(page.data.step.code,'START');
  assert.equal(page.data.step.finished,false);
  await (await screen.$('button[bindtap="showJourney"]')).tap();
  await (await screen.$('button[data-code="MEASUREMENT"]')).tap();
  assert.equal(page.data.step.status,'COMPLETED');
  await (await screen.$('button[bindtap="toggleHistory"]')).tap();
  const legacy = page.data.records.find(row=>row.id===fixture.measurementEventId);
  assert.ok(legacy); assert.equal(legacy.fields.orientation,undefined); assert.equal(legacy.fields.siteElevationNote,undefined);
  const source = page.data.records.find(row=>row.stepCode==='MEASUREMENT' && row.type==='SAVE' && row.id!==legacy.id);
  assert.ok(source); assert.equal(source.fields.orientation,notes.orientation); assert.equal(source.fields.siteElevationNote,notes.siteElevationNote);
  if (fixture.newMeasurementNote) {
    assert.equal(legacy.note,fixture.legacyMeasurementNote);
    assert.equal(source.note,fixture.newMeasurementNote);
  }
  page.viewRecord({currentTarget:{dataset:{id:source.id}}});
  assert.ok(page.data.activeRecord.details.some(row=>row.value===notes.siteElevationNote));
  return source.id;
};
