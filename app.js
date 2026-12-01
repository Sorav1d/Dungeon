'use strict';
/* Dungeon — personal movie & TV tracker. Data lives in IndexedDB; posters are stored as Blobs. */

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const norm = s => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/^the\s+/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Date.now() + Math.random().toString(36).slice(2);
const STATUS = { want: 'Want to Watch', watching: 'Watching', paused: 'Paused', finished: 'Finished', dropped: 'Dropped' };
const blank = () => ({ title: '', type: 'movie', year: null, rating: null, note: '', started: '', finished: '', status: 'finished', tags: [], poster: null, seasons: [], cs: 1, ce: 1, activity: [], fav: false, added: Date.now() });
const newSeason = () => ({ watched: 0, total: null, favs: [] });
const isSeries = t => t === 'tv' || t === 'anime';
const TYPE = { movie: 'Movie', tv: 'TV', anime: 'Anime' };
/* anime uses one season as a plain episode counter; older multi-season entries are merged when opened */
const flatten = S => { let off = 0; const favs = []; S.forEach(s => { favs.push(...s.favs.map(k => k + off)); off += Math.max(s.watched, s.total || 0); }); return [{ watched: S.reduce((n, s) => n + s.watched, 0), total: S.length && S.every(s => s.total) ? S.reduce((n, s) => n + s.total, 0) : null, favs }]; };
const epCount = i => i.seasons.reduce((n, s) => n + s.watched, 0);

/* ---------- storage (IndexedDB) ---------- */
const db = {
  open() { return new Promise((ok, no) => { const r = indexedDB.open('dungeon', 1); r.onupgradeneeded = () => r.result.createObjectStore('items', { keyPath: 'id' }); r.onsuccess = () => { this.h = r.result; ok(); }; r.onerror = () => no(r.error); }); },
  tx(mode, fn) { return new Promise((ok, no) => { const t = this.h.transaction('items', mode), out = fn(t.objectStore('items')); t.oncomplete = () => ok(out && out.result); t.onerror = t.onabort = () => no(t.error); }); },
  all() { return this.tx('readonly', s => s.getAll()); },
  put(i) { return this.tx('readwrite', s => s.put(i)); },
  del(id) { return this.tx('readwrite', s => s.delete(id)); }
};

/* ---------- state, undo, toast ---------- */
let items = [], view = 'library', rev = false, cur = null, draft = null, tt;
let mode = 'grid'; try { mode = localStorage.dgMode || 'grid'; } catch { }
const undo = [];
const urls = new Map();

/* ---------- motion: reveal-on-scroll (cards only animate the first time they appear) ---------- */
const seen = new Set();
const io = new IntersectionObserver(es => es.forEach((e, k) => {
  if (!e.isIntersecting) return;
  const el = e.target; el.style.transitionDelay = Math.min(k, 8) * 70 + 'ms'; el.classList.add('in');
  if (el.dataset.id) seen.add(el.dataset.id);
  setTimeout(() => el.style.transitionDelay = '', 1600); io.unobserve(el);
}), { threshold: .12 });
const watchRv = () => { document.querySelectorAll('.rv:not(.in)').forEach(el => io.observe(el)); fitTitles(); };
const now = new Date();
const rp = { mode: 'month', y: now.getFullYear(), m: now.getMonth() };

function posterUrl(i) {
  if (!i.poster) return '';
  const c = urls.get(i.id);
  if (c && c.blob === i.poster) return c.url;
  if (c) URL.revokeObjectURL(c.url);
  const url = URL.createObjectURL(i.poster); urls.set(i.id, { blob: i.poster, url }); return url;
}
function toast(msg, btn) {
  const t = $('#toast');
  t.innerHTML = esc(msg) + (btn ? `<button data-act="${btn}">${btn}</button>` : '');
  t.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('show'), 7000);
}
/* history: every entry keeps the record before and after, so both undo and redo can replay it */
const redo = [];
async function apply(id, rec) {
  if (rec) { await db.put(rec); items = items.some(i => i.id === id) ? items.map(i => i.id === id ? rec : i) : [...items, rec]; }
  else { await db.del(id); items = items.filter(i => i.id !== id); }
}
async function commit(next, msg) {
  const before = items.find(i => i.id === next.id) || null;
  await apply(next.id, next);
  undo.push({ id: next.id, before, after: next }); redo.length = 0; toast(msg, 'Undo'); render();
}
async function remove(id) {
  const before = items.find(i => i.id === id);
  await apply(id, null);
  undo.push({ id, before, after: null }); redo.length = 0; toast(`Deleted “${before.title}”`, 'Undo'); render();
}
async function travel(from, to, key, verb) {
  const h = from.pop(); if (!h) return toast(`Nothing to ${verb}`);
  try { await apply(h.id, h[key]); } catch { from.push(h); return toast('Couldn’t update storage.'); }
  to.push(h); toast(verb === 'undo' ? 'Undone' : 'Redone', verb === 'undo' ? 'Redo' : 'Undo'); render();
}
const doUndo = () => travel(undo, redo, 'before', 'undo'), doRedo = () => travel(redo, undo, 'after', 'redo');
$('#toast').addEventListener('click', e => { const a = e.target.dataset.act; if (a === 'Undo') doUndo(); else if (a === 'Redo') doRedo(); });
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (!(e.ctrlKey || e.metaKey) || $('#dlg').open || $('#crop').open || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); } else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); doRedo(); }
});

