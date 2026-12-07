/* Heavy lifting (parsing + diffing) runs here so the page never freezes. */
importScripts('vendor/xlsx.full.min.js');

const books = { a: null, b: null };
const cache = new Map();

const handlers = {
  load({ side, buf }) {
    books[side] = XLSX.read(buf, { type: 'array', cellStyles: false, cellHTML: false, bookVBA: false });
    for (const k of [...cache.keys()]) if (k.startsWith(side + '\u0000')) cache.delete(k);
    return { sheets: books[side].SheetNames };
  },
  analyze({ sa, sb }) {
    const A = parseSheet('a', sa), B = parseSheet('b', sb);
    const cols = [...new Set([...A.headers, ...B.headers])];
    const common = A.headers.filter(h => B.hidx.has(h));
    const stats = {};
    for (const c of common) {
      const ia = A.hidx.get(c), ib = B.hidx.get(c);
      const ua = new Set(), vb = new Set();
      for (const r of A.rows) ua.add(r[ia]);
      for (const r of B.rows) vb.add(r[ib]);
      let hit = 0;
      for (const v of ua) if (v !== '' && vb.has(v)) hit++;
      stats[c] = { ov: hit / Math.max(ua.size, 1), uq: ua.size / Math.max(A.rows.length, 1) };
    }
    // key = column that best identifies rows in both files;
    // ignored = columns sharing no value at all (regenerated IDs, export dates ...)
    let key = null, best = 0.5;
    for (const c of common) { const s = stats[c].ov * stats[c].uq; if (s > best) { best = s; key = c; } }
    const ignored = common.filter(c => c !== key && stats[c].ov === 0);
    return { cols, key, ignored, nA: A.rows.length, nB: B.rows.length };
  },
  diff({ sa, sb, key, ignored, loose, onlyChanged }) {
    const A = parseSheet('a', sa), B = parseSheet('b', sb);
    const ign = new Set(ignored);
    const all = [...new Set([...A.headers, ...B.headers])];
    const cols = all.filter(c => !ign.has(c));
    const ia = cols.map(c => A.hidx.has(c) ? A.hidx.get(c) : -1);
    const ib = cols.map(c => B.hidx.has(c) ? B.hidx.get(c) : -1);
    const norm = loose ? s => s.trim().replace(/\s+/g, ' ').toLowerCase() : s => s;
    const useKey = key !== '__none' && cols.includes(key);
    const kj = useKey ? cols.indexOf(key) : -1;
    const keyA = useKey ? r => norm(ia[kj] < 0 ? '' : r[ia[kj]]) : r => cols.map((_, j) => norm(ia[j] < 0 ? '' : r[ia[j]])).join('\u0001');
    const keyB = useKey ? r => norm(ib[kj] < 0 ? '' : r[ib[kj]]) : r => cols.map((_, j) => norm(ib[j] < 0 ? '' : r[ib[j]])).join('\u0001');

    // index B: key -> list of row indexes (duplicates are paired in order)
    const mapB = new Map();
    for (let i = 0; i < B.rows.length; i++) {
      const k = keyB(B.rows[i]);
      const e = mapB.get(k);
      if (e) e.l.push(i); else mapB.set(k, { l: [i], p: 0 });
    }
    const matchedB = new Uint8Array(B.rows.length);
    const rem = [], chg = [], add = [];
    const changedCols = new Set();
    for (let i = 0; i < A.rows.length; i++) {
      const ra = A.rows[i];
      const e = mapB.get(keyA(ra));
      if (!e || e.p >= e.l.length) { rem.push({ t: 'rem', i }); continue; }
      const bi = e.l[e.p++]; matchedB[bi] = 1;
      const rb = B.rows[bi];
      let d = null;
      for (let j = 0; j < cols.length; j++) {
        const va = ia[j] < 0 ? '' : ra[ia[j]], vb = ib[j] < 0 ? '' : rb[ib[j]];
        if (va !== vb && (!loose || norm(va) !== norm(vb))) { (d || (d = [])).push(j); changedCols.add(j); }
      }
      if (d) chg.push({ t: 'chg', i, bi, d });
    }
    for (let i = 0; i < B.rows.length; i++) if (!matchedB[i]) add.push({ t: 'add', bi: i });

    // which columns to display
    let show = cols.map((_, j) => j);
    if (onlyChanged && useKey && cols.length > 8) show = show.filter(j => j === kj || changedCols.has(j));
    const pos = new Map(show.map((j, p) => [j, p]));
    const va = (r, idx, j) => idx[j] < 0 ? '' : r[idx[j]];
    const items = [];
    for (const o of rem) items.push({ t: 'rem', ra: A.nums[o.i], a: show.map(j => va(A.rows[o.i], ia, j)) });
    for (const o of chg) items.push({ t: 'chg', ra: A.nums[o.i], rb: B.nums[o.bi],
      a: show.map(j => va(A.rows[o.i], ia, j)), b: show.map(j => va(B.rows[o.bi], ib, j)), d: o.d.map(j => pos.get(j)) });
    for (const o of add) items.push({ t: 'add', rb: B.nums[o.bi], b: show.map(j => va(B.rows[o.bi], ib, j)) });
    return {
      cols: show.map(j => cols[j]), items,
      hidden: cols.length - show.length, ignored: [...ign],
      counts: { rem: rem.length, chg: chg.length, add: add.length }
    };
  }
};

function parseSheet(side, name) {
  const ck = side + '\u0000' + name;
  if (cache.has(ck)) return cache.get(ck);
  const ws = books[side].Sheets[name];
  const raw = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', blankrows: true });
  const out = { headers: [], hidx: new Map(), rows: [], nums: [] };
  if (raw.length) {
    let w = 0;
    for (const r of raw) if (r.length > w) w = r.length;
    const seen = {};
    for (let j = 0; j < w; j++) {
      let n = String(raw[0][j] == null ? '' : raw[0][j]).trim() || 'Column ' + (j + 1);
      if (seen[n]) { seen[n]++; n += ' (' + seen[n] + ')'; } else seen[n] = 1;
      out.headers.push(n); out.hidx.set(n, j);
    }
    const first = (ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']).s.r : 0) + 1; // excel row of header
    for (let i = 1; i < raw.length; i++) {
      const r = raw[i], o = new Array(w);
      let empty = true;
      for (let j = 0; j < w; j++) {
        const v = r[j];
        const s = v == null ? '' : (typeof v === 'string' ? v : String(v));
        o[j] = s; if (empty && s !== '') empty = false;
      }
      if (!empty) { out.rows.push(o); out.nums.push(first + i); }
    }
  }
  cache.set(ck, out);
  return out;
}

onmessage = e => {
  const m = e.data;
  try { postMessage({ id: m.id, type: 'ok', ...handlers[m.type](m) }); }
  catch (err) { postMessage({ id: m.id, type: 'error', message: String(err && err.message || err) }); }
};
