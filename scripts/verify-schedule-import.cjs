const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const XLSX = require('xlsx');
const scheduleImport = require('../miniprogram/pages/build/schedule-import');
const { importNodes, importProjectDates, exportProjectTemplate, MAX, MAX_FILE_BYTES, MAX_EXPANDED_BYTES, MAX_ZIP_ENTRIES } = scheduleImport;

const root = path.resolve(__dirname, '..');

function workbookBuffer(rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), '进度计划');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

function exactArrayBuffer(buffer) {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function endOfCentralDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = bytes.byteLength - 22; offset >= Math.max(0, bytes.byteLength - 22 - 65535); offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) return offset;
  }
  throw new Error('test fixture has no ZIP end record');
}

test('合法三列表同时支持日期单元格、文本日期和 ArrayBuffer', () => {
  const result = importNodes(exactArrayBuffer(workbookBuffer([
    ['节点名称', '开始日期', '结束日期'],
    ['开工准备', new Date(2026, 10, 1, 12), new Date(2026, 10, 2, 12)],
    ['主体封顶', '2026年11月3日', '2026/11/05']
  ])));

  assert.equal(result.notice, '');
  assert.deepEqual(result.nodes, [
    { id: 'n1', name: '开工准备', start: '2026-11-01', end: '2026-11-02', status: '待开工', milestone: '' },
    { id: 'n2', name: '主体封顶', start: '2026-11-03', end: '2026-11-05', status: '待开工', milestone: 'topping' }
  ]);
});

test('带偏移的 Uint8Array 仍按视图边界解析', () => {
  const workbook = workbookBuffer([
    ['节点名称', '开始日期', '结束日期'],
    ['主体封顶', '2026-11-01', '2026-11-02']
  ]);
  const wrapped = new Uint8Array(workbook.length + 17);
  wrapped.set(workbook, 9);
  const result = importNodes(wrapped.subarray(9, 9 + workbook.length));
  assert.equal(result.nodes.length, 1);
  assert.equal(result.nodes[0].milestone, 'topping');
});

test('支持微信文件系统从另一运行上下文返回的 ArrayBuffer', () => {
  const bytes = workbookBuffer([['节点名称','开始日期','结束日期'],['封顶验收','2026-12-09','2026-12-09']]);
  const otherRealm = vm.runInNewContext('Uint8Array.from(bytes).buffer', { bytes });
  assert.equal(otherRealm instanceof ArrayBuffer, false);
  const result = importProjectDates(otherRealm, [{ id: '20', name: '封顶验收' }]);
  assert.equal(result.nodes[0].start, '2026-12-09');
});

test('无表头数据从第一行读取', () => {
  const result = importNodes(workbookBuffer([
    ['开工准备', '2026-11-01', '2026-11-02'],
    ['封顶验收', '2026-11-03', '2026-11-03']
  ]));
  assert.equal(result.nodes.length, 2);
  assert.equal(result.nodes[0].name, '开工准备');
  assert.equal(result.nodes[1].milestone, 'topping');
});

test('支持上限窗口内的空白行，不静默截断窗口后的真实数据', () => {
  const withinWindow = importNodes(workbookBuffer([
    ['节点名称', '开始日期', '结束日期'],
    [],
    ['封顶验收', '2026-11-03', '2026-11-03']
  ]));
  assert.equal(withinWindow.nodes.length, 1);

  const afterWindow = [
    ['节点名称', '开始日期', '结束日期'],
    ['开工准备', '2026-11-01', '2026-11-02']
  ];
  while (afterWindow.length < MAX + 3) afterWindow.push([]);
  afterWindow.push(['封顶验收', '2026-11-03', '2026-11-03']);
  assert.throws(() => importNodes(workbookBuffer(afterWindow)), /首张工作表在读取窗口后仍有内容/);
});

test('缺少封顶节点时在最后一天之后自动补充', () => {
  const result = importNodes(workbookBuffer([
    ['节点名称', '开始日期', '结束日期'],
    ['开工准备', '2026-11-01', '2026-11-02']
  ]));
  assert.equal(result.notice, '已自动补充封顶验收节点，请核对其日期');
  assert.deepEqual(result.nodes.at(-1), {
    id: 'n2', name: '封顶验收', start: '2026-11-03', end: '2026-11-03', status: '待开工', milestone: 'topping'
  });
});