/* ---------- library view ---------- */
function visible() {
  const q = norm($('#q').value), ft = view === 'anime' ? 'anime' : $('#fType').value, fs = $('#fStatus').value, fg = $('#fTag').value, s = $('#sort').value;
  const key = { title: i => i.title.toLowerCase(), rating: i => i.rating, watched: i => i.finished || i.started, year: i => i.year, added: i => i.added }[s];
  const asc = s === 'title' ? !rev : rev;
  return items.filter(i => (!q || norm(i.title).includes(q)) && (!ft || i.type === ft) && (!fs || i.status === fs) && (!fg || i.tags.includes(fg)) && (!favOnly || i.fav))
    .sort((a, b) => {
      const x = key(a), y = key(b), nx = x == null || x === '', ny = y == null || y === '';
      if (nx || ny) return nx - ny;
      const c = x < y ? -1 : x > y ? 1 : 0; return asc ? c : -c;
    });
}
function card(i) {
  const p = posterUrl(i), eps = epCount(i);
  return `<article class="card${seen.has(i.id) ? '' : ' rv'}"${p ? ` style="--img:url('${p}')"` : ''} tabindex="0" data-id="${i.id}" aria-label="${esc(i.title)}, open details">
    <div class="poster">${p ? `<img src="${p}" alt="">` : `<div class="ph" aria-hidden="true">${esc([...i.title][0] || '?')}</div>`}<span class="badge s-${i.status}">${STATUS[i.status]}</span><button class="heart${i.fav ? ' on' : ''}" data-fav="${i.id}" aria-pressed="${!!i.fav}" aria-label="${i.fav ? 'Remove from My GOAT' : 'Add to My GOAT'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-4.35-9.33-8.7C.74 8.7 2.9 5 6.4 5c2 0 3.5 1.1 5.6 3.2C14.1 6.1 15.6 5 17.6 5c3.5 0 5.66 3.7 3.73 7.3C19 16.65 12 21 12 21z"/></svg></button></div>
    <div class="meta"><h3 class="t"><span>${esc(i.title)}${i.fav ? ' <span class="fv" title="My GOAT">♥</span>' : ''}</span></h3><p>${i.year ? i.year + ' · ' : ''}${TYPE[i.type] || 'Movie'}${i.rating != null ? ` · <b>★ ${i.rating.toFixed(1)}</b>` : ''}${isSeries(i.type) && eps && i.status !== 'finished' ? ` · ${eps} ep` : ''} <span class="st s-${i.status}">· ${STATUS[i.status]}</span></p></div>
  </article>`;
}
function render() {
  const tags = [...new Set(items.flatMap(i => i.tags))].sort((a, b) => a.localeCompare(b)), sel = $('#fTag').value;
  $('#fTag').innerHTML = '<option value="">All tags</option>' + tags.map(t => `<option${t === sel ? ' selected' : ''}>${esc(t)}</option>`).join('');
  ['fType', 'fStatus', 'fTag'].forEach(id => $('#' + id).classList.toggle('on', !!$('#' + id).value));
  $('#fType').hidden = view === 'anime';
  const list = visible(), g = $('#grid');
  g.className = 'grid ' + mode; $('#mode').textContent = mode === 'grid' ? 'List view' : 'Poster grid';
  let html = list.map(card).join('');
  if (!items.length) html = `<div class="empty"><h2>Your dungeon is empty</h2><p>Add the first movie or show you’ve watched.</p></div>`;
  else if (!list.length) {
    const nf = favOnly && !items.some(i => i.fav), na = view === 'anime' && !items.some(i => i.type === 'anime'), wl = $('#fStatus').value === 'want' && !items.some(i => i.status === 'want');
    html = `<div class="empty"><h2>${wl ? 'Your watchlist is empty' : (nf ? 'My GOAT is empty' : na ? 'No anime yet' : 'No matches')}</h2><p>${wl ? 'Add a title and set its status to Want to Watch.' : (nf ? 'Tap the heart on a poster, or use the heart in the edit window.' : na ? 'Add one with + Add Collection and choose Anime as the type.' : 'Try clearing the search or filters.')}</p></div>`;
  }
  g.innerHTML = html; $('#count').textContent = `${list.length} of ${items.length}`;
  if (view === 'recaps') recap();
  watchRv();
  $('#undoB').disabled = !undo.length; $('#redoB').disabled = !redo.length;
}
['q', 'fType', 'fStatus', 'fTag', 'sort'].forEach(id => $('#' + id).addEventListener('input', render));
$('#rev').onclick = () => { rev = !rev; $('#rev').setAttribute('aria-pressed', rev); render(); };
$('#mode').onclick = () => { mode = mode === 'grid' ? 'list' : 'grid'; try { localStorage.dgMode = mode; } catch { } render(); };
document.addEventListener('click', e => {
  const h = e.target.closest('.heart'); if (h) { toggleFav(h.dataset.fav); return; }
  const c = e.target.closest('.card'); if (c) openDlg(c.dataset.id);
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('card')) openDlg(e.target.dataset.id); });
document.querySelectorAll('.tab').forEach(b => b.onclick = () => {
  view = b.dataset.view; document.querySelectorAll('.tab').forEach(t => { t.classList.toggle('on', t === b); t.setAttribute('aria-current', t === b ? 'page' : 'false'); });
  $('#library').hidden = view === 'recaps'; $('#recaps').hidden = view !== 'recaps'; render();
  if (scrollY < $('main').offsetTop - 80) $('main').scrollIntoView({ behavior: 'smooth' });
});

