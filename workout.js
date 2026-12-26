// Workouts: typed plans and Garmin .fit workout files -> a flat list of steps.
// step: { label, ms (null = press Next), target: {zLo,zHi} | {lo,hi} | {pctLo,pctHi} | null }
(function (root) {
  function parseDuration(s) {
    let m;
    if ((m = s.match(/^(\d+):([0-5]\d)$/))) return (+m[1] * 60 + +m[2]) * 1000;
    if ((m = s.match(/^(\d+(?:\.\d+)?)(s|m|h)?$/))) {
      return Math.round(+m[1] * ({ s: 1, m: 60, h: 3600 }[m[2] || 'm']) * 1000);
    }
    return null;
  }

  function parseTarget(s) {
    let m;
    if ((m = s.match(/^z([1-5])(?:-z?([1-5]))?$/))) {
      const a = +m[1], b = +(m[2] || m[1]);
      return { zLo: Math.min(a, b), zHi: Math.max(a, b) };
    }
    if ((m = s.match(/^(\d{2,3})-(\d{2,3})$/)) && +m[1] < +m[2]) return { lo: +m[1], hi: +m[2] };
    return null;
  }

  // "10m@Z1, 5x(3m@Z4, 2m@Z2), 5m@Z1"
  function parsePlan(text) {
    const s = String(text).toLowerCase().replace(/\s+/g, '');
    let p = 0;
    const fail = () => { throw new Error('I cannot read the plan near "' + (s.slice(p, p + 15) || 'the end') + '".'); };
    function list(depth) {
      const out = [];
      for (;;) {
        const rep = s.slice(p).match(/^(\d+)x\(/);
        if (rep) {
          p += rep[0].length;
          const inner = list(depth + 1);
          if (s[p] !== ')') fail();
          p++;
          if (+rep[1] < 1 || +rep[1] * inner.length + out.length > 500) fail();
          for (let i = 0; i < +rep[1]; i++) out.push(...inner.map(x => ({ ...x })));
        } else {
          const m = s.slice(p).match(/^([\d.:]+[smh]?)(?:@([z\d-]+))?/);
          if (!m) fail();
          const ms = parseDuration(m[1]);
          const target = m[2] ? parseTarget(m[2]) : null;
          if (!ms || (m[2] && !target)) fail();
          p += m[0].length;
          out.push({ label: '', ms, target });
        }
        if (s[p] === ',' || s[p] === ';') { p++; if (p >= s.length) break; continue; }
        break;
      }
      return out;
    }
    const steps = list(0);
    if (p !== s.length) fail();
    return steps.map((st, i) => ({ ...st, label: 'STEP ' + (i + 1) }));
  }

  // Zones written in step notes or name, e.g. "Controlled high Z3 to low Z4"
  function zonesInText(text) {
    const first = String(text || '').split(/[.!\n]/)[0];
    const z = (first.match(/\bz[1-5]\b/gi) || []).map(x => +x[1]);
    return z.length ? { zLo: Math.min(...z), zHi: Math.max(...z) } : null;
  }

  function fitTarget(f) {
    if (f[3] !== 1) return null; // not a heart-rate target
    if (f[4] >= 1 && f[4] <= 5) return { zLo: f[4], zHi: f[4] };
    const lo = f[5], hi = f[6];
    if (lo > 100 && hi > 100) return { lo: lo - 100, hi: hi - 100 };
    if (lo > 0 && hi > 0 && hi <= 100) return { pctLo: lo, pctHi: hi };
    return null;
  }

  function fromFit(messages) {
    const raw = messages.filter(m => m.num === 27).map(m => m.fields);
    if (!raw.length) throw new Error('This FIT file has no workout steps. Export a workout, not an activity.');
    const info = messages.find(m => m.num === 26);
    const out = [];
    const startAt = []; // position in out where each file step begins
    raw.forEach((f, i) => {
      startAt[i] = out.length;
      if (f[1] === 6) { // repeat from step f[2], f[4] times in total
        const block = out.slice(startAt[f[2]]);
        if (block.length * f[4] + out.length > 500) throw new Error('This workout is too long.');
        for (let r = 1; r < f[4]; r++) out.push(...block.map(x => ({ ...x })));
        return;
      }
      if (f[1] > 6) throw new Error('This workout uses a repeat type the app does not support yet.');
      const names = { 1: 'REST', 2: 'WARM-UP', 3: 'COOL-DOWN', 4: 'RECOVERY', 5: 'INTERVAL' };
      out.push({
        label: names[f[7]] || (f[0] || 'STEP').toUpperCase(),
        ms: f[1] === 0 && f[2] ? f[2] : null,
        target: fitTarget(f) || zonesInText(f[8]) || zonesInText(f[0])
      });
    });
    const count = {};
    for (const s of out) {
      if (s.label === 'INTERVAL' || s.label === 'RECOVERY') {
        count[s.label] = (count[s.label] || 0) + 1;
        s.label += ' ' + count[s.label];
      }
    }
    return { name: (info && info.fields[8]) || 'Garmin workout', steps: out };
  }

  // zones: [min Z1, max Z1, max Z2, max Z3, max Z4, max Z5]
  function bpmRange(target, zones, maxHr) {
    if (!target) return null;
    if (target.zLo) {
      return { lo: target.zLo === 1 ? zones[0] : zones[target.zLo - 1] + 1, hi: zones[target.zHi],
               name: target.zLo === target.zHi ? 'Z' + target.zLo : 'Z' + target.zLo + '-' + target.zHi };
    }
    if (target.pctLo) {
      const max = maxHr || zones[5];
      return { lo: Math.round(max * target.pctLo / 100), hi: Math.round(max * target.pctHi / 100), name: '' };
    }
    return { lo: target.lo, hi: target.hi, name: '' };
  }

  root.Workout = { parsePlan, fromFit, bpmRange, zonesInText };
})(typeof window === 'undefined' ? globalThis : window);
