'use strict';

module.exports = async function budgetRegions(api) {
  const [platform, personal] = await Promise.all([
    api.getBudgetRegions().catch(() => null),
    api.listMyRegions().catch(() => null)
  ]);
  const missing = [];
  if (!Array.isArray(platform)) missing.push('平台地区');
  if (!Array.isArray(personal)) missing.push('自定义地区');
  return {
    regions: (Array.isArray(platform) ? platform : []).concat(
      Array.isArray(personal) ? personal.map(row => ({ ...row, custom: true })) : []),
    regionsError: missing.length ? missing.join('、') + '加载失败，请重试' : ''
  };
};