/* ---------- add / edit dialog ---------- */
const FIELDS = ['title', 'type', 'year', 'rating', 'status', 'started', 'finished', 'note'];
function openDlg(id) {
  if ($('#dlg').classList.contains('closing')) return;
  cur = items.find(i => i.id === id) || null;
  const i = cur || { ...blank(), type: view === 'anime' ? 'anime' : 'movie' };
  draft = { poster: i.poster, fav: !!i.fav, seasons: structuredClone(i.seasons) };
  $('#dlgTitle').textContent = cur ? 'Edit entry' : 'Add to collection';
  FIELDS.forEach(k => $('#' + k).value = i[k] ?? '');
  $('#tags').value = i.tags.join(', '); $('#cs').value = i.cs; $('#ce').value = i.ce;
  if (isSeries(i.type) && !draft.seasons.length) draft.seasons.push(newSeason());
  if (i.type === 'anime' && draft.seasons.length > 1) draft.seasons = flatten(draft.seasons);
  $('#del').hidden = !cur; $('#dupe').hidden = true; $('#err').textContent = '';
  showPoster(); drawTv(); hint(); favUI(); $('#dlg').showModal();
}
$('#add').onclick = () => openDlg();
$('#cancel').onclick = () => closeDlg();
$('#del').onclick = () => { const id = cur.id; closeDlg(); remove(id); };

/* status helpers: never clears dates or notes, only offers to fill them */
function hint() {
  const s = $('#status').value, h = $('#hint');
  const f = s === 'finished' && !$('#finished').value ? ['finished', 'Finished it?', 'Set finish date to today']
    : s === 'watching' && !$('#started').value ? ['started', 'Started it?', 'Set start date to today'] : null;
  h.hidden = !f; if (f) h.innerHTML = `<span>${f[1]}</span><button type="button" class="chip" data-fill="${f[0]}" aria-label="${f[2]}">Set to today</button>`;
}
$('#hint').addEventListener('click', e => { const k = e.target.dataset.fill; if (k) { $('#' + k).value = today(); hint(); } });
['status', 'started', 'finished'].forEach(id => $('#' + id).addEventListener('change', () => { hint(); drawTv(); }));

