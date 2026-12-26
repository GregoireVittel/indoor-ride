// Workout builder in the style of Garmin Connect: steps and repeat blocks.
(function (root) {
  const TYPES = { warmup: 'Warm up', interval: 'Interval', recovery: 'Recovery', rest: 'Rest', cooldown: 'Cool down' };
  const step = (type, secs, zone) => ({ type, ends: 'time', secs, target: zone ? 'zone' : 'none', zone: zone || 2, lo: 120, hi: 140 });
  const defaults = () => [step('warmup', 600, 1), { type: 'repeat', count: 5, steps: [step('interval', 180, 4), step('recovery', 120, 2)] }, step('cooldown', 300, 1)];

  function toSteps(items) {
    const out = [], count = {};
    const add = s => {
      let target = null;
      if (s.target === 'zone') target = { zLo: +s.zone, zHi: +s.zone };
      if (s.target === 'bpm') {
        if (!(+s.lo > 0 && +s.hi > +s.lo)) throw new Error('In each bpm target, the second number must be higher than the first.');
        target = { lo: +s.lo, hi: +s.hi };
      }
      if (s.ends === 'time' && !(s.secs > 0)) throw new Error('Every timed step needs a duration.');
      let label = TYPES[s.type].toUpperCase();
      if (s.type === 'interval' || s.type === 'recovery') label += ' ' + (count[s.type] = (count[s.type] || 0) + 1);
      out.push({ label, ms: s.ends === 'time' ? s.secs * 1000 : null, target });
    };
    for (const it of items) {
      if (it.type !== 'repeat') { add(it); continue; }
      if (!(it.count >= 1 && it.count <= 50)) throw new Error('A repeat needs between 1 and 50 rounds.');
      for (let i = 0; i < it.count; i++) it.steps.forEach(add);
    }
    if (!out.length) throw new Error('Add at least one step.');
    return out;
  }

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    Object.assign(e, attrs);
    e.append(...kids);
    return e;
  }
  const select = (options, value, onchange) => {
    const s = el('select', {}, ...Object.entries(options).map(([v, t]) => el('option', { value: v, textContent: t })));
    s.value = value;
    s.onchange = () => onchange(s.value);
    return s;
  };
  const number = (value, label, onchange) => {
    const i = el('input', { type: 'number', min: 0, value, inputMode: 'numeric', ariaLabel: label });
    i.onchange = () => onchange(Math.max(0, Math.round(+i.value || 0)));
    return i;
  };

  function init(box, items, changed) {
    const update = () => { render(); changed(items); };
    const button = (text, label, fn) => el('button', { textContent: text, ariaLabel: label, className: 'small', onclick: fn });
    const tools = (list, i) => el('span', { className: 'tools' },
      button('▲', 'Move up', () => { if (i) { list.splice(i - 1, 0, ...list.splice(i, 1)); update(); } }),
      button('▼', 'Move down', () => { if (i < list.length - 1) { list.splice(i + 1, 0, ...list.splice(i, 1)); update(); } }),
      button('✕', 'Remove', () => { list.splice(i, 1); update(); }));

    function row(s, list, i) {
      const r = el('div', { className: 'step ' + s.type },
        select(TYPES, s.type, v => { s.type = v; update(); }),
        select({ time: 'Time', press: 'Until I press Next' }, s.ends, v => { s.ends = v; update(); }));
      r.append(s.ends === 'time' ? el('span', { className: 'pair' },
        number(Math.floor(s.secs / 60), 'Minutes', v => { s.secs = v * 60 + s.secs % 60; changed(items); }), 'min',
        number(s.secs % 60, 'Seconds', v => { s.secs = Math.floor(s.secs / 60) * 60 + v; changed(items); }), 's') : el('span'));
      r.append(select({ none: 'No target', zone: 'Heart rate zone', bpm: 'Custom bpm' }, s.target, v => { s.target = v; update(); }));
      r.append(s.target === 'zone' ? select({ 1: 'Zone 1', 2: 'Zone 2', 3: 'Zone 3', 4: 'Zone 4', 5: 'Zone 5' }, s.zone, v => { s.zone = +v; changed(items); })
        : s.target === 'bpm' ? el('span', { className: 'pair' },
          number(s.lo, 'Lowest bpm', v => { s.lo = v; changed(items); }), 'to',
          number(s.hi, 'Highest bpm', v => { s.hi = v; changed(items); })) : el('span'));
      r.append(tools(list, i));
      return r;
    }

    function render() {
      box.textContent = '';
      items.forEach((it, i) => {
        if (it.type !== 'repeat') { box.append(row(it, items, i)); return; }
        box.append(el('div', { className: 'repeat' },
          el('div', { className: 'row' }, el('b', { textContent: 'Repeat' }),
            number(it.count, 'Rounds', v => { it.count = v; changed(items); }), 'times', tools(items, i)),
          ...it.steps.map((s, j) => row(s, it.steps, j)),
          button('+ Step in this repeat', 'Add step to repeat', () => { it.steps.push(step('interval', 60, 3)); update(); })));
      });
      box.append(el('div', { className: 'row' },
        button('+ Add step', 'Add step', () => { items.push(step('interval', 300, 2)); update(); }),
        button('+ Add repeat', 'Add repeat', () => { items.push({ type: 'repeat', count: 3, steps: [step('interval', 60, 4), step('recovery', 60, 2)] }); update(); })));
    }
    update();
  }

  root.Builder = { init, toSteps, defaults };
})(typeof window === 'undefined' ? globalThis : window);
