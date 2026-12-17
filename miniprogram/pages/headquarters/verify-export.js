// HeadquartersExportService writes a UTF-8 BOM, quoted fields and CRLF. Validate the
// original bytes, never reconstruct customer data or turn a 48 MiB file into a JS string.
const columns = {
  customers: '联系电话,状态,跟进人员,下次回访,登记时间',
  projects: '客户,联系电话,状态,工程负责人,合同金额（元）,开工日期',
  receipts: '金额（元）,状态,业务日期,往来方,账户,流水号',
  payments: '金额（元）,状态,业务日期,往来方,资金来源,账户,流水号',
  payables: '金额（元）,状态,业务日期,到期日期,往来方',
  refunds: '金额（元）,状态,业务日期,退款方向,资金来源,流水号,更正原单,后续更正单'
};
function mismatch() {
  throw { requery: true, message: '导出内容与确认的范围或条数不一致，请重新查询核对' };
}
// Match the server's literal CSV escaping, including its spreadsheet formula protection.
function cell(value) {
  // Java stripLeading uses Character.isWhitespace, not JavaScript's \s (e.g. NBSP).
  const literal = (/^[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028-\u2029\u205f\u3000]*[=+\-@]/.test(value) ? "'" : '')
    + value.replace(/"/g, '""');
  return encodeURIComponent(literal).replace(/%([0-9A-F]{2})/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}
function checkBytes(data, start, end, expected) {
  if (end - start !== expected.length) mismatch();
  for (let i = 0; i < expected.length; i++) if (expected.charCodeAt(i) !== data[start + i]) mismatch();
}
module.exports = async (data, { dataset, total, scope, filters }, checkActive) => {
  const names = ('品牌,公司,编号,名称,' + columns[dataset]).split(',');
  const header = names.map(cell), selected = [];
  const directory = new Map();
  let maxLabelBytes = 0;
  for (const [brand, company] of scope.pairs) {
    const brandBytes = cell(brand), companyBytes = cell(company);
    if (!directory.has(brandBytes)) directory.set(brandBytes, new Set());
    directory.get(brandBytes).add(companyBytes);
    maxLabelBytes = Math.max(maxLabelBytes, brandBytes.length, companyBytes.length);
  }
  if (filters.status) selected[names.indexOf('状态')] = cell(filters.status);
  // Project filtering uses creation time, not the start date exported by this dataset.
  const dateIndex = filters.dateFrom || filters.dateTo ? names.indexOf(dataset === 'customers' ? '登记时间' : '业务日期') : -1;
  let cursor = 3, rows = 0, checkpoint = 3;
  while (cursor < data.length) {
    let permittedCompanies;
    for (let column = 0; column < names.length; column++) {
      if (data[cursor++] !== 34) mismatch();
      const start = cursor;
      // A doubled quote is data. Embedded commas and line breaks do not end a field.
      for (;;) {
        cursor = data.indexOf(34, cursor);
        if (cursor < 0) mismatch();
        if (data[cursor + 1] !== 34) break;
        cursor += 2;
      }
      const expected = rows === 0 ? header[column] : selected[column];
      if (expected !== undefined) checkBytes(data, start, cursor, expected);
      if (rows > 0 && column < 2) {
        if (cursor - start > maxLabelBytes) mismatch();
        const label = String.fromCharCode(...data.subarray(start, cursor));
        if (column === 0) permittedCompanies = directory.get(label);
        if (!permittedCompanies || column === 1 && !permittedCompanies.has(label)) mismatch();
      }
      if (rows > 0 && column === dateIndex) {
        if (cursor - start < 10) mismatch();
        const day = String.fromCharCode(...data.subarray(start, start + 10));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || filters.dateFrom && day < filters.dateFrom || filters.dateTo && day > filters.dateTo) mismatch();
      }
      cursor++;
      if (column + 1 < names.length && data[cursor++] !== 44) mismatch();
    }
    if (data[cursor++] !== 13 || data[cursor++] !== 10 || ++rows > total + 1) mismatch();
    // Leave room for role, filter and page changes during large exports.
    if (rows % 1500 === 0 || cursor - checkpoint >= 512 * 1024) {
      checkpoint = cursor;
      await new Promise(resolve => setTimeout(resolve, 0));
      checkActive();
    }
  }
  if (rows !== total + 1) mismatch();
};