/* poster: choose / drag-drop / paste. Images are downscaled and stored locally. */
function showPoster() {
  const img = $('#pimg'); img.hidden = !draft.poster; $('#ph').hidden = !!draft.poster; $('#recrop').hidden = !draft.poster;
  if (draft.poster) { if (img.dataset.u) URL.revokeObjectURL(img.dataset.u); img.src = img.dataset.u = URL.createObjectURL(draft.poster); }
}
/* poster cropper: fixed 2:3 frame, drag to pan, slider / wheel / arrow keys, works with touch */
const cv = $('#cv'), cx = cv.getContext('2d'); let cr = null;
function clampDraw() {
  const { bmp, s } = cr;
  cr.x = Math.min(0, Math.max(cv.width - bmp.width * s, cr.x)); cr.y = Math.min(0, Math.max(cv.height - bmp.height * s, cr.y));
  cx.fillStyle = '#000'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(bmp, cr.x, cr.y, bmp.width * s, bmp.height * s);
}
function setZoom(z) {
  const c = cv.width / 2, d = cv.height / 2, ix = (c - cr.x) / cr.s, iy = (d - cr.y) / cr.s;
  cr.s = cr.m * z; cr.x = c - ix * cr.s; cr.y = d - iy * cr.s; clampDraw();
}
function openCrop(bmp) {
  return new Promise(ok => {
    const m = Math.max(cv.width / bmp.width, cv.height / bmp.height);
    cr = { bmp, m, s: m, x: (cv.width - bmp.width * m) / 2, y: (cv.height - bmp.height * m) / 2, drag: null };
    $('#zoom').value = 1; clampDraw();
    const d = $('#crop'); d.returnValue = ''; d.addEventListener('close', () => ok(d.returnValue === 'use'), { once: true }); d.showModal();
  });
}
cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); cr.drag = { px: e.clientX, py: e.clientY, x: cr.x, y: cr.y }; };
cv.onpointermove = e => { if (!cr || !cr.drag) return; const k = cv.width / cv.getBoundingClientRect().width; cr.x = cr.drag.x + (e.clientX - cr.drag.px) * k; cr.y = cr.drag.y + (e.clientY - cr.drag.py) * k; clampDraw(); };
cv.onpointerup = cv.onpointercancel = () => { if (cr) cr.drag = null; };
cv.onkeydown = e => { const d = { ArrowLeft: [30, 0], ArrowRight: [-30, 0], ArrowUp: [0, 30], ArrowDown: [0, -30] }[e.key]; if (d && cr) { e.preventDefault(); cr.x += d[0]; cr.y += d[1]; clampDraw(); } };
cv.addEventListener('wheel', e => { if (!cr) return; e.preventDefault(); const z = Math.min(4, Math.max(1, +$('#zoom').value - e.deltaY * .003)); $('#zoom').value = z; setZoom(z); }, { passive: false });
$('#zoom').oninput = e => cr && setZoom(+e.target.value);
async function setPoster(file) {
  const err = $('#err');
  if (!file || !file.type.startsWith('image/')) { err.textContent = 'That doesn’t look like an image file.'; return; }
  try {
    const bmp = await createImageBitmap(file);
    if (await openCrop(bmp)) { draft.poster = await new Promise((ok, no) => cv.toBlob(b => b ? ok(b) : no(), 'image/jpeg', .9)); showPoster(); }
    err.textContent = '';
  } catch { err.textContent = 'Couldn’t read that image — try a different file.'; }
}
const dz = $('#drop');
dz.onclick = () => $('#pfile').click();
dz.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); dz.click(); } };
dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
dz.ondragleave = () => dz.classList.remove('over');
dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); setPoster(e.dataTransfer.files[0]); };
$('#pfile').onchange = e => { setPoster(e.target.files[0]); e.target.value = ''; };
$('#dlg').addEventListener('paste', e => {
  const f = [...(e.clipboardData ? e.clipboardData.files : [])].find(f => f.type.startsWith('image/'));
  if (f) { e.preventDefault(); setPoster(f); }
});

