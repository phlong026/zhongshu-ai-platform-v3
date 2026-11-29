const { id } = require('./api');
const NA = '—';
const tools = { AI_VIDEO: 'AI视频', AI_COPY: 'AI文案', INSPIRATION: '灵感库', QUICK_BUDGET: '快速预算' };
const group = s => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const count = n => Number.isSafeInteger(n) && n >= 0 ? group(String(n)) : NA;
const percent = (n, signed) => Number.isFinite(n) ? (signed && n > 0 ? '+' : '') + n + '%' : NA;

function amount(cents) {
  // The aggregate can exceed JS safe integers. Move the decimal point in the string.
  if (typeof cents !== 'string' || !/^\d+$/.test(cents)) return { value: NA, unit: '' };
  const digits = cents.replace(/^0+(?=\d)/, '');
  const places = digits.length > 6 ? 6 : 2;
  const padded = digits.padStart(places + 1, '0');
  const fraction = padded.slice(-places).replace(/0+$/, '');
  return { value: group(padded.slice(0, -places)) + (fraction ? '.' + fraction : ''), unit: places === 6 ? '万' : '元' };
}

function dashboard(result, filters) {
  const { readOnly, scope, business, platform, engineering, trends, franchisePreview } = result || {};
  if (readOnly !== true || !scope || !business || !platform || !engineering || !trends ||
      !Array.isArray(franchisePreview) || !Array.isArray(trends.newCustomers) || !Array.isArray(trends.usedFranchises) ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(scope.period) || (scope.brandId || '') !== (filters.brandId || '') ||
      (filters.period && filters.period !== scope.period)) throw Error('经营数据与所选范围不符，请重试');
  const thisMonth = scope.period === String(scope.asOf).slice(0, 7);
  const label = thisMonth ? '本期' : '该月';
  const metric = (key, title, value, unit, note, foot, icon, growth) =>
    ({ key, title, value, unit: value === NA ? '' : unit, note, foot, icon, tone: growth > 0 ? 'up' : growth < 0 ? 'down' : '' });
  const money = amount(business.signedAmountCents);
  return {
    period: scope.period, periodLabel: thisMonth ? '本月' : scope.period,
    dateRange: [scope.dateFrom, scope.dateTo].join(' — '), endMonth: String(scope.asOf).slice(0, 7),
    metrics: [
      metric('all', '合作加盟商', count(scope.franchiseCount), '家', '', count(scope.brandCount) + '个品牌', 'house'),
      metric('used', label + '使用加盟商', count(platform.usedFranchiseCount), '家', '已记录覆盖', percent(platform.coverageRate), 'team'),
      metric('signed', label + '签约加盟商', count(business.signedFranchiseCount), '家', '占比', percent(business.signedFranchiseRate), 'contract'),
      metric('customers', '新增客户', count(business.newCustomers), '人', '环比', percent(business.newCustomersMoM, true), 'person-filled', business.newCustomersMoM),
      metric('contracts', '施工签约', count(business.signedContracts), '单', '环比', percent(business.signedContractsMoM, true), 'check', business.signedContractsMoM),
      metric('amount', '签约金额', money.value, money.unit, '环比', percent(business.signedAmountMoM, true), 'money', business.signedAmountMoM)
    ],
    trends, caption: thisMonth ? '各月同期比较' : '各月整月比较',
    stores: franchisePreview.map(row => {
      const value = amount(row.signedAmountCents);
      return { id: id(row.companyId), name: row.name, customers: count(row.newCustomers), contracts: count(row.signedContracts),
        amount: value.value + value.unit, growth: percent(row.newCustomersMoM, true), tone: row.newCustomersMoM > 0 ? 'up' : row.newCustomersMoM < 0 ? 'down' : '',
        services: (row.usedServices || []).map(code => tools[code] || code).join('、') || '暂无使用记录' };
    }),
    partialEngineering: result.dataQuality?.unverifiedStartFacts > 0 || result.dataQuality?.unverifiedCompletionFacts > 0,
    engineering: [['当前在建', engineering.building], ['本期开工', engineering.started], ['本期完工', engineering.completed]]
      .map(([title, value]) => ({ title, value: count(value) }))
  };
}
module.exports = { dashboard, count };
