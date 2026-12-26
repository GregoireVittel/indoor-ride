(function () {
  const $ = id => document.getElementById(id);
  const DEMO = new URLSearchParams(location.search).has('demo'); // fake sensors, for trying the screen
  const OUT_GRACE = 10000, STEP_GRACE = 30000;
  const KEY_SET = 'indoorRide.settings', KEY_RIDE = 'indoorRide.unsaved' + (DEMO ? '.demo' : '');

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* nothing to remove */ } }
  };

  const saved = store.get(KEY_SET) || {};
  const zones = saved.zones || [100, 120, 137, 151, 165, 180];
  const items = saved.items || Builder.defaults();
  let library = saved.library || {}; // saved workouts by name
  const about = Object.assign({ weight: '', age: '', sex: '', maxHrSet: '' }, saved.about);
  const maxHr = () => +about.maxHrSet || zones[5];
  // Keytel et al. (2005) estimate from heart rate; null until weight, age and sex are filled in
  function kcalPerMin(hr) {
    const w = +about.weight, a = +about.age;
    if (!(w > 0 && a > 0 && about.sex)) return null;
    if (!hr) return 0;
    const kj = about.sex === 'm' ? -55.0969 + 0.6309 * hr + 0.1988 * w + 0.2017 * a
      : -20.4022 + 0.4472 * hr - 0.1263 * w + 0.074 * a;
    return Math.max(0, kj / 4.184);
  }
  let workout = null; // { name, steps } ; null = free ride

  // ---------------------------------------------------------------- sensors

  const sensors = {
    hr: { service: 'heart_rate', char: 'heart_rate_measurement', device: null, value: null, at: 0, ok: false },
    cad: { service: 'cycling_speed_and_cadence', char: 'csc_measurement', device: null, value: null, at: 0, ok: false }
  };
  let lastCrank = null;
  const listeners = { hr: e => onHr(e.target.value), cad: e => onCad(e.target.value) };
  let readings = 0; // heart-rate messages received, shown on the start screen

  function onHr(dv) {
    const v = (dv.getUint8(0) & 1) ? dv.getUint16(1, true) : dv.getUint8(1);
    sensors.hr.value = v > 0 && v < 255 ? v : null;
    sensors.hr.at = Date.now();
    readings++;
    sensorState();
  }

  function onCad(dv) {
    const flags = dv.getUint8(0);
    if (!(flags & 2)) return; // no crank data (speed-only sensor)
    const o = (flags & 1) ? 7 : 1;
    const revs = dv.getUint16(o, true), time = dv.getUint16(o + 2, true);
    const now = Date.now();
    if (lastCrank) {
      const dr = (revs - lastCrank.revs) & 0xFFFF, dt = ((time - lastCrank.time) & 0xFFFF) / 1024;
      if (dr > 0 && dt > 0) {
        const rpm = Math.round(dr * 60 / dt);
        if (rpm < 250) { sensors.cad.value = rpm; sensors.cad.at = now; }
      }
    }
    if (!lastCrank || revs !== lastCrank.revs) lastCrank = { revs, time };
  }

  async function connect(kind) {
    const s = sensors[kind];
    if (!s.device) {
      s.device = await navigator.bluetooth.requestDevice({ filters: [{ services: [s.service] }] });
      s.device.addEventListener('gattserverdisconnected', () => {
        s.ok = false;
        sensorState();
        setTimeout(() => connect(kind).catch(() => {}), 2000);
      });
    }
    const server = await s.device.gatt.connect();
    const ch = await (await server.getPrimaryService(s.service)).getCharacteristic(s.char);
    ch.addEventListener('characteristicvaluechanged', listeners[kind]);
    await ch.startNotifications();
    s.ok = true;
    sensorState();
  }

  function sensorState() {
    const names = Object.values(sensors).filter(s => s.ok).map(s => s.device.name || 'sensor');
    $('sensorState').textContent = (names.length ? 'Connected: ' + names.join(', ') : 'No sensor connected') +
      (!sensors.hr.ok ? '' : !readings ? ' · waiting for the first reading' :
        sensors.hr.value ? ' · ' + sensors.hr.value + ' bpm' : ' · strap sends 0: wet the pads and check the fit');
    $('btnReconnect').hidden = !Object.values(sensors).some(s => s.device && !s.ok);
  }

  function pair(kind) {
    $('setupMsg').textContent = '';
    if (!navigator.bluetooth) { $('setupMsg').textContent = 'No Bluetooth in this browser. Use Bluefy on the iPad.'; return; }
    const s = sensors[kind];
    if (!s.ok) s.device = null; // let the user pick again
    connect(kind).catch(e => { s.device = null; $('setupMsg').textContent = 'Not connected: ' + e.message; });
  }

  // ---------------------------------------------------------------- setup screen

  function saveSettings() { store.set(KEY_SET, { zones, about, items, library }); }

  function describe() {
    if (!workout) { $('planState').textContent = 'Free ride: no steps or targets.'; return; }
    const total = workout.steps.reduce((a, s) => a + (s.ms || 0), 0);
    const open = workout.steps.filter(s => !s.ms).length;
    $('planState').textContent = 'Loaded "' + workout.name + '": ' + workout.steps.length + ' steps, ' +
      clock(total) + (open ? ' plus ' + open + ' step(s) you end with Next' : '') + '.';
  }

  let source = 'built'; // 'built', 'file' or 'free'
  function useBuilt() {
    source = 'built';
    $('btnBuilt').hidden = true;
    try {
      workout = { name: $('workoutName').value || 'My workout', steps: Builder.toSteps(items) };
      describe();
      $('setupMsg').textContent = '';
      return true;
    } catch (e) {
      workout = null;
      $('planState').textContent = '';
      $('setupMsg').textContent = e.message;
      return false;
    }
  }

  const showBuilder = () => Builder.init($('builder'), items, () => { saveSettings(); useBuilt(); });

  function listSaved(chosen) {
    const sel = $('savedList');
    sel.textContent = '';
    sel.append(new Option('Saved workouts…', ''), ...Object.keys(library).sort().map(n => new Option(n, n)));
    sel.value = chosen || '';
  }
  $('savedList').onchange = () => {
    const name = $('savedList').value;
    if (!name) return;
    items.splice(0, items.length, ...JSON.parse(JSON.stringify(library[name])));
    $('workoutName').value = name;
    showBuilder();
  };
  $('btnSaveWorkout').onclick = () => {
    const name = $('workoutName').value.trim();
    if (!name) { $('setupMsg').textContent = 'Type a name for the workout first.'; return; }
    library[name] = JSON.parse(JSON.stringify(items));
    saveSettings();
    listSaved(name);
    $('setupMsg').textContent = 'Saved "' + name + '".';
  };
  $('btnDeleteWorkout').onclick = () => {
    const name = $('savedList').value;
    if (!name || !confirm('Delete the saved workout "' + name + '"?')) return;
    delete library[name];
    saveSettings();
    listSaved();
  };

  // Max heart rate drives the zones: 50 to 100 % in steps of 10
  function zonesFromMax(max) {
    [0.5, 0.6, 0.7, 0.8, 0.9, 1].forEach((p, i) => {
      zones[i] = Math.round(max * p);
      document.querySelector('[data-z="' + i + '"]').value = zones[i];
    });
  }

  // The ride screen is drawn at one size and scaled to fit the iPad it is on
  function fit() {
    const el = $('ride');
    document.body.classList.toggle('riding', !el.hidden);
    if (el.hidden) return;
    const w = window.innerWidth - 20, h = window.innerHeight - 20;
    el.style.height = '';
    let s = w / el.offsetWidth;
    if (window.innerWidth > window.innerHeight) {
      const natural = el.offsetHeight;
      if (natural * s > h) s = h / natural;          // too tall: shrink
      else el.style.height = h / s + 'px';           // room to spare: stretch
    }
    el.style.transform = 'scale(' + s + ')';
    el.style.marginLeft = Math.max(0, (w - el.offsetWidth * s) / 2) + 'px';
    Charts.redraw(); // the chart may have a new height
  }
  window.addEventListener('resize', fit);

  document.querySelectorAll('[data-z]').forEach(el => {
    el.value = zones[el.dataset.z];
    el.onchange = () => { zones[el.dataset.z] = Math.round(+el.value); saveSettings(); };
  });
  Object.keys(about).forEach(id => {
    $(id).value = about[id];
    $(id).onchange = () => {
      about[id] = $(id).value;
      if (id === 'maxHrSet' && +about[id] >= 100 && +about[id] <= 230) zonesFromMax(+about[id]);
      saveSettings();
    };
  });
  const zonesValid = () => zones.every((z, i) => z > 0 && z < 250 && (i === 0 || z > zones[i - 1]));

  $('btnHr').onclick = () => pair('hr');
  $('btnCad').onclick = () => pair('cad');
  $('btnReconnect').onclick = () => Object.keys(sensors).forEach(k => {
    if (sensors[k].device && !sensors[k].ok) connect(k).catch(e => { $('rideMsg').textContent = e.message; });
  });
  $('btnBuilt').onclick = useBuilt;
  $('btnFree').onclick = () => { source = 'free'; workout = null; $('btnBuilt').hidden = false; describe(); };
  $('btnFile').onclick = () => $('file').click();
  $('file').onchange = async () => {
    const f = $('file').files[0];
    if (!f) return;
    try {
      workout = Workout.fromFit(Fit.decode(await f.arrayBuffer()));
      source = 'file';
      $('btnBuilt').hidden = false;
      describe();
      $('setupMsg').textContent = '';
    } catch (e) {
      $('setupMsg').textContent = e.message;
    }
    $('file').value = '';
  };

  // ---------------------------------------------------------------- sound and voice

  let audio = null, soundOn = true;
  function beep(freq, secs) {
    if (!soundOn || !audio) return;
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.3, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + secs);
    o.connect(g).connect(audio.destination);
    o.start(t);
    o.stop(t + secs);
  }
  function say(text) {
    if (!soundOn || !window.speechSynthesis) return;
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  }
  function unlockSound() { // iPad only allows sound that starts from a tap
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!audio && Ctx) audio = new Ctx();
    if (audio && audio.state === 'suspended') audio.resume();
  }
  $('btnSound').onclick = () => { soundOn = !soundOn; unlockSound(); $('btnSound').textContent = soundOn ? 'Sound on' : 'Sound off'; };

  // ---------------------------------------------------------------- ride

  let ride = null; // recorded data, kept on the device until saved
  let R = null;    // live state

  function clock(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = String(s % 60).padStart(2, '0');
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + sec : m + ':' + sec;
  }

  function zoneOf(hr) {
    if (!hr || hr < zones[0]) return 0;
    for (let z = 1; z <= 5; z++) if (hr <= zones[z]) return z;
    return 5;
  }

  let wake = null;
  async function keepAwake(on) {
    try {
      if (navigator.bluetooth && navigator.bluetooth.setScreenDimEnabled) navigator.bluetooth.setScreenDimEnabled(on); // Bluefy
      if (on && navigator.wakeLock) wake = await navigator.wakeLock.request('screen');
      if (!on && wake) { await wake.release(); wake = null; }
    } catch (e) { /* the screen may dim; set Auto-Lock to Never */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (R && !R.done && document.visibilityState === 'visible') keepAwake(true);
  });

  function start() {
    if (source === 'built' && !useBuilt()) return;
    if (!zonesValid()) { $('setupMsg').textContent = 'Each heart-rate zone must be higher than the one before.'; return; }
    if (store.get(KEY_RIDE)) { $('setupMsg').textContent = 'Save or delete the stored ride first (below).'; return; }
    if (!DEMO && !sensors.hr.ok) { $('setupMsg').textContent = 'Connect the heart-rate strap first.'; return; }
    saveSettings();
    unlockSound();
    const now = Date.now();
    ride = { start: now, end: now, timerMs: 0, samples: [], events: [{ t: now, type: 'start' }], laps: [], kcal: kcalPerMin(0) };
    R = { last: now, step: 0, stepMs: 0, lapStart: now, lapTimer: 0, paused: false, done: false,
          outSince: null, zoneMs: [0, 0, 0, 0, 0, 0], sampleAt: 0, finished: false, lapKcal: 0, effort: 0, targetMs: 0, onMs: 0 };
    $('setup').hidden = true;
    $('ride').hidden = false;
    ['btnPause', 'btnNext', 'btnFinish'].forEach(id => { $(id).hidden = false; });
    ['btnSave', 'btnNew'].forEach(id => { $(id).hidden = true; });
    $('btnNext').hidden = !workout;
    $('btnPause').textContent = 'Pause';
    $('rideMsg').textContent = DEMO ? 'DEMO: simulated heart rate. Do not upload this file.' : '';
    drawProfile();
    keepAwake(true);
    draw();
    window.scrollTo(0, 0);
    fit();
  }

  function closeLap(t) {
    if (t - R.lapStart < 1000) return;
    ride.laps.push({ start: R.lapStart, end: t, timerMs: R.lapTimer, kcal: ride.kcal === null ? null : R.lapKcal });
    R.lapKcal = 0;
    R.lapStart = t;
    R.lapTimer = 0;
  }

  function nextStep(t) {
    if (!workout || R.finished) return;
    closeLap(t);
    R.step++;
    R.stepMs = 0;
    R.outSince = null;
    if (R.step >= workout.steps.length) R.finished = true; // recording continues until Finish
    beep(1320, 0.6);
    const s = current(), r = range(s);
    say(!s ? 'Workout done' : s.label.toLowerCase() + (r ? ', target ' + r.lo + ' to ' + r.hi : ''));
    drawProfile();
  }

  function tick() {
    if (!R || R.done) return;
    const now = Date.now();
    if (DEMO) {
      sensors.hr.value = Math.round(135 + 40 * Math.sin((now - ride.start) / 20000));
      sensors.cad.value = 85 + Math.round(5 * Math.sin(now / 3000));
      sensors.hr.at = sensors.cad.at = now;
    }
    const dt = now - R.last;
    R.last = now;
    if (!R.paused) {
      ride.timerMs += dt;
      R.lapTimer += dt;
      R.stepMs += dt;
      ride.end = now;
      const hr = live('hr', 5000);
      R.zoneMs[zoneOf(hr)] += dt;
      R.effort += zoneOf(hr) * dt / 60000;
      if (ride.kcal !== null) {
        const k = kcalPerMin(hr) * dt / 60000;
        ride.kcal += k;
        R.lapKcal += k;
      }
      const goal = range(current());
      if (goal && hr) {
        R.targetMs += dt;
        if (hr >= goal.lo && hr <= goal.hi) R.onMs += dt;
      }
      if (Math.floor(now / 1000) !== Math.floor(R.sampleAt / 1000)) {
        R.sampleAt = now;
        const cad = sensors.cad.device || DEMO ? (live('cad', 3000) || 0) : null;
        ride.samples.push({ t: now, hr, cad, e: ride.timerMs, lo: goal ? goal.lo : null, hi: goal ? goal.hi : null });
        if (ride.samples.length % 5 === 0 && !store.set(KEY_RIDE, ride)) {
          $('rideMsg').textContent = 'Cannot keep a backup copy. Do not close this page before saving.';
        }
      }
      const step = current();
      const secs = step && step.ms ? Math.ceil((step.ms - R.stepMs) / 1000) : 0;
      if (secs >= 1 && secs <= 3 && R.beeped !== secs) { R.beeped = secs; beep(880, 0.15); }
      if (step && step.ms && R.stepMs >= step.ms) {
        const over = R.stepMs - step.ms;
        nextStep(now);
        R.stepMs = over;
      }
    }
    draw();
  }

  const live = (k, maxAge) => (Date.now() - sensors[k].at <= maxAge ? sensors[k].value : null);
  const current = () => (workout && !R.finished ? workout.steps[R.step] : null);
  const range = step => (step ? Workout.bpmRange(step.target, zones) : null);
  const targetText = r => (r ? (r.name ? r.name + '  ' : '') + r.lo + '-' + r.hi + ' bpm' : 'No HR target');

  function drawProfile() {
    const el = $('profile');
    el.textContent = '';
    el.hidden = !workout;
    if (!workout) return;
    workout.steps.forEach((s, i) => {
      const bar = document.createElement('i');
      const r = range(s);
      bar.style.flex = String(s.ms || 60000) + ' 1 0';
      bar.style.height = (r ? Math.max(15, Math.min(100, (r.hi - zones[0]) / (zones[5] - zones[0]) * 100)) : 15) + '%';
      bar.className = i === R.step ? 'now' : i < R.step ? 'done' : '';
      el.appendChild(bar);
    });
  }

  function draw() {
    const step = current();
    const r = range(step);
    const hr = live('hr', 5000);
    const stepNo = R.step + 1;
    $('stepName').textContent = R.done ? 'RIDE FINISHED' : R.paused ? 'PAUSED' :
      !workout ? 'FREE RIDE' : R.finished ? 'WORKOUT DONE' : step.label + '  (' + stepNo + '/' + workout.steps.length + ')';
    $('elapsed').textContent = clock(ride.timerMs);
    $('clockLabel').textContent = step ? (step.ms ? 'Time left' : 'Press Next step to continue') : 'Ride time';
    $('clock').textContent = clock(step ? (step.ms ? step.ms - R.stepMs : R.stepMs) : ride.timerMs);
    Charts.dial(hr, zones);
    $('pctMax').textContent = hr ? Math.round(hr / maxHr() * 100) + '% of max' : '';
    $('now').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const left = !workout || R.finished ? 0 : workout.steps.slice(R.step).reduce((a, x) => a + (x.ms || 0), 0) - (step && step.ms ? R.stepMs : 0);
    $('remaining').textContent = left > 0 ? 'Workout left ' + clock(left) : '';
    $('stepBar').hidden = !(step && step.ms);
    if (step && step.ms) $('stepFill').style.width = Math.min(100, R.stepMs / step.ms * 100) + '%';
    $('kcal').textContent = ride.kcal === null ? '--' : Math.round(ride.kcal);
    $('onTarget').textContent = R.targetMs ? Math.round(R.onMs / R.targetMs * 100) + '%' : '--';
    $('effort').textContent = Math.round(R.effort);
    Charts.history(ride.samples, zones);
    $('target').textContent = step ? 'Target: ' + targetText(r) : '';

    let dir = 0;
    if (r && hr) dir = hr < r.lo ? -1 : hr > r.hi ? 1 : 0;
    if (dir === 0 || R.paused) R.outSince = null;
    else if (R.outSince === null) R.outSince = Date.now();
    const alarm = !R.done && R.outSince !== null && R.stepMs > STEP_GRACE && Date.now() - R.outSince >= OUT_GRACE;
    document.body.className = 'riding ' + (R.done ? 'done' : R.paused || !r || !hr ? '' : dir === 0 ? 'on' : dir < 0 ? 'below' : 'above');
    if (alarm && !R.wasAlarm) beep(dir < 0 ? 440 : 990, 0.5);
    R.wasAlarm = alarm;
    $('warn').textContent = alarm ? (dir < 0 ? '▲ TOO SLOW, PUSH ▲' : '▼ TOO FAST, EASE OFF ▼')
      : !hr && !R.done ? 'No heart-rate signal' : '';
    $('warn').className = alarm && Math.floor(Date.now() / 500) % 2 ? 'flash' : '';

    $('gauge').hidden = !r;
    if (r) {
      const min = r.lo - 30, span = r.hi + 30 - min;
      const pct = v => Math.max(0, Math.min(100, (v - min) / span * 100));
      $('band').style.left = pct(r.lo) + '%';
      $('band').style.width = (pct(r.hi) - pct(r.lo)) + '%';
      $('over').style.width = (100 - pct(r.hi)) + '%';
      $('marker').hidden = !hr;
      if (hr) $('marker').style.left = pct(hr) + '%';
    }

    const nx = workout && !R.finished ? workout.steps[R.step + 1] : null;
    $('next').textContent = !workout || R.finished ? '' : !nx ? 'Last step' :
      'Next: ' + nx.label + ', ' + (nx.ms ? clock(nx.ms) : 'until you press Next') + ', ' + targetText(range(nx));

    const s = Fit.stats(ride.samples);
    $('avgHr').textContent = s.avgHr ? Math.round(s.avgHr) : '--';
    $('maxHr').textContent = s.maxHr || '--';
    $('zone').textContent = zoneOf(hr) ? 'Now in Z' + zoneOf(hr) : '';
    const cad = live('cad', 3000);
    $('cad').textContent = cad === null ? '--' : cad;
    Charts.zoneBars(R.zoneMs);
    fit(); // the warning line and summary change the height
  }

  $('btnStart').onclick = start;
  $('btnPause').onclick = () => {
    tick();
    R.paused = !R.paused;
    ride.events.push({ t: Date.now(), type: R.paused ? 'stop' : 'start' });
    $('btnPause').textContent = R.paused ? 'Resume' : 'Pause';
    draw();
  };
  $('btnNext').onclick = () => { tick(); nextStep(Date.now()); draw(); };

  let finishArmed = 0;
  $('btnFinish').onclick = () => {
    if (Date.now() - finishArmed > 4000) { // two taps, so a stray touch does not end the ride
      finishArmed = Date.now();
      $('btnFinish').textContent = 'Tap again to finish';
      setTimeout(() => { $('btnFinish').textContent = 'Finish ride'; }, 4000);
      return;
    }
    tick();
    const now = Date.now();
    if (!R.paused) {
      ride.end = now;
      ride.events.push({ t: now, type: 'stop' });
    }
    closeLap(ride.end);
    if (!ride.laps.length) ride.laps.push({ start: ride.start, end: ride.end, timerMs: ride.timerMs });
    R.done = true;
    const st = Fit.stats(ride.samples);
    $('totals').innerHTML = [['Time', clock(ride.timerMs)], ['Calories (est.)', ride.kcal === null ? '--' : Math.round(ride.kcal)],
      ['Avg HR', st.avgHr ? Math.round(st.avgHr) : '--'], ['Max HR', st.maxHr || '--'], ['Effort points', Math.round(R.effort)],
      ['On target', R.targetMs ? Math.round(R.onMs / R.targetMs * 100) + '%' : '--'],
      ['Avg cadence', st.avgCad ? Math.round(st.avgCad) : '--'], ['Laps', ride.laps.length]]
      .map(([k, v]) => '<div><span class="label">' + k + '</span><b>' + v + '</b></div>').join('');
    setTimeout(fit, 600);
    store.set(KEY_RIDE, ride);
    keepAwake(false);
    ['btnPause', 'btnNext', 'btnFinish'].forEach(id => { $(id).hidden = true; });
    ['btnSave', 'btnNew'].forEach(id => { $(id).hidden = false; });
    draw();
  };

  // A ride recovered after a closed page has no closing event or last lap yet
  function complete(d) {
    const last = d.events[d.events.length - 1];
    if (last.type === 'start') d.events.push({ t: d.end, type: 'stop' });
    const from = d.laps.length ? d.laps[d.laps.length - 1].end : d.start;
    if (d.end - from >= 1000) {
      const used = d.laps.reduce((a, l) => a + l.timerMs, 0);
      const kcal = d.kcal === null || d.kcal === undefined ? null : Math.max(0, d.kcal - d.laps.reduce((a, l) => a + (l.kcal || 0), 0));
      d.laps.push({ start: from, end: d.end, timerMs: Math.max(0, d.timerMs - used), kcal });
    }
    return d;
  }

  async function saveFile(data, msgEl) {
    const bytes = Fit.encodeActivity(data);
    const name = (DEMO ? 'DEMO-' : '') + 'indoor-ride-' +
      new Date(data.start - new Date(data.start).getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.fit';
    const file = new File([bytes], name, { type: 'application/octet-stream' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    msgEl.textContent = 'Saved as ' + name + '. Check that it is in your Files app before deleting the ride.';
  }

  $('btnSave').onclick = () => saveFile(ride, $('rideMsg'));
  $('btnRecover').onclick = () => saveFile(complete(store.get(KEY_RIDE)), $('setupMsg'));

  function discard() {
    if (!confirm('Delete the stored ride? Make sure you have its .fit file.')) return false;
    store.del(KEY_RIDE);
    $('recover').hidden = true;
    return true;
  }
  $('btnDiscard').onclick = discard;
  $('btnNew').onclick = () => {
    if (!discard()) return;
    R = null;
    ride = null;
    document.body.className = '';
    $('ride').hidden = true;
    $('setup').hidden = false;
    fit();
  };
  window.addEventListener('beforeunload', e => { if (R && !R.done) e.preventDefault(); });

  setInterval(tick, 500);
  $('recover').hidden = !store.get(KEY_RIDE);
  $('noBle').hidden = !!navigator.bluetooth || DEMO;
  listSaved();
  showBuilder();
})();
