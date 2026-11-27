/* Fjárapp: tekur við EID frá Tru-Test SRS2i um BLE (Nordic UART) og sýnir upplýsingar úr Fjárvís. */
(() => {
  'use strict';

  // ---------- Geymsla (aðeins í þessum vafra) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('fjarapp.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('fjarapp.' + k, JSON.stringify(v)); return true; } catch { return false; } },
  };

  // ---------- Gögn ----------
  // Í tölvunni kemur data.js með gögnunum. Á netinu eru engin gögn í kóðanum; þau eru hlaðin inn úr skrá og geymd í tækinu.
  const DATA = window.FJAR_DATA || store.get('data', null) || { animals: [], updated: '', source: '' };
  const normEid = s => String(s || '').replace(/\D/g, '');
  const byEid = new Map();
  const byNum = new Map();
  for (const a of DATA.animals) {
    if (a.eid) byEid.set(normEid(a.eid), a);
    byNum.set(a.num, a);
  }
  const live = DATA.animals.filter(a => a.status === 'Lifandi');

  let alerts = store.get('alerts', {});     // { num: [ "texti", ... ] }
  let events = store.get('events', []);     // [ { ts, num, eid, type, value } ]
  let session = store.get('session', null); // { name, started, scanned: { num: ts } }

  // ---------- Hjálparföll ----------
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const p2 = n => String(n).padStart(2, '0');
  const fmtTime = ts => { const d = new Date(ts); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  const fmtDate = ts => { const d = new Date(ts); return `${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${d.getFullYear()}`; };
  const fmtDT = ts => `${fmtDate(ts).slice(0, 5)} ${fmtTime(ts)}`;
  const label = a => a ? `${a.num}${a.name ? ' ' + a.name : ''}` : '';
  if (!session) newSession(false);
  const age = a => a.year ? `${new Date().getFullYear() - Number(a.year)} ára (f. ${a.year})` : '';

  const ALLELE = { R: 'ARR (verndandi)', T: 'T137 (mögulega verndandi)', N: 'N138', C: 'C151', H: 'H154', '-': 'villigerð (engin vernd)', '?': 'óþekkt' };
  function genoInfo(g) {
    if (!g) return { cls: 'g-none', text: 'Ekki skráð' };
    const parts = g.split('').map(c => ALLELE[c] || c).join(' + ');
    let cls = 'g-other';
    if (g === 'RR') cls = 'g-rr';
    else if (g.includes('R')) cls = 'g-r';
    else if (g.includes('T')) cls = 'g-t';
    else if (/^[-?]+$/.test(g)) cls = g.includes('-') ? 'g-wild' : 'g-none';
    return { cls, text: parts };
  }

  // ---------- Flipar ----------
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  function showTab(name) {
    document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
    if (name === 'count') renderCount();
    if (name === 'alerts') renderAlerts();
    if (name === 'events') renderEvents();
  }

  // ---------- Spjald ----------
  let current = null;
  function show(a, opts = {}) {
    current = a;
    const card = $('#card');
    if (!a) {
      card.className = 'card';
      card.innerHTML = `<div class="notice bad"><strong>Óþekkt merki</strong><div class="eid">${esc(opts.eid)}</div>
        <div class="sub">Þetta EID er ekki í gögnunum úr Fjárvís (${esc(DATA.source)}).</div></div>`;
      flash(); return;
    }
    const g = genoInfo(a.geno);
    const al = alerts[a.num] || [];
    const seen = session.scanned[a.num];
    const dead = a.status && a.status !== 'Lifandi';
    const mine = events.filter(e => e.num === a.num).slice(-5).reverse();
    card.className = 'card';
    card.innerHTML = `
      ${al.length ? `<div class="alertbar">${al.map(t => `<div>⚠ ${esc(t)}</div>`).join('')}</div>` : ''}
      ${dead ? `<div class="notice bad"><strong>${esc(a.status)}</strong>${a.note ? ' – ' + esc(a.note) : ''}</div>` : ''}
      ${opts.repeat ? `<div class="notice">Þegar skönnuð í þessari talningu kl. ${fmtTime(seen)}</div>` : ''}
      <div class="idrow"><span class="num">${esc(a.num)}</span><span class="name">${esc(a.name || '(nafnlaus)')}</span></div>
      <div class="eid">${esc(a.eid || 'Ekkert örmerki')}</div>
      <div class="geno ${g.cls}"><span class="code">${esc(a.geno || '–')}</span><div><strong>Riðuarfgerð</strong><small>${esc(g.text)}</small></div></div>
      <dl class="facts">
        <div><dt>Kyn</dt><dd>${esc(a.sex || '–')}</dd></div>
        <div><dt>Aldur</dt><dd>${esc(age(a) || '–')}</dd></div>
        <div><dt>Faðir</dt><dd>${esc(a.sire || '–')}</dd></div>
        <div><dt>Móðir</dt><dd>${esc(a.dam || '–')}</dd></div>
        <div><dt>Litur</dt><dd>${esc(a.color || '–')}</dd></div>
        <div><dt>Horn</dt><dd>${esc(a.horns || '–')}</dd></div>
      </dl>
      <div class="actions">
        <button type="button" data-act="weight">Þyngd</button>
        <button type="button" data-act="score">Holdastig</button>
        <button type="button" data-act="med">Lyfjagjöf</button>
        <button type="button" data-act="note">Athugasemd</button>
        <button type="button" data-act="alert" class="secondary wide">${al.length ? 'Breyta viðvörunum' : 'Bæta við viðvörun'}</button>
      </div>
      ${mine.length ? `<div class="recent"><h4>Síðustu atburðir</h4><ul class="list">${mine.map(e => `<li><span>${esc(typeLabel(e.type))}: <strong>${esc(e.value)}</strong></span><span class="sub">${fmtDT(e.ts)}</span></li>`).join('')}</ul></div>` : ''}`;
    card.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => action(b.dataset.act)));
    if (al.length || dead) warnSignal();
    flash();
  }
  // Hljóðmerki og titringur við viðvörun (iPhone styður ekki titring úr vafra, en hljóðið virkar).
  let audio = null;
  function warnSignal() {
    try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch { /* ekki stutt */ }
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.25].forEach(t => {
        const o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(audio.destination);
        g.gain.setValueAtTime(0.25, audio.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + t + 0.18);
        o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.2);
      });
    } catch { /* ekkert hljóð */ }
  }
  function flash() { const c = $('#card'); c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash'); }

  // ---------- Skönnun ----------
  function handleEid(raw) {
    const eid = normEid(raw);
    if (eid.length < 10) return;
    const a = byEid.get(eid);
    showTab('scan');
    $('#searchResults').innerHTML = '';
    if (!a) { show(null, { eid: raw.trim() }); return; }
    const repeat = !!session.scanned[a.num];
    if (!repeat) { session.scanned[a.num] = Date.now(); store.set('session', session); }
    updateBadge();
    show(a, { repeat });
  }

  // ---------- Leit ----------
  $('#searchForm').addEventListener('submit', e => {
    e.preventDefault();
    const q = $('#searchInput').value.trim();
    if (!q) return;
    const digits = normEid(q);
    if (digits.length >= 12) { handleEid(q); return; }
    const ql = q.toLowerCase();
    const hits = DATA.animals.filter(a => a.num.includes(q) || (a.name && a.name.toLowerCase().includes(ql)) || (digits.length >= 3 && normEid(a.eid).endsWith(digits))).slice(0, 12);
    if (hits.length === 1) { $('#searchResults').innerHTML = ''; show(hits[0]); return; }
    $('#searchResults').innerHTML = hits.length
      ? hits.map(a => `<button type="button" data-num="${esc(a.num)}">${esc(label(a))} <span class="sub">${esc(a.geno || '')}</span></button>`).join('')
      : '<p class="hint">Ekkert fannst.</p>';
    $('#searchResults').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { $('#searchResults').innerHTML = ''; show(byNum.get(b.dataset.num)); }));
  });

  // ---------- Atburðir og viðvaranir ----------
  const TYPES = { weight: 'Þyngd (kg)', score: 'Holdastig', med: 'Lyfjagjöf', note: 'Athugasemd' };
  const typeLabel = t => TYPES[t] || t;

  async function action(act) {
    const a = current; if (!a) return;
    if (act === 'alert') return editAlerts(a);
    let body = '';
    if (act === 'weight') body = `<input name="v" type="number" inputmode="decimal" step="0.1" min="0" placeholder="kg" required>`;
    if (act === 'score') body = `<div class="chips">${['1', '1,5', '2', '2,5', '3', '3,5', '4', '4,5', '5'].map(s => `<button type="button" data-v="${s}">${s}</button>`).join('')}</div><input name="v" type="hidden">`;
    if (act === 'med') body = `<input name="v" placeholder="Lyf og skammtur" required>`;
    if (act === 'note') body = `<textarea name="v" rows="3" placeholder="Athugasemd" required></textarea>`;
    const v = await dialog(`${typeLabel(act)} – ${label(a)}`, body, act === 'score');
    if (v == null || v === '') return;
    events.push({ ts: Date.now(), num: a.num, eid: a.eid, type: act, value: v });
    store.set('events', events);
    show(a);
  }

  async function editAlerts(a) {
    const presets = ['Ekki setja á', 'Sónarskoða', 'Lyfjagjöf', 'Skoða júgur', 'Skoða klaufir', 'Selja'];
    const cur = new Set(alerts[a.num] || []);
    const custom = [...cur].filter(t => !presets.includes(t));
    const body = `<div class="chips">${presets.map(p => `<button type="button" class="${cur.has(p) ? 'on' : ''}" data-t="${esc(p)}">${esc(p)}</button>`).join('')}</div>
      <input name="custom" placeholder="Annað (skildu að með kommu)" value="${esc(custom.join(', '))}">`;
    const res = await dialog(`Viðvaranir – ${label(a)}`, body, 'toggle');
    if (res == null) return;
    const list = [...res.on, ...res.custom.split(',').map(s => s.trim()).filter(Boolean)];
    if (list.length) alerts[a.num] = list; else delete alerts[a.num];
    store.set('alerts', alerts);
    show(a);
  }

  function dialog(title, bodyHtml, mode) {
    return new Promise(resolve => {
      const dlg = $('#dlg');
      $('#dlgTitle').textContent = title;
      $('#dlgBody').innerHTML = bodyHtml;
      const body = $('#dlgBody');
      if (mode === true) { // holdastig: velja einn hnapp
        body.querySelectorAll('[data-v]').forEach(b => b.addEventListener('click', () => {
          body.querySelectorAll('[data-v]').forEach(x => x.classList.toggle('on', x === b));
          body.querySelector('[name=v]').value = b.dataset.v;
        }));
      }
      if (mode === 'toggle') body.querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => b.classList.toggle('on')));
      dlg.onclose = () => {
        if (dlg.returnValue !== 'ok') return resolve(null);
        if (mode === 'toggle') return resolve({ on: [...body.querySelectorAll('[data-t].on')].map(b => b.dataset.t), custom: body.querySelector('[name=custom]').value });
        resolve(body.querySelector('[name=v]').value.trim());
      };
      dlg.returnValue = '';
      dlg.showModal();
      const f = body.querySelector('input:not([type=hidden]), textarea'); if (f) f.focus();
    });
  }

  // ---------- Talning ----------
  let listMode = 'scanned';
  document.querySelectorAll('.segbtn').forEach(b => b.addEventListener('click', () => {
    listMode = b.dataset.list;
    document.querySelectorAll('.segbtn').forEach(x => x.classList.toggle('active', x === b));
    renderCount();
  }));
  $('#newSession').addEventListener('click', () => newSession(true));

  function newSession(ask) {
    if (ask && Object.keys(session.scanned).length && !confirm('Byrja nýja talningu? Núverandi talning hreinsast.')) return;
    const now = new Date();
    session = { name: `Talning ${fmtDate(now)} kl. ${fmtTime(now)}`, started: now.getTime(), scanned: {} };
    store.set('session', session);
    if (ask) { updateBadge(); renderCount(); }
  }
  function renderCount() {
    $('#sessionName').textContent = session.name;
    const scanned = Object.entries(session.scanned).sort((a, b) => b[1] - a[1]);
    const missing = live.filter(a => !session.scanned[a.num]);
    $('#statScanned').textContent = scanned.length;
    $('#statMissing').textContent = missing.length;
    $('#statTotal').textContent = live.length;
    const ul = $('#countList');
    const rows = listMode === 'scanned'
      ? scanned.map(([num, ts]) => { const a = byNum.get(num); return `<li data-num="${esc(num)}"><span>${esc(label(a))} <span class="sub">${esc(a?.geno || '')}</span></span><span class="sub">${fmtTime(ts)}</span></li>`; })
      : missing.map(a => `<li data-num="${esc(a.num)}"><span>${esc(label(a))}</span><span class="sub">${esc(a.eid ? '' : 'ekkert örmerki')}</span></li>`);
    ul.innerHTML = rows.join('') || `<li class="empty">${listMode === 'scanned' ? 'Engin kind skönnuð enn' : 'Allar komnar!'}</li>`;
    ul.querySelectorAll('li[data-num]').forEach(li => li.addEventListener('click', () => { show(byNum.get(li.dataset.num)); showTab('scan'); }));
  }
  function updateBadge() { $('#countBadge').textContent = Object.keys(session.scanned).length; }

  // ---------- Listar ----------
  function renderAlerts() {
    const entries = Object.entries(alerts);
    $('#alertList').innerHTML = entries.length
      ? entries.map(([num, list]) => `<li data-num="${esc(num)}"><span>${esc(label(byNum.get(num)))}<div class="sub">${list.map(esc).join(' · ')}</div></span><span>›</span></li>`).join('')
      : '<li class="empty">Engar viðvaranir</li>';
    $('#alertList').querySelectorAll('li[data-num]').forEach(li => li.addEventListener('click', () => { show(byNum.get(li.dataset.num)); showTab('scan'); }));
  }
  function renderEvents() {
    const list = events.slice().reverse();
    $('#eventList').innerHTML = list.length
      ? list.map((e, i) => `<li><span>${esc(label(byNum.get(e.num)) || e.num)}<div class="sub">${esc(typeLabel(e.type))}: ${esc(e.value)}</div></span>
          <span class="sub">${fmtDT(e.ts)} <button type="button" class="secondary" data-del="${events.length - 1 - i}">Eyða</button></span></li>`).join('')
      : '<li class="empty">Engir atburðir skráðir</li>';
    $('#eventList').querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
      if (!confirm('Eyða þessum atburði?')) return;
      events.splice(Number(b.dataset.del), 1); store.set('events', events); renderEvents();
    }));
  }
  $('#exportEvents').addEventListener('click', () => {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['Tími;Fjárvísnúmer;Nafn;EID;Tegund;Gildi'];
    for (const e of events) {
      const a = byNum.get(e.num) || {};
      lines.push([`${fmtDate(e.ts)} ${fmtTime(e.ts)}`, e.num, a.name, e.eid, typeLabel(e.type), e.value].map(q).join(';'));
    }
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `atburdir_${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  });

  // ---------- Bluetooth (Nordic UART) ----------
  const NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
  let device = null, rxBuf = '';
  const decoder = new TextDecoder();

  function setBt(state, text) {
    $('#btDot').className = 'dot' + (state === 'on' ? ' on' : state === 'busy' ? ' busy' : '');
    $('#btLabel').textContent = text;
  }
  $('#btConnect').addEventListener('click', async () => {
    if (device && device.gatt.connected) { device.gatt.disconnect(); return; }
    if (!navigator.bluetooth) {
      alert('Þessi vafri styður ekki Bluetooth.\n\nÁ iPhone: opnaðu appið í vafranum „Bluefy“ (ókeypis í App Store).\nÁ tölvu: notaðu Chrome eða Edge.');
      return;
    }
    try {
      setBt('busy', 'Leita…');
      device = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'SRS2' }, { namePrefix: 'XRS2' }, { services: [NUS] }], optionalServices: [NUS] });
      device.addEventListener('gattserverdisconnected', () => setBt('off', 'Tengja staf'));
      await connect();
    } catch (err) {
      setBt('off', 'Tengja staf');
      if (err && err.name !== 'NotFoundError') alert('Tókst ekki að tengjast: ' + err.message);
    }
  });
  async function connect() {
    setBt('busy', 'Tengist…');
    const server = await device.gatt.connect();
    const svc = await server.getPrimaryService(NUS);
    const tx = await svc.getCharacteristic(NUS_TX);
    tx.addEventListener('characteristicvaluechanged', ev => {
      rxBuf += decoder.decode(ev.target.value, { stream: true });
      let i;
      while ((i = rxBuf.search(/[\r\n]/)) >= 0) {
        const line = rxBuf.slice(0, i); rxBuf = rxBuf.slice(i + 1);
        if (line.trim()) handleEid(line);
      }
    });
    await tx.startNotifications();
    setBt('on', device.name || 'Tengt');
  }

  // ---------- Innlestur gagna ----------
  const fileInput = document.createElement('input');
  fileInput.type = 'file'; fileInput.accept = '.json,application/json';
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files[0]; if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      if (!Array.isArray(obj.animals) || !obj.animals.length) throw new Error('Engir gripir í skránni');
      if (!store.set('data', obj)) throw new Error('Tókst ekki að vista í tækinu');
      alert(`Hlóð inn ${obj.animals.length} gripum (${obj.source}, ${obj.updated}).`);
      location.reload();
    } catch (err) { alert('Gat ekki lesið skrána: ' + err.message); }
    fileInput.value = '';
  });

  // ---------- Ræsing ----------
  const foot = $('#foot');
  const fromFile = !window.FJAR_DATA;
  foot.innerHTML = DATA.animals.length
    ? `Gögn: ${esc(DATA.source)} (${esc(DATA.updated)}) · ${live.length} lifandi gripir · Viðvaranir og atburðir geymast aðeins í þessu tæki.`
      + (fromFile ? ' <button type="button" class="secondary" id="loadData">Uppfæra gögn</button>' : '')
    : '';
  if (!DATA.animals.length) {
    $('#card').className = 'card empty';
    $('#card').innerHTML = `<p><strong>Engin gögn um hjörðina í þessu tæki.</strong></p>
      <p class="hint">Hladdu inn skránni <code>fjarapp-gogn.json</code> (t.d. úr OneDrive). Gögnin geymast aðeins í þessu tæki.</p>
      <button type="button" id="loadData">Hlaða inn gögnum</button>`;
  }
  const lb = document.getElementById('loadData'); if (lb) lb.addEventListener('click', () => fileInput.click());
  updateBadge();
  window.fjarapp = { handleEid }; // til prófunar
})();
