function id(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
  const text = String(value == null ? '' : value);
  return /^[1-9]\d{0,18}$/.test(text) ? text : '';
}
function attachments(rows) {
  return (Array.isArray(rows) ? rows : []).map(row => ({ assetId: id(row?.assetId), title: String(row?.title || row?.name || '附件'), mimeType: row?.mimeType || '' }));
}
function reusableDesign(workflow) {
  const plan = workflow?.steps?.find(step => step.code === 'HOUSE_SELECTION');
  if (plan?.status !== 'COMPLETED' || !plan.fields?.confirmed || plan.fields.selectionMode === 'EXTERNAL_CUSTOM') return [];
  return attachments(plan.attachments).filter(file => file.assetId);
}
function quotationFileIds(fields, files = [], slotUsed = false) {
  const explicit = id(fields?.quoteFileAssetId);
  if (explicit) return [explicit];
  // Only records that never used a formal quote slot may have attachment-only originals.
  return slotUsed || fields?.quoteFileSlotUsed === true || id(fields?.quoteId) ? [] : files.map(file => id(file.assetId));
}
function documentSummary(workflow) {
  const quote = workflow?.steps?.find(step => step.code === 'QUOTATION');
  if (!quote) return null;
  const fields = quote.fields || {};
  const designs = id(fields.designFileAssetId)
    ? [{assetId:id(fields.designFileAssetId),title:fields.designFileName || '已上传'}] : reusableDesign(workflow);
  const designIds = new Set(designs.map(file => file.assetId));
  const oldFiles = attachments(quote.attachments);
  const prices = new Set(quotationFileIds(fields,oldFiles).filter(assetId => assetId && !designIds.has(assetId)));
  const quotes = id(fields.quoteFileAssetId)
    ? (prices.size ? [{title:fields.quoteFileName || '已上传'}] : []) : oldFiles.filter(file => prices.has(file.assetId));
  const label = files => files.length > 1 ? '已存 '+files.length+' 份' : files[0]?.title || (quote.canWrite || quote.canReopen ? '待上传' : '暂无文件');
  return {designFile:label(designs),quoteFile:label(quotes)};
}
module.exports = {id,attachments,reusableDesign,quotationFileIds,documentSummary};