test('超过20行数据时拒绝导入', () => {
  const rows = [['节点名称', '开始日期', '结束日期']];
  for (let index = 0; index < MAX + 1; index += 1) {
    rows.push([`节点${index + 1}`, '2026-11-01', '2026-11-02']);
  }
  assert.throws(() => importNodes(workbookBuffer(rows)), /数据最多20行，当前21行/);
});

test('SheetJS 只解析首表并用表头加超限行作为哨兵', () => {
  const source = fs.readFileSync(path.join(root, 'miniprogram/pages/build/schedule-import.js'), 'utf8');
  const bytes = workbookBuffer([
    ['节点名称', '开始日期', '结束日期'],
    ['主体封顶', '2026-11-01', '2026-11-02']
  ]);
  let options;
  const realVendor = require('../miniprogram/pages/build/vendor/xlsx.mini.min');
  const mockVendor = {
    ...realVendor,
    read(input, opts) {
      options = opts;
      return realVendor.read(input, opts);
    }
  };
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    exports: module.exports,
    require: request => request === './vendor/xlsx.mini.min' ? mockVendor : require(request),
    Uint8Array,
    ArrayBuffer,
    Date,
    Error,
    String,
    Number,
    Math
  }, { filename: 'schedule-import.js' });

  module.exports.importNodes(bytes);
  assert.equal(options.sheets, 0);
  assert.equal(options.sheetRows, MAX + 2);
  assert.equal(options.cellDates, true);
  assert.equal(options.type, 'array');
});

test('超压缩文件大小上限在读取前拒绝', () => {
  assert.equal(MAX_FILE_BYTES, 2 * 1024 * 1024);
  assert.throws(() => importNodes(new Uint8Array(MAX_FILE_BYTES + 1)), /进度表文件不能超过2MB/);
});

test('高压缩无关工作表在有界子进程内按声明展开预算拒绝', () => {
  assert.equal(MAX_EXPANDED_BYTES, 8 * 1024 * 1024);
  assert.equal(MAX_ZIP_ENTRIES, 128);
  const probe = spawnSync(process.execPath, ['--max-old-space-size=128', '-e', `
    const XLSX=require('xlsx');
    const rows=[],value='A'.repeat(2000);
    for(let i=0;i<5000;i+=1)rows.push([value]);
    const workbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([['节点名称','开始日期','结束日期'],['主体封顶','2026-11-01','2026-11-02']]),'进度计划');
    XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet(rows),'无关大表');
    const bytes=XLSX.write(workbook,{type:'buffer',bookType:'xlsx',compression:true});
    try{require('./miniprogram/pages/build/schedule-import').importNodes(bytes);process.exit(2);}
    catch(error){if(!/展开内容不能超过8MB/.test(error.message))throw error;console.log(bytes.length);}
  `], { cwd: root, encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024 });
  assert.equal(probe.signal, null, `probe signal: ${probe.signal}`);
  assert.equal(probe.status, 0, probe.stderr || probe.stdout);
  assert.ok(Number(probe.stdout.trim()) < MAX_FILE_BYTES, 'fixture 必须证明压缩体积小于入口上限');
});

