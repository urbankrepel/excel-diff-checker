'use strict';
// a missing element (e.g. a stale cached index.html) must never crash the app, so fall back to a detached node
const $ = id => document.getElementById(id) || document.createElement('div');
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- worker RPC ---------- */
const worker = new Worker('worker.js?v=4');
const pending = new Map();
let seq = 0;
worker.onmessage = e => {
  const m = e.data, p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  m.type === 'error' ? p.rej(new Error(m.message)) : p.res(m);
};
worker.onerror = e => showErr('Worker error: ' + e.message);
const call = (type, payload, transfer) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { res, rej });
  worker.postMessage({ id, type, ...payload }, transfer || []);
});

/* ---------- state ---------- */
const loaded = { a: false, b: false };
let compare = new Set(), allCols = [], suggested = null, RES = null, LIST = [], runToken = 0;
const show = { add: true, rem: true, chg: true };
const showErr = t => { $('err').textContent = t || ''; };
const setStatus = t => { $('status').textContent = t || ''; };

/* ---------- file loading ---------- */
for (const [k, id] of [['a', 'dropA'], ['b', 'dropB']]) {
  const el = $(id), inp = el.querySelector('input');
  inp.onchange = () => { if (inp.files[0]) load(k, inp.files[0]); inp.value = ''; };
  ['dragenter', 'dragover'].forEach(ev => el.addEventListener(ev, e => { e.preventDefault(); el.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => el.addEventListener(ev, e => { e.preventDefault(); el.classList.remove('over'); }));
  el.addEventListener('drop', e => {          // two files on one box fill both
    const fs = [...e.dataTransfer.files];
    if (fs[0]) load(k, fs[0]);
    if (fs[1]) load(k === 'a' ? 'b' : 'a', fs[1]);
  });
}
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());

async function load(k, file) {
  showErr('');
  setStatus('Reading ' + file.name + '…');
  try {
    const buf = await file.arrayBuffer();
    const r = await call('load', { side: k, buf }, [buf]);
    loaded[k] = true;
    const el = $(k === 'a' ? 'dropA' : 'dropB');
    el.classList.add('loaded');
    el.querySelector('b').textContent = file.name;
    el.querySelector('small').textContent = r.sheets.length + ' sheet(s) · click to replace';
    $(k === 'a' ? 'shA' : 'shB').innerHTML = r.sheets.map(n => `<option>${esc(n)}</option>`).join('');
    if (loaded.a && loaded.b) {
      const sa = $('shA').value;
      if ([...$('shB').options].some(o => o.value === sa)) $('shB').value = sa;
      $('opts').classList.remove('hidden');
      await analyze();
    } else setStatus('Now add the ' + (k === 'a' ? 'new' : 'old') + ' file.');
  } catch (e) { setStatus(''); showErr('Could not read ' + file.name + ': ' + e.message); }
}

/* ---------- saved preferences (match column + columns that count as a difference) ---------- */
const PREF_KEY = 'excelDiff.prefs.v1';
function loadPrefs() { try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch (e) { return {}; } }
function savePrefs() {
  try { localStorage.setItem(PREF_KEY, JSON.stringify({ key: $('key').value, compare: [...compare], trim: $('trim').checked, onlyd: $('onlyd').checked })); } catch (e) {}
}
// restore the two checkboxes straight away
{ const p = loadPrefs(); if (p.trim === false) $('trim').checked = false; if (p.onlyd === false) $('onlyd').checked = false; }

async function analyze() {
  setStatus('Analysing columns…');
  try {
    const r = await call('analyze', { sa: $('shA').value, sb: $('shB').value });
    allCols = r.cols; suggested = r.suggested;
    $('key').innerHTML = '<option value="">— choose a column —</option>' +
      r.cols.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    // nothing is pre-selected on first use; a saved choice is restored only where the columns still exist
    const p = loadPrefs();
    $('key').value = p.key && r.cols.includes(p.key) ? p.key : '';
    compare = new Set((p.compare || []).filter(c => r.cols.includes(c) && c !== $('key').value));
    drawCmp();
    await run();
  } catch (e) { setStatus(''); showErr(e.message); }
}

function drawCmp() {
  const key = $('key').value;
  $('cmp').innerHTML = allCols.map(c =>
    `<label class="${c === key ? 'dis' : ''}"><input type="checkbox" data-c="${esc(c)}" ${compare.has(c) ? 'checked' : ''} ${c === key ? 'disabled' : ''}> ${esc(c)}${c === key ? ' (match column)' : ''}</label>`).join('');
  $('cmpsum').textContent = 'Columns that count as a difference (' + compare.size + ' selected)';
  $('hint').innerHTML = !key && suggested
    ? `Tip: <b>${esc(suggested)}</b> looks like a unique ID in both files. <button type="button" id="useSug">Use it as match column</button>` : '';
  const b = $('useSug'); if (b) b.onclick = () => { $('key').value = suggested; onKeyChange(); };
}
$('cmp').addEventListener('change', e => {
  const c = e.target.dataset.c; if (c == null) return;
  e.target.checked ? compare.add(c) : compare.delete(c);
  drawCmp(); savePrefs(); run();
});
$('cmpAll').onclick = () => { allCols.forEach(c => { if (c !== $('key').value) compare.add(c); }); drawCmp(); savePrefs(); run(); };
$('cmpNone').onclick = () => { compare.clear(); drawCmp(); savePrefs(); run(); };
function onKeyChange() { compare.delete($('key').value); drawCmp(); savePrefs(); run(); }
$('shA').onchange = $('shB').onchange = analyze;
$('key').onchange = onKeyChange;
$('trim').onchange = $('onlyd').onchange = () => { savePrefs(); run(); };

/* ---------- diff ---------- */
async function run() {
  if (!(loaded.a && loaded.b)) return;
  const token = ++runToken;
  if (!$('key').value || !compare.size) {   // first use: the user has to choose
    clearTimeout(qt); RES = null; setStatus(''); $('summary').classList.add('hidden');
    $('result').innerHTML = '<div class="msg"><b>Choose what to compare</b><br>' +
      (!$('key').value ? '1. Pick the <b>match column</b> that identifies a row (e.g. an ID).<br>' : '') +
      (!compare.size ? (!$('key').value ? '2. ' : '') + 'Tick the <b>columns that count as a difference</b>.<br>' : '') +
      '<small>Your choice is saved in this browser.</small></div>';
    return;
  }
  setStatus('Comparing…');
  try {
    const r = await call('diff', {
      sa: $('shA').value, sb: $('shB').value, key: $('key').value,
      compare: [...compare], loose: $('trim').checked, onlyChanged: $('onlyd').checked
    });
    if (token !== runToken) return;           // a newer run superseded this one
    RES = r; sort = { k: null, dir: 1 }; F = { q: '', col: 'all', chg: 'all' }; setStatus(''); render();
  } catch (e) { setStatus(''); showErr(e.message); }
}

/* ---------- rendering (virtualised) ---------- */
const ROW_H = 30, BUF = 10, COL_W = 160, W_ST = 100, W_ROW = 90;
const LABEL = { add: '+ Added', rem: '− Removed', chg: '~ Changed' };

function render() {
  const { counts, cols, hidden, items } = RES;
  const sum = $('summary'); sum.classList.remove('hidden');
  sum.innerHTML = [['add', 'Added'], ['rem', 'Removed'], ['chg', 'Changed']].map(([k, l]) =>
    `<button class="chip ${k} ${show[k] ? '' : 'off'}" data-k="${k}"><span class="n">${counts[k].toLocaleString()}</span>${l}</button>`).join('');
  sum.querySelectorAll('.chip').forEach(b => b.onclick = () => { show[b.dataset.k] = !show[b.dataset.k]; render(); });

  if (!items.length) { $('result').innerHTML = '<div class="msg">✅ No differences – the two sheets are identical.</div>'; LIST = []; return; }
  const opt = (v, t, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(t)}</option>`;
  const tb = `<div class="toolbar"><input id="q" type="search" placeholder="Search values (old and new)…" value="${esc(F.q)}">` +
    `<select id="qcol" title="Search in column">${opt('all', 'All columns', F.col === 'all')}${cols.map((c, j) => opt(j, c, String(j) === F.col)).join('')}</select>` +
    `<select id="qchg" title="Only rows where this column changed">${opt('all', 'Any change', F.chg === 'all')}${cols.map((c, j) => j ? opt(j, 'Changed: ' + c, String(j) === F.chg) : '').join('')}</select>` +
    `<button id="qclr" type="button">Clear</button><span class="cnt" id="cnt"></span></div>`;

  const width = W_ST + W_ROW + cols.length * COL_W;
  let h = tb + `<div class="wrap" id="wrap"><table style="width:${width}px"><colgroup><col style="width:${W_ST}px"><col style="width:${W_ROW}px">` +
    cols.map(() => `<col style="width:${COL_W}px">`).join('') + '</colgroup><thead><tr><th data-s="st">Status<i class="ar"></i></th><th data-s="row">Row<i class="ar"></i></th>' +
    cols.map((x, j) => `<th data-s="${j}" title="${esc(x)}">${esc(x)}<i class="ar"></i></th>`).join('') + '</tr></thead><tbody id="tb"></tbody></table></div>';
  h += `<div class="note">Row numbers are Excel rows. Changed cells show <span style="color:var(--rem);text-decoration:line-through">old</span> → <b style="color:var(--add)">new</b>.</div>`;
  if (hidden) h += `<div class="note">${hidden} unchanged column(s) hidden (untick “Show only key + changed columns” to see them).</div>`;
  h += `<div class="note">Compared columns: ${esc([...compare].join(', '))}. Everything else is ignored.</div>`;
  $('result').innerHTML = h;
  $('wrap').addEventListener('scroll', schedulePaint, { passive: true });
  $('wrap').querySelector('thead').addEventListener('click', onSortClick);
  $('q').addEventListener('input', e => { F.q = e.target.value; clearTimeout(qt); qt = setTimeout(applyFilters, 150); });
  $('qcol').onchange = e => { F.col = e.target.value; applyFilters(); };
  $('qchg').onchange = e => { F.chg = e.target.value; applyFilters(); };
  $('qclr').onclick = () => { F = { q: '', col: 'all', chg: 'all' }; render(); };
  applyFilters();
}

/* ---------- filtering: status chips + search + "changed in column" ---------- */
let F = { q: '', col: 'all', chg: 'all' }, qt = 0;
function hay(o, col) {                       // lower-cased searchable text, cached per item
  const key = col === 'all' ? '_h' : '_h' + col;
  if (o[key] === undefined) {
    const parts = col === 'all' ? [...(o.a || []), ...(o.b || []), String(o.ra ?? ''), String(o.rb ?? '')]
                                : [(o.a || [])[col] ?? '', (o.b || [])[col] ?? ''];
    o[key] = parts.join('\u0001').toLowerCase();
  }
  return o[key];
}
function applyFilters() {
  if (!RES || !document.getElementById('wrap')) return;
  const q = F.q.trim().toLowerCase(), chg = F.chg === 'all' ? -1 : Number(F.chg);
  BASE = RES.items.filter(o => show[o.t] &&
    (chg < 0 || (o.t === 'chg' && o.d.includes(chg))) &&
    (!q || hay(o, F.col).includes(q)));
  LIST = sortedList();
  $('cnt').textContent = LIST.length.toLocaleString() + ' of ' + RES.items.length.toLocaleString() + ' rows';
  updateArrows();
  const w = $('wrap'); w.scrollTop = 0;
  paint();
}

/* ---------- sorting: click a header = asc, again = desc, again = original order ---------- */
let BASE = [], sort = { k: null, dir: 1 };
const ST_ORDER = { rem: 0, chg: 1, add: 2 };
const cellOf = (o, k) => k === 'st' ? ST_ORDER[o.t] : k === 'row' ? (o.rb != null ? o.rb : o.ra) : (o.b || o.a)[k];
function cmp(x, y) {
  const xe = x === '' || x == null, ye = y === '' || y == null;
  if (xe || ye) return xe === ye ? 0 : (xe ? 1 : -1);          // empty values always last
  const nx = typeof x === 'number' ? x : Number(x), ny = typeof y === 'number' ? y : Number(y);
  if (Number.isFinite(nx) && Number.isFinite(ny)) return nx - ny;
  return String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
}
function sortedList() {
  if (sort.k === null) return BASE;
  const k = sort.k, d = sort.dir;
  return BASE.map(o => [cellOf(o, k), o]).sort((p, q) => {
    const pe = p[0] === '' || p[0] == null, qe = q[0] === '' || q[0] == null;
    return (pe || qe) ? cmp(p[0], q[0]) : d * cmp(p[0], q[0]);
  }).map(p => p[1]);
}
function updateArrows() {
  document.querySelectorAll('#wrap th[data-s]').forEach(th => {
    const on = String(sort.k) === th.dataset.s;
    th.querySelector('.ar').textContent = on ? (sort.dir === 1 ? ' ▲' : ' ▼') : '';
  });
}
function onSortClick(e) {
  const th = e.target.closest('th[data-s]'); if (!th) return;
  const k = th.dataset.s === 'st' || th.dataset.s === 'row' ? th.dataset.s : Number(th.dataset.s);
  if (sort.k !== k) sort = { k, dir: 1 };
  else if (sort.dir === 1) sort.dir = -1;
  else sort = { k: null, dir: 1 };
  LIST = sortedList();
  updateArrows();
  $('wrap').scrollTop = 0;
  paint();
}

let raf = 0;
function schedulePaint() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); }); }

function paint() {
  const wrap = $('wrap'); if (!wrap) return;
  const n = LIST.length, ncol = RES.cols.length + 2;
  const start = Math.max(0, Math.floor(wrap.scrollTop / ROW_H) - BUF);
  const end = Math.min(n, Math.ceil((wrap.scrollTop + wrap.clientHeight) / ROW_H) + BUF);
  const out = [];
  if (!n) { $('tb').innerHTML = `<tr class="sp"><td colspan="${ncol}" style="text-align:left;padding:18px 12px;color:var(--mute)">No rows match the current filters.</td></tr>`; return; }
  if (start > 0) out.push(`<tr class="sp"><td colspan="${ncol}" style="height:${start * ROW_H}px"></td></tr>`);
  for (let i = start; i < end; i++) out.push(rowHtml(LIST[i]));
  if (end < n) out.push(`<tr class="sp"><td colspan="${ncol}" style="height:${(n - end) * ROW_H}px"></td></tr>`);
  $('tb').innerHTML = out.join('');
}

function rowHtml(o) {
  const nCols = RES.cols.length;
  let h = `<tr class="${o.t}"><td class="st">${LABEL[o.t]}</td><td>${o.t === 'chg' ? o.ra + ' → ' + o.rb : (o.ra || o.rb)}</td>`;
  if (o.t === 'chg') {
    const d = new Set(o.d);
    for (let j = 0; j < nCols; j++) {
      if (d.has(j)) {
        const ov = o.a[j], nv = o.b[j];
        h += `<td class="diff" title="${esc(ov)} → ${esc(nv)}">${ov !== '' ? `<span class="o">${esc(ov)}</span>` : ''}<span class="nw">${esc(nv) || '∅'}</span></td>`;
      } else h += `<td title="${esc(o.b[j])}">${esc(o.b[j])}</td>`;
    }
  } else {
    const v = o.a || o.b;
    for (let j = 0; j < nCols; j++) h += `<td title="${esc(v[j])}">${esc(v[j])}</td>`;
  }
  return h + '</tr>';
}
