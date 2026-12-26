// Dial, heart-rate history and time-in-zone bars. Zones are always labelled Z1-Z5, not told apart by colour alone.
(function (root) {
  const COLORS = ['#6b7079', '#8a8f98', '#2a78d6', '#199e70', '#c98500', '#d03b3b'];
  const $ = id => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';

  const point = (r, frac) => {
    const a = (150 + 240 * frac) * Math.PI / 180;
    return [120 + r * Math.cos(a), 112 + r * Math.sin(a)];
  };

  let dialKey = '';
  function dial(hr, zones) {
    const min = zones[0], span = zones[5] - min;
    const frac = v => Math.max(0, Math.min(1, (v - min) / span));
    if (dialKey !== zones.join()) {
      dialKey = zones.join();
      $('arcs').textContent = '';
      for (let z = 1; z <= 5; z++) {
        const a = frac(zones[z - 1]) + 0.004, b = frac(zones[z]) - 0.004;
        const [x1, y1] = point(92, a), [x2, y2] = point(92, b);
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('d', `M${x1} ${y1}A92 92 0 ${(b - a) * 240 > 180 ? 1 : 0} 1 ${x2} ${y2}`);
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', COLORS[z]);
        path.setAttribute('stroke-width', 18);
        const label = document.createElementNS(NS, 'text');
        const [lx, ly] = point(92, (a + b) / 2);
        label.setAttribute('x', lx);
        label.setAttribute('y', ly + 4.5);
        label.setAttribute('class', 'zl');
        label.textContent = 'Z' + z;
        $('arcs').append(path, label);
      }
    }
    $('hr').textContent = hr || '--';
    $('needle').style.display = hr ? '' : 'none';
    if (hr) {
      const [x1, y1] = point(70, frac(hr)), [x2, y2] = point(108, frac(hr));
      for (const [k, v] of Object.entries({ x1, y1, x2, y2 })) $('needle').setAttribute(k, v);
    }
  }

  const mmss = ms => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  let touchX = null, last = null;

  function history(samples, zones) {
    last = [samples, zones];
    const c = $('chart'), W = c.clientWidth, H = c.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!W) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const left = 36, right = 30, top = 6, bottom = 18;
    let lo = zones[0] - 10, hi = zones[5] + 5;
    for (const s of samples) if (s.hr) { lo = Math.min(lo, s.hr - 5); hi = Math.max(hi, s.hr + 5); }
    const end = Math.max(300000, samples.length ? samples[samples.length - 1].e : 0); // at least 5 minutes wide
    const x = e => left + e / end * (W - left - right);
    const y = v => top + (hi - v) / (hi - lo) * (H - top - bottom);
    g.font = '12px system-ui';
    for (let z = 1; z <= 5; z++) {
      g.globalAlpha = 0.14;
      g.fillStyle = COLORS[z];
      g.fillRect(left, y(zones[z]) + 1, W - left - right, y(zones[z - 1]) - y(zones[z]) - 2);
      g.globalAlpha = 1;
      g.fillStyle = '#9a9ea8';
      g.fillText('Z' + z, W - right + 6, (y(zones[z]) + y(zones[z - 1])) / 2 + 4);
      g.fillText(zones[z], 4, y(zones[z]) + 4);
    }
    for (let i = 0; i <= 4; i++) {
      g.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
      g.fillText(mmss(end * i / 4), x(end * i / 4), H - 3);
    }
    g.textAlign = 'left';
    // target of each moment, as a pale band
    g.fillStyle = 'rgba(255,255,255,.16)';
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.lo) g.fillRect(x(i ? samples[i - 1].e : 0), y(s.hi), Math.max(1, x(s.e) - x(i ? samples[i - 1].e : 0)), y(s.lo) - y(s.hi));
    }
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.beginPath();
    let pen = false;
    for (const s of samples) {
      if (!s.hr) { pen = false; continue; }
      if (pen) g.lineTo(x(s.e), y(s.hr)); else g.moveTo(x(s.e), y(s.hr));
      pen = true;
    }
    g.stroke();
    $('tip').textContent = '';
    if (touchX !== null && samples.length) {
      const at = (touchX - left) / (W - left - right) * end;
      const s = samples.reduce((a, b) => (Math.abs(b.e - at) < Math.abs(a.e - at) ? b : a));
      g.fillStyle = '#9a9ea8';
      g.fillRect(x(s.e), top, 1, H - top - bottom);
      $('tip').textContent = mmss(s.e) + '  ' + (s.hr || '--') + ' bpm';
    }
  }

  function zoneBars(zoneMs) {
    const total = zoneMs.slice(1).reduce((a, b) => a + b, 0), max = Math.max(1, ...zoneMs.slice(1));
    $('zoneTimes').innerHTML = [5, 4, 3, 2, 1].map(z =>
      `<div class="zrow"><span>Z${z}</span><span><i style="width:${zoneMs[z] / max * 100}%;background:${COLORS[z]}"></i></span>` +
      `<span>${mmss(zoneMs[z])} · ${total ? Math.round(zoneMs[z] / total * 100) : 0}%</span></div>`).join('');
  }

  const chart = $('chart');
  const touch = e => { touchX = e.offsetX; if (last) history(...last); };
  chart.addEventListener('pointerdown', touch);
  chart.addEventListener('pointermove', touch);
  chart.addEventListener('pointerleave', () => { touchX = null; if (last) history(...last); });

  root.Charts = { dial, history, zoneBars, redraw: () => { if (last) history(...last); } };
})(window);