test('ZIP 条目预算在 SheetJS 解析前拒绝', () => {
  const bytes = new Uint8Array(workbookBuffer([
    ['节点名称', '开始日期', '结束日期'],
    ['主体封顶', '2026-11-01', '2026-11-02']
  ]));
  const end = endOfCentralDirectory(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint16(end + 8, MAX_ZIP_ENTRIES + 1, true);
  view.setUint16(end + 10, MAX_ZIP_ENTRIES + 1, true);
  assert.throws(() => importNodes(bytes), /进度表内部文件过多/);
});

test('结束日期早于开始日期时给出所在行和节点', () => {
  assert.throws(() => importNodes(workbookBuffer([
    ['节点名称', '开始日期', '结束日期'],
    ['错误节点', '2026-11-03', '2026-11-02']
  ])), /第2行“错误节点”结束日期早于开始日期/);
});

test('损坏文件和伪 xlsx 内容都拒绝为格式错误', () => {
  for (const invalid of [Buffer.from([0, 1, 2, 3, 4]), Buffer.from('not an xlsx workbook')]) {
    assert.throws(() => importNodes(invalid), /文件无法解析，请确认为 \.xlsx 格式/);
  }
});

test('数字日期拒绝，避免把工期误当 Excel 序列日期', () => {
  assert.throws(() => importNodes(workbookBuffer([
    ['节点名称', '开始日期', '结束日期'],
    ['错误节点', 30, '2026-11-02']
  ])), /第2行“开始日期”是数字/);
});

test('本项目 Excel 模板可填日期后回导，保留节点身份、未填写的日期与已完成节点', () => {
  const nodes = [
    { id: '9007199254740993', name: '正式开工', milestone: 'start', start: '', end: '' },
    { id: '2', name: '屋面施工', start: '2026-12-29', end: '2026-12-30' },
    { id: '3', name: '屋面施工', start: '', end: '' },
    { id: '4', name: '基础工程', start: '2026-12-01', end: '2026-12-05', status: '已完成' }
  ];
  const book = XLSX.read(exportProjectTemplate(nodes), { type: 'array' });
  const sheet = book.Sheets[book.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  assert.deepEqual(rows, [
    ['节点名称', '开始日期', '结束日期', '节点编号'],
    ['正式开工', '', '', '9007199254740993'],
    ['屋面施工', '', '', '2'],
    ['屋面施工', '', '', '3']
  ]);
  rows[1][1] = '2026-12-09';
  rows[3][1] = '2026-12-22';
  rows[3][2] = '2026-12-24';
  const result = importProjectDates(workbookBuffer(rows), nodes);
  assert.equal(result.count, 2);
  assert.deepEqual(result.nodes, [
    { ...nodes[0], start: '2026-12-09', end: '2026-12-09' },
    nodes[1],
    { ...nodes[2], start: '2026-12-22', end: '2026-12-24' },
    nodes[3]
  ]);
});

test('三列已填计划可直接导入，日期错误、跨项目编号、重复行与已完成节点变更会被拒绝', () => {
  const nodes = [
    { id: '10', name: '正式开工', milestone: 'start', start: '', end: '' },
    { id: '20', name: '封顶验收', start: '', end: '' },
    { id: '30', name: '基础工程', start: '2026-12-01', end: '2026-12-05', status: '已完成' }
  ];
  const valid = ['封顶验收', '2026-12-22', '2026-12-23'];
  const parse = (...rows) => importProjectDates(workbookBuffer([['节点名称','开始日期','结束日期','节点编号'], ...rows]), nodes);
  assert.equal(parse(valid).nodes[1].end, '2026-12-23');
  assert.throws(() => parse([...valid, '21']), /无法唯一匹配/);
  assert.throws(() => parse(valid, valid), /重复填写/);
  assert.throws(() => parse(['封顶验收','2026-02-30','2026-12-23']), /无法识别为日期/);
  assert.throws(() => parse(['正式开工','2026-12-09','2026-12-10']), /应填写同一天/);
  assert.throws(() => parse(['基础工程','2026-12-01','2026-12-06']), /已完成/);
  assert.equal(nodes[1].end, '');
});

function loadRecordPage({ tempFiles, chooseError } = {}) {
  const source = fs.readFileSync(path.join(root, 'miniprogram/pages/build/record/index.js'), 'utf8');
  let definition;
  const calls = { read: 0, imported: 0, failures: [] };
  const wx = {
    chooseMessageFile(options) {
      if (chooseError) options.fail(chooseError);
      else options.success({ tempFiles: tempFiles || [] });
    },
    getFileSystemManager: () => ({ readFileSync: () => { calls.read += 1; return workbookBuffer([
      ['节点名称', '开始日期', '结束日期'],
      ['主体封顶', '2026-11-01', '2026-11-02']
    ]); } }),
    showToast() {}
  };
  const empty = {};
  vm.runInNewContext(source, {
    Page: page => { definition = page; },
    wx,
    getApp: () => ({ globalData: {} }),
    require(request) {
      if (request === '../schedule-import') return {
        MAX_FILE_BYTES: 2 * 1024 * 1024,
        importNodes(buffer) {
          calls.imported += 1;
          return importNodes(buffer);
        }
      };
      if (request === '../../../utils/view-container') return { makeFormHandlers: () => ({}) };
      if (request === '../../../utils/platform-engineering') return empty;
      return empty;
    },
    Date,
    String,
    Number,
    Math,
    Promise,
    encodeURIComponent
  }, { filename: 'record/index.js' });
  const page = {
    data: { form: {} },
    fileSelectionGuard: () => () => true,
    setData() {},
    fail(message) { calls.failures.push(message); }
  };
  return { definition, page, calls };
}

test('文件元数据超限时在 readFileSync 前拒绝', () => {
  const fixture = loadRecordPage({ tempFiles: [{ path: '/tmp/large.xlsx', size: 2 * 1024 * 1024 + 1 }] });
  fixture.definition.importPlan.call(fixture.page);
  assert.equal(fixture.calls.read, 0);
  assert.equal(fixture.calls.imported, 0);
  assert.deepEqual(fixture.calls.failures, ['进度表文件不能超过2MB']);

  const accepted = loadRecordPage({ tempFiles: [{ path: '/tmp/valid.xlsx', size: 2 * 1024 * 1024 }] });
  accepted.definition.importPlan.call(accepted.page);
  assert.equal(accepted.calls.read, 1);
  assert.equal(accepted.calls.imported, 1);
  assert.deepEqual(accepted.calls.failures, []);
});

test('文件选择失败区分用户取消与真实错误', () => {
  const cancelled = loadRecordPage({ chooseError: { errMsg: 'chooseMessageFile:fail cancel' } });
  cancelled.definition.importPlan.call(cancelled.page);
  assert.deepEqual(cancelled.calls.failures, []);

  const failed = loadRecordPage({ chooseError: { errMsg: 'chooseMessageFile:fail permission denied' } });
  failed.definition.importPlan.call(failed.page);
  assert.deepEqual(failed.calls.failures, ['选择进度表失败，请重试']);
});

test('有无缓存的公式和错误值都指到原日期格，不静默部分导入', () => {
  const vendor = require('../miniprogram/pages/build/vendor/xlsx.mini.min');
  const nodes = [{ id: '1', name: '正式开工', milestone: 'start' }, { id: '2', name: '门窗安装' }];
  for (const [address, cell, message] of [
    ['B4', { t: 'n', f: 'DATE(2027,3,21)' }, /B4 日期含公式/],
    ['C4', { t: 'n', f: 'DATE(2027,3,24)', v: 46466, z: 'yyyy-mm-dd' }, /C4 日期含公式/],
    ['C4', { t: 'e', v: 15 }, /C4 日期是错误值/]
  ]) {
    const w = vendor.utils.aoa_to_sheet([
      ['节点名称','开始日期','结束日期','节点编号'],
      ['正式开工','2027-03-17',null,'1'], [], ['门窗安装',null,null,'2']
    ]);
    w[address] = cell;
    const book = vendor.utils.book_new();
    vendor.utils.book_append_sheet(book, w, '施工计划');
    const bytes = vendor.write(book, { bookType: 'xlsx', type: 'array' });
    assert.throws(() => importProjectDates(bytes, nodes), message);
    assert.throws(() => importNodes(bytes), message);
    assert.equal(nodes[0].start, undefined);
    assert.equal(nodes[1].end, undefined);
  }
});

test('空白间隔不改变实际报错行，真正留空的节点不改排期', () => {
  const nodes = [
    { id: '1', name: '正式开工', milestone: 'start' },
    { id: '2', name: '门窗安装', start: '2027-03-01', end: '2027-03-02' }
  ];
  const head = ['节点名称','开始日期','结束日期','节点编号'];
  const starter = ['正式开工','2027-03-17','2027-03-17','1'];
  const reverse = ['门窗安装','2027-03-17','2027-03-12','2'];
  const bad = workbookBuffer([head, starter, [], reverse]);
  assert.throws(() => importProjectDates(bad, nodes), /第4行“门窗安装”/);
  assert.throws(() => importNodes(bad), /第4行“门窗安装”/);
  assert.throws(() => importProjectDates(workbookBuffer([[], head, reverse]), nodes), /第3行“门窗安装”/);
  const good = importProjectDates(workbookBuffer([head, starter, [], ['门窗安装',null,null,'2']]), nodes);
  assert.equal(good.count, 1);
  assert.deepEqual(good.nodes[1], nodes[1]);
});

test('1900 和 1904 日期制的等价日期常量都按原值导入', () => {
  const vendor = require('../miniprogram/pages/build/vendor/xlsx.mini.min');
  for (const date1904 of [false,true]) {
    const serial = 46463 - (date1904 ? 1462 : 0);
    const w = vendor.utils.aoa_to_sheet([
      ['节点名称','开始日期','结束日期'], [], ['门窗安装',serial,serial+3]
    ]);
    w.B3.z = w.C3.z = 'yyyy-mm-dd';
    const book = vendor.utils.book_new();
    book.Workbook = { WBProps: { date1904 } };
    vendor.utils.book_append_sheet(book, w, '施工计划');
    const bytes = vendor.write(book, { bookType: 'xlsx', type: 'array' });
    const result = importProjectDates(bytes, [{ id: '2', name: '门窗安装' }]);
    assert.equal(result.nodes[0].start, '2027-03-17');
    assert.equal(result.nodes[0].end, '2027-03-20');
  }
});
