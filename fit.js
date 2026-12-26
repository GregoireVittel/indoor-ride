// Minimal FIT reader (workout files) and writer (indoor cycling activity).
(function (root) {
  const EPOCH = 631065600; // 1989-12-31 UTC in Unix seconds
  const CRC = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
               0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];

  function crc16(bytes) {
    let crc = 0;
    for (const b of bytes) {
      for (const n of [b & 0xF, (b >> 4) & 0xF]) {
        const tmp = CRC[crc & 0xF];
        crc = (crc >> 4) & 0x0FFF;
        crc = crc ^ tmp ^ CRC[n];
      }
    }
    return crc;
  }

  // ---------------------------------------------------------------- reader

  // Returns [{ num, fields: { fieldNumber: value } }] for every data message.
  function decode(buffer) {
    const b = new Uint8Array(buffer);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 14 || String.fromCharCode(b[8], b[9], b[10], b[11]) !== '.FIT') {
      throw new Error('This is not a FIT file.');
    }
    const end = b[0] + dv.getUint32(4, true);
    if (end > b.length) throw new Error('The FIT file is incomplete.');
    const defs = {};
    const messages = [];
    let p = b[0];
    while (p < end) {
      const h = b[p++];
      const compressed = (h & 0x80) !== 0;
      if (!compressed && (h & 0x40)) {
        const little = b[p + 1] === 0;
        const num = dv.getUint16(p + 2, little);
        const count = b[p + 4];
        p += 5;
        const fields = [];
        for (let i = 0; i < count; i++, p += 3) fields.push({ n: b[p], size: b[p + 1], type: b[p + 2] });
        let extra = 0;
        if (h & 0x20) { // developer fields: skipped
          const devCount = b[p++];
          for (let i = 0; i < devCount; i++, p += 3) extra += b[p + 1];
        }
        defs[h & 0x0F] = { num, little, fields, extra };
      } else {
        const def = defs[compressed ? (h >> 5) & 0x3 : h & 0x0F];
        if (!def) throw new Error('The FIT file is damaged.');
        const out = {};
        for (const f of def.fields) {
          let v = null;
          const type = f.type & 0x1F;
          if (type === 7) {
            let s = b.subarray(p, p + f.size);
            const z = s.indexOf(0);
            if (z >= 0) s = s.subarray(0, z);
            v = new TextDecoder().decode(s);
          } else if ((type === 0 || type === 2 || type === 10 || type === 13) && f.size === 1) {
            v = b[p] === 0xFF ? null : b[p];
          } else if ((type === 4 || type === 11) && f.size === 2) {
            v = dv.getUint16(p, def.little);
            if (v === 0xFFFF) v = null;
          } else if ((type === 6 || type === 12) && f.size === 4) {
            v = dv.getUint32(p, def.little);
            if (v === 0xFFFFFFFF) v = null;
          }
          out[f.n] = v;
          p += f.size;
        }
        p += def.extra;
        messages.push({ num: def.num, fields: out });
      }
    }
    return messages;
  }

  // ---------------------------------------------------------------- writer

  const T = {
    enum: [0x00, 1], u8: [0x02, 1], u16: [0x84, 2], u32: [0x86, 4], u32z: [0x8C, 4]
  };

  function Writer() {
    const bytes = [];
    const locals = new Map();
    function put(v, size) {
      for (let i = 0; i < size; i++) bytes.push(Math.floor(v / 2 ** (8 * i)) & 0xFF);
    }
    // fields: [fieldNumber, type, value]; null/undefined value is written as FIT "invalid"
    this.message = function (num, fields) {
      const key = num + ':' + fields.map(f => f[0]).join(',');
      let local = locals.get(key);
      if (local === undefined) {
        local = locals.size;
        locals.set(key, local);
        bytes.push(0x40 | local, 0, 0);
        put(num, 2);
        bytes.push(fields.length);
        for (const [n, type] of fields) bytes.push(n, T[type][1], T[type][0]);
      }
      bytes.push(local);
      for (const [, type, value] of fields) {
        const size = T[type][1];
        const invalid = type === 'u32z' ? 0 : 2 ** (8 * size) - 1;
        put(value === null || value === undefined ? invalid : Math.round(value), size);
      }
    };
    this.finish = function () {
      const head = [14, 0x20, 2132 & 0xFF, 2132 >> 8];
      for (let i = 0; i < 4; i++) head.push((bytes.length >>> (8 * i)) & 0xFF);
      head.push(0x2E, 0x46, 0x49, 0x54);
      const hc = crc16(head);
      head.push(hc & 0xFF, hc >> 8);
      const all = head.concat(bytes);
      const c = crc16(all);
      all.push(c & 0xFF, c >> 8);
      return new Uint8Array(all);
    };
  }

  function stats(samples) {
    let hrSum = 0, hrN = 0, hrMax = 0, cadSum = 0, cadN = 0, cadMax = 0;
    for (const s of samples) {
      if (s.hr) { hrSum += s.hr; hrN++; hrMax = Math.max(hrMax, s.hr); }
      if (s.cad !== null && s.cad !== undefined) {
        cadMax = Math.max(cadMax, s.cad);
        if (s.cad > 0) { cadSum += s.cad; cadN++; } // average ignores coasting
      }
    }
    return {
      avgHr: hrN ? hrSum / hrN : null, maxHr: hrN ? hrMax : null,
      avgCad: cadN ? cadSum / cadN : null, maxCad: cadN ? cadMax : null
    };
  }

  // ride: { start, end, timerMs, samples:[{t,hr,cad}], events:[{t,type:'start'|'stop'}],
  //         laps:[{start,end,timerMs}] }   all t/start/end are Unix milliseconds
  function encodeActivity(ride) {
    const w = new Writer();
    const ts = ms => Math.floor(ms / 1000) - EPOCH;

    w.message(0, [[0, 'enum', 4], [1, 'u16', 255], [2, 'u16', 0],
                  [3, 'u32z', 1], [4, 'u32', ts(ride.start)]]);

    const timeline = ride.events.map(e => ({ t: e.t, order: e.type === 'start' ? 0 : 2, e }))
      .concat(ride.samples.map(s => ({ t: s.t, order: 1, s })))
      .sort((a, b) => ts(a.t) - ts(b.t) || a.order - b.order);
    for (const item of timeline) {
      if (item.e) {
        w.message(21, [[253, 'u32', ts(item.t)], [0, 'enum', 0],
                       [1, 'enum', item.e.type === 'start' ? 0 : 4]]);
      } else {
        w.message(20, [[253, 'u32', ts(item.t)], [3, 'u8', item.s.hr], [4, 'u8', item.s.cad]]);
      }
    }

    ride.laps.forEach((lap, i) => {
      const s = stats(ride.samples.filter(x => x.t > lap.start && x.t <= lap.end));
      w.message(19, [[254, 'u16', i], [253, 'u32', ts(lap.end)], [0, 'enum', 9], [1, 'enum', 1],
                     [2, 'u32', ts(lap.start)], [11, 'u16', lap.kcal], [7, 'u32', lap.end - lap.start], [8, 'u32', lap.timerMs],
                     [15, 'u8', s.avgHr], [16, 'u8', s.maxHr], [17, 'u8', s.avgCad], [18, 'u8', s.maxCad],
                     [25, 'enum', 2], [39, 'enum', 6]]);
    });

    const s = stats(ride.samples);
    // sport 2 = cycling, sub sport 6 = indoor cycling
    w.message(18, [[254, 'u16', 0], [253, 'u32', ts(ride.end)], [0, 'enum', 8], [1, 'enum', 1],
                   [2, 'u32', ts(ride.start)], [11, 'u16', ride.kcal], [5, 'enum', 2], [6, 'enum', 6],
                   [7, 'u32', ride.end - ride.start], [8, 'u32', ride.timerMs],
                   [16, 'u8', s.avgHr], [17, 'u8', s.maxHr], [18, 'u8', s.avgCad], [19, 'u8', s.maxCad],
                   [25, 'u16', 0], [26, 'u16', ride.laps.length], [28, 'enum', 0]]);

    const localOffset = -new Date(ride.end).getTimezoneOffset() * 60;
    w.message(34, [[253, 'u32', ts(ride.end)], [0, 'u32', ride.timerMs], [1, 'u16', 1],
                   [2, 'enum', 0], [3, 'enum', 26], [4, 'enum', 1],
                   [5, 'u32', ts(ride.end) + localOffset]]);
    return w.finish();
  }

  root.Fit = { decode, encodeActivity, crc16, stats, EPOCH };
})(typeof window === 'undefined' ? globalThis : window);