/* TV progress */
function drawTv() {
  $('#tv').hidden = $('#type').value !== 'tv' || $('#status').value === 'finished'; $('#yearL').hidden = $('#type').value === 'anime'; drawAni();
  const S = draft.seasons;
  $('#seasons').innerHTML = S.map((s, n) => {
    const max = Math.min(80, Math.max(s.total || 0, s.watched, ...s.favs));
    const chips = Array.from({ length: max }, (_, e) => { const k = e + 1, f = s.favs.includes(k);
      return `<button type="button" class="ep${k <= s.watched ? ' w' : ''}${f ? ' fav' : ''}" data-s="${n}" data-e="${k}" aria-pressed="${f}" aria-label="Season ${n + 1} episode ${k}, favorite">${k}</button>`; }).join('');
    return `<div class="season"><div class="row"><strong>Season ${n + 1}</strong>
      <label>Watched<input type="number" min="0" data-s="${n}" data-k="watched" value="${s.watched}"></label>
      <label>Total episodes<input type="number" min="0" data-s="${n}" data-k="total" value="${s.total ?? ''}"></label>
      <button type="button" class="ghost" data-s="${n}" data-k="inc">+1 episode</button></div><div class="eps">${chips}</div></div>`;
  }).join('') || '<p class="muted">No seasons yet.</p>';
  const done = S.filter(s => s.total && s.watched >= s.total).length;
  $('#sum').textContent = `${S.reduce((n, s) => n + s.watched, 0)} episodes watched · ${done} of ${S.length} seasons complete`;
}
$('#type').addEventListener('change', () => { const t = $('#type').value; if (isSeries(t) && !draft.seasons.length) draft.seasons.push(newSeason()); if (t === 'anime' && draft.seasons.length > 1) draft.seasons = flatten(draft.seasons); drawTv(); });
$('#addS').onclick = () => { draft.seasons.push(newSeason()); drawTv(); };
$('#delS').onclick = () => {
  const s = draft.seasons[draft.seasons.length - 1]; if (!s) return;
  if ((s.watched || s.favs.length) && !confirm(`Remove season ${draft.seasons.length} and its progress?`)) return;
  draft.seasons.pop(); drawTv();
};
$('#seasons').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const n = +b.dataset.s, s = draft.seasons[n];
  if (b.dataset.k === 'inc') { s.watched++; if (s.total && s.watched > s.total) s.total = s.watched; $('#cs').value = n + 1; $('#ce').value = s.watched; }
  else if (b.dataset.e) { const k = +b.dataset.e; s.favs = s.favs.includes(k) ? s.favs.filter(x => x !== k) : [...s.favs, k].sort((a, b) => a - b); }
  drawTv();
});
$('#seasons').addEventListener('change', e => {
  const t = e.target, s = draft.seasons[+t.dataset.s]; if (!s) return;
  const v = t.value === '' ? 0 : Math.max(0, Math.floor(+t.value) || 0);
  if (t.dataset.k === 'watched') s.watched = v; else s.total = v || null;
  drawTv();
});

/* Episode activity log: records when progress went up, trims it if progress is corrected downward. */
function logActivity(oldS, S, act) {
  act = act.map(a => ({ ...a }));
  S.forEach((s, n) => {
    let d = s.watched - (oldS[n] ? oldS[n].watched : 0);
    if (d > 0) act.push({ d: today(), s: n + 1, n: d });
    for (let k = act.length - 1; d < 0 && k >= 0; k--) if (act[k].s === n + 1) { const t = Math.min(-d, act[k].n); act[k].n -= t; d += t; }
  });
  return act.filter(a => a.n > 0);
}

