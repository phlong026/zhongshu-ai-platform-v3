const { count } = require('./workbench-model');

function draw({ node, width, height }, points) {
  const ctx = node.getContext('2d');
  if (!ctx || width < 80 || height < 50) return false;
  const ratio = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : wx.getSystemInfoSync().pixelRatio;
  node.width = width * (ratio || 1);
  node.height = height * (ratio || 1);
  ctx.scale(ratio || 1, ratio || 1);
  const values = points.map(point => point.value).filter(n => Number.isSafeInteger(n) && n >= 0);
  if (!values.length) return false;

  const max = Math.max(...values, 1), ceiling = Math.ceil(max / 4) * 4;
  ctx.font = '11px sans-serif';
  const left = Math.max(24, ctx.measureText(count(ceiling)).width + 8), right = width - 23;
  const top = 18, bottom = height - 22;
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const y = top + (bottom - top) * i / 4;
    ctx.fillStyle = '#736e68';
    ctx.fillText(count(ceiling * (4 - i) / 4), left - 5, y + 4);
    ctx.beginPath(); ctx.strokeStyle = '#eee9e2';
    ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
  }
  const coords = points.map((p, i) => ({
    x: left + (right - left) * (i + 0.4) / Math.max(points.length - 0.6, 1),
    y: Number.isSafeInteger(p.value) && p.value >= 0 ? bottom - (bottom - top) * p.value / ceiling : null
  }));
  ctx.textAlign = 'center';
  coords.forEach(({ x, y }, i) => {
    ctx.fillStyle = '#736e68';
    ctx.fillText(Number(points[i].period.slice(-2)) + '月', x, height - 4);
    if (y == null) { ctx.fillText('—', x, bottom - 4); return; }
    const prev = coords[i - 1];
    if (prev && prev.y !== null) {
      const fill = ctx.createLinearGradient(0, top, 0, bottom);
      fill.addColorStop(0, '#efdbc4'); fill.addColorStop(1, '#fdfbf8');
      ctx.fillStyle = fill;
      ctx.beginPath(); ctx.moveTo(prev.x, bottom); ctx.lineTo(prev.x, prev.y); ctx.lineTo(x, y); ctx.lineTo(x, bottom); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#a65b23'; ctx.lineWidth = 1.7;
      ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(x, y); ctx.stroke();
    }
  });
  coords.forEach(({ x, y }, i) => {
    if (y == null) return;
    ctx.beginPath(); ctx.arc(x, y, 2.8, 0, 2 * Math.PI); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.strokeStyle = '#a65b23'; ctx.stroke();
    ctx.fillStyle = '#593820'; ctx.fillText(count(points[i].value), x, y - 7, Math.max(12, (right - left) / points.length));
  });
  return true;
}

module.exports = { draw };
