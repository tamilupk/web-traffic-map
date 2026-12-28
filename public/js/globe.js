// Sample a land mask onto a tilted globe for the sign-in illustration.
async function drawGlobe() {
  const canvas = document.querySelector('.globe canvas');
  if (!canvas.offsetWidth) return;
  const polygons = await worldPolygons();
  const mask = document.createElement('canvas');
  mask.width = 1440;
  mask.height = 720;
  const land = mask.getContext('2d');
  for (const polygon of polygons) {
    land.beginPath();
    for (const ring of polygon) {
      ring.forEach(([lon, lat], index) => {
        const x = (lon + 180) * 4;
        const y = (90 - lat) * 4;
        if (index) land.lineTo(x, y);
        else land.moveTo(x, y);
      });
      land.closePath();
    }
    land.fill('evenodd');
  }
  const pixels = land.getImageData(0, 0, mask.width, mask.height).data;
  const ctx = canvas.getContext('2d');
  ctx.translate(700, 700);
  ctx.rotate(-0.25);
  const rad = Math.PI / 180;
  const tilt = 20 * rad;
  function point(lon, lat) {
    const x = Math.sin((lon + 27) * rad) * Math.cos(lat * rad);
    const y = Math.sin(lat * rad);
    const z = Math.cos((lon + 27) * rad) * Math.cos(lat * rad);
    return [655 * x, 655 * (z * Math.sin(tilt) - y * Math.cos(tilt)), z * Math.cos(tilt) + y * Math.sin(tilt)];
  }
  for (let lat = -89; lat < 90; lat += 1.15) {
    for (let lon = -180; lon < 180; lon += 1.15 / Math.cos(lat * rad)) {
      const [x, y, z] = point(lon, lat);
      if (z < 0) continue;
      const offset = Math.floor((90 - lat) * 4) * mask.width + Math.floor((lon + 180) * 4);
      const solid = pixels[offset * 4 + 3] > 127;
      ctx.fillStyle = solid ? '#205c51' : '#a0c5ba';
      ctx.beginPath();
      ctx.arc(x, y, (solid ? 4 : 1.9) * Math.sqrt(z), 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  const nodes = [[-74, 41], [-46, -23], [-.1, 51], [29, 41], [3, 6]];
  ctx.strokeStyle = '#008369';
  ctx.lineWidth = 2.4;
  for (const [from, to] of [[0, 1], [0, 2], [2, 3], [1, 4]]) {
    const [x, y] = point(...nodes[from]);
    const [u, v] = point(...nodes[to]);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo((x + u) / 2 + (v - y) * .28, (y + v) / 2 - (u - x) * .28, u, v);
    ctx.stroke();
  }
  for (const node of nodes) {
    const [x, y] = point(...node);
    for (const [radius, color] of [[36, '#04a98440'], [19, '#fff'], [13, '#008369']]) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
}
drawGlobe().catch(() => document.querySelector('.globe').hidden = true);