/* save, with duplicate detection */
$('#f').addEventListener('submit', e => { e.preventDefault(); save(false); });
async function save(force) {
  const title = $('#title').value.trim(), type = $('#type').value, err = $('#err'), rv = $('#rating').value, y = $('#year').value;
  const rating = rv === '' ? null : Math.round(+rv * 10) / 10, started = $('#started').value, finished = $('#finished').value;
  if (!title) { err.textContent = 'Please enter a title.'; $('#title').focus(); return; }
  if (rating !== null && !(rating >= 0 && rating <= 10)) { err.textContent = 'Rating must be between 0 and 10.'; return; }
  if (y !== '' && !(+y >= 1888 && +y <= 2100)) { err.textContent = 'Enter a valid release year.'; return; }
  if (started && finished && finished < started) { err.textContent = 'The finish date is before the start date.'; return; }
  if (!cur && !force) {
    const d = items.find(i => i.type === type && norm(i.title) === norm(title));
    if (d) {
      const box = $('#dupe'); box.hidden = false;
      box.innerHTML = `<strong>Looks like a duplicate.</strong> “${esc(d.title)}” (${d.year || 'no year'}, ${{ movie: 'movie', tv: 'TV show', anime: 'anime' }[d.type]}) is already in your library with the same title and type.<br><button type="button" class="ghost" data-open="${d.id}">Open existing entry</button><button type="button" class="ghost" data-force>Add anyway</button>`;
      return;
    }
  }
  const S = draft.seasons;
  const rec = { id: cur ? cur.id : uid(), added: cur ? cur.added : Date.now(), title, type, year: y === '' ? null : +y, rating, status: $('#status').value, started, finished,
    note: $('#note').value.trim(), tags: [...new Set($('#tags').value.split(',').map(t => t.trim()).filter(Boolean))], poster: draft.poster, fav: draft.fav, seasons: S,
    cs: +$('#cs').value || 1, ce: +$('#ce').value || 1, activity: logActivity(cur ? (type === 'anime' && cur.seasons.length > 1 ? flatten(cur.seasons) : cur.seasons) : [], S, cur ? cur.activity : []) };
  try { await commit(rec, `${cur ? 'Saved' : 'Added'} “${title}”`); closeDlg(); }
  catch { err.textContent = 'Couldn’t save — browser storage may be full or blocked.'; }
}
$('#dupe').addEventListener('click', e => {
  const id = e.target.dataset.open;
  if (id) { $('#dlg').close(); openDlg(id); } else if (e.target.hasAttribute('data-force')) save(true);
});

