const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {render} = require('../role-page-runtime.cjs');

const root = path.resolve(__dirname, '../../miniprogram');
const source = path.join(root, 'components/month-select/index');
const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children)]);
const event = dataset => ({currentTarget:{dataset}});

function sheet(properties, change, visibility = () => {}) {
  let definition;
  vm.runInNewContext(fs.readFileSync(source + '.js','utf8'), {Component: value => { definition = value; }});
  const defaults = Object.fromEntries(Object.entries(definition.properties).map(([key, prop]) => [key, prop.value]));
  const component = {...definition.methods, data:{...defaults, ...definition.data, ...properties},
    setData(values) { Object.assign(this.data, values); },
    triggerEvent(name, detail) {
      if (name === 'visibilitychange') return visibility(detail);
      assert.equal(name, 'change'); change(detail);
    }};
  definition.lifetimes.attached.call(component);
  return component;
}

function openPageSheet(page, name, latest) {
  const entry = path.join(root, 'pages/headquarters', name);
  assert.equal(JSON.parse(fs.readFileSync(entry + '.json')).usingComponents['month-select'], '/components/month-select/index');
  const [node] = flatten(render(entry + '.wxml',page.data)).filter(n => n.tag === 'month-select');
  assert.ok(node, name + '应渲染共用月份入口');
  const attrs = node.attrs;
  assert.equal(attrs['end-month'],latest);
  assert.equal(attrs.caption,'');
  const pending = [];
  const widget = sheet({value:attrs.value, endMonth:attrs['end-month'], minYear:attrs['min-year'], caption:attrs.caption},
    detail => pending.push(page[attrs['bind:change']]({detail})), detail => {
      const handler = attrs['bind:visibilitychange'];
      if (handler) page[handler]({detail});
    });
  assert.equal(widget.data.displayValue, attrs.value);
  widget.open();
  const hasCanvas = () => flatten(render(entry + '.wxml',page.data)).some(n => n.tag === 'canvas');
  if (name === 'workbench') assert.equal(hasCanvas(),false,'月份弹层显示时须摘下微信原生 canvas');
  const cells = () => flatten(render(source + '.wxml', widget.data));
  assert.ok(!cells().some(n => String(n.text || '').includes('收支')));
  assert.equal(widget.data.minYear,1900);
  // Reach the latest selectable year and assert both the visual and event guards.
  assert.equal(widget.data.year,Number(latest.slice(0,4)));
  assert.ok(cells().find(n => n.attrs?.['aria-label'] === '下一年').attrs.disabled);
  widget.changeYear(event({step:1})); assert.equal(widget.data.year, Number(latest.slice(0,4)));
  const futureCell = cells().find(n => n.attrs?.['data-value'] > latest);
  if (futureCell) {
    assert.equal(futureCell.attrs.disabled, true);
    const before = widget.data.draft;
    widget.choose(event({value:futureCell.attrs['data-value']}));
    assert.equal(widget.data.draft,before);
  }
  widget.changeYear(event({step:-1}));
  const historical = widget.data.year + '-12';
  widget.choose(event({value:historical})); widget.close();
  assert.equal(pending.length,0);
  if (name === 'workbench') assert.equal(hasCanvas(),true,'取消后恢复趋势图');
  widget.open();
  assert.equal(widget.data.draft,attrs.value);
  widget.changeYear(event({step:-1}));
  widget.choose(event({value:historical})); widget.confirm();
  assert.equal(pending.length,1);
  return {historical, done:pending[0], returnToLatest() {
    widget.data.value = historical;
    widget.open(); widget.changeYear(event({step:1}));
    widget.choose(event({value:latest})); widget.confirm();
    assert.equal(pending.length,2);
    return pending[1];
  }};
}

module.exports = {sheet, openPageSheet};
