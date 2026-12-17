// 用途仅为对照文件和当前门店，不作为鉴权依据，也不在文件中直接写入门店名称、租户或岗位 ID。
const { Sha256 } = require('./sha256-stream');
const validId = id => (typeof id === 'string' || Number.isSafeInteger(id)) && /^[1-9]\d{0,18}$/.test(String(id))
  && (String(id).length < 19 || String(id) <= '9223372036854775807');
module.exports = (tenantId, companyId) => {
  if (!validId(tenantId) || !validId(companyId)) return '';
  const input = 'finance-export:v1:' + tenantId + ':' + companyId;
  return new Sha256().update(Uint8Array.from(input, c => c.charCodeAt(0))).hex().slice(0, 12).toUpperCase();
};