/* ---------- recaps ---------- */
function recap() {
  const mo = rp.mode === 'month', pre = mo ? `${rp.y}-${String(rp.m + 1).padStart(2, '0')}` : `${rp.y}`;
  const label = mo ? new Date(rp.y, rp.m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : String(rp.y);
  const fin = items.filter(i => i.status === 'finished' && i.finished.startsWith(pre)), eps = {};
  let epn = 0;
  items.forEach(i => i.activity.forEach(a => { if (a.d.startsWith(pre)) { epn += a.n; eps[i.id] = (eps[i.id] || 0) + a.n; } }));
  const rated = fin.filter(i => i.rating != null), avg = rated.length ? (rated.reduce((n, i) => n + i.rating, 0) / rated.length).toFixed(1) : '—';
  const stat = (n, l) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`;
  $('#rLabel').textContent = label; $('#rMode').value = rp.mode;
  $('#rBody').innerHTML = !fin.length && !epn
    ? `<div class="empty"><h2>A quiet ${mo ? 'month' : 'year'}</h2><p>No finished titles or episode activity in ${esc(label)}.</p></div>`
    : `<div class="stats">${stat(fin.length, 'Titles finished')}${stat(fin.filter(i => i.type === 'movie').length, 'Movies')}${stat(fin.filter(i => i.type === 'tv').length, 'TV shows')}${stat(fin.filter(i => i.type === 'anime').length, 'Anime')}${stat(epn, 'Episodes watched')}${stat(avg, 'Avg. rating')}</div>
      ${fin.length ? `<h3>Finished</h3><div class="grid">${fin.sort((a, b) => a.finished < b.finished ? 1 : -1).map(card).join('')}</div>` : ''}
      ${epn ? `<h3>Episodes watched</h3><ul class="eplist">${Object.entries(eps).map(([id, n]) => `<li>${esc(items.find(i => i.id === id).title)} <b>${n}</b></li>`).join('')}</ul>` : ''}`;
}
function step(d) { if (rp.mode === 'month') { const t = new Date(rp.y, rp.m + d, 1); rp.y = t.getFullYear(); rp.m = t.getMonth(); } else rp.y += d; recap(); watchRv(); }
$('#rPrev').onclick = () => step(-1); $('#rNext').onclick = () => step(1);
$('#rMode').onchange = e => { rp.mode = e.target.value; recap(); watchRv(); };

/* ---------- backup / restore (local file only, nothing is uploaded) ---------- */
const toURL = b => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); });
$('#backup').onclick = async () => {
  const out = await Promise.all(items.map(async i => ({ ...i, poster: i.poster ? await toURL(i.poster) : null })));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'dungeon', v: 1, items: out })], { type: 'application/json' }));
  a.download = `dungeon-backup-${today()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Backed up ${items.length} titles`);
};
$('#restore').onclick = () => $('#restoreFile').click();
$('#restoreFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const d = JSON.parse(await f.text()); if (d.app !== 'dungeon' || !Array.isArray(d.items)) throw 0;
    if (!confirm(`Restore ${d.items.length} titles? This replaces your current library (${items.length} titles).`)) return;
    const next = await Promise.all(d.items.map(async i => ({ ...blank(), ...i, poster: i.poster ? await (await fetch(i.poster)).blob() : null })));
    await db.tx('readwrite', s => { s.clear(); next.forEach(i => s.put(i)); });
    items = next; undo.length = redo.length = 0; toast(`Restored ${next.length} titles`); render();
  } catch { toast('That file isn’t a valid Dungeon backup.'); }
};

$('#x').onclick = () => closeDlg();
$('#undoB').onclick = doUndo; $('#redoB').onclick = doRedo;
$('#recrop').onclick = () => setPoster(draft.poster);

/* ---------- favorites, anime episode counter, animated dialog close ---------- */
let favOnly = false;
const favUI = () => $('#favB').setAttribute('aria-pressed', !!draft.fav);
$('#favB').onclick = () => { draft.fav = !draft.fav; favUI(); };
$('#favF').onclick = () => { favOnly = !favOnly; $('#favF').setAttribute('aria-pressed', favOnly); render(); };
async function toggleFav(id) {
  const i = items.find(x => x.id === id);
  if (i) await commit({ ...i, fav: !i.fav }, i.fav ? `Removed “${i.title}” from My GOAT` : `Added “${i.title}” to My GOAT`);
}
const S0 = () => draft.seasons[0] || (draft.seasons[0] = newSeason());
function drawAni() {
  const on = $('#type').value === 'anime' && $('#status').value !== 'finished'; $('#ani').hidden = !on; if (!on) return;
  const s = S0(); $('#aWatched').value = s.watched; $('#aTotal').value = s.total ?? '';
  $('#aSum').textContent = s.total ? `${s.watched} of ${s.total} episodes${s.watched >= s.total ? ' — all caught up' : ''}` : `${s.watched} episodes watched`;
}
$('#aPlus').onclick = () => { const s = S0(); s.watched++; if (s.total && s.watched > s.total) s.total = s.watched; drawAni(); };
$('#aMinus').onclick = () => { const s = S0(); s.watched = Math.max(0, s.watched - 1); drawAni(); };
$('#aWatched').onchange = e => { const s = S0(); s.watched = Math.max(0, Math.floor(+e.target.value) || 0); if (s.total && s.watched > s.total) s.total = s.watched; drawAni(); };
$('#aTotal').onchange = e => { const v = Math.floor(+e.target.value); S0().total = v > 0 ? v : null; drawAni(); };
function closeDlg() {
  const d = $('#dlg'); if (!d.open) return;
  if (calm) return d.close();
  d.classList.add('closing'); d.addEventListener('animationend', () => { d.classList.remove('closing'); d.close(); }, { once: true });
}
$('#dlg').addEventListener('cancel', e => { e.preventDefault(); closeDlg(); });

/* long titles: the cut-off end fades; on hover / focus the text glides to reveal the rest */
function fitTitles() {
  document.querySelectorAll('.t').forEach(t => {
    const o = t.firstElementChild.offsetWidth - t.clientWidth;
    t.classList.toggle('cut', o > 2);
    if (o > 2) { t.style.setProperty('--shift', -(o + 4) + 'px'); t.style.setProperty('--dur', Math.max(.8, o / 55).toFixed(2) + 's'); }
  });
}
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(fitTitles, 150); });

/* ---------- hero: letter-by-letter title, parallax photo, solid header after scroll ---------- */
[...'Dungeon'].forEach((c, n) => { const s = document.createElement('span'); s.innerHTML = `<i style="--i:${n}">${c}</i>`; $('.hero-title').append(s); });
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const onScroll = () => {
  const y = scrollY, h = $('#hero').offsetHeight;
  $('.top').classList.toggle('solid', y > h * .6);
  $('.cue').classList.toggle('gone', y > 60);
  if (!calm && y < h) $('.hero-img').style.transform = `translate3d(0,${y * .28}px,0) scale(${1.04 + y / h * .08})`;
};
addEventListener('scroll', onScroll, { passive: true }); onScroll();
$('#heroAdd').onclick = () => openDlg();

/* ---------- start ---------- */
(async () => {
  try { await db.open(); items = (await db.all()).map(i => ({ ...blank(), ...i })); }
  catch { toast('Browser storage is unavailable — changes won’t be saved.'); }
  render();
})();