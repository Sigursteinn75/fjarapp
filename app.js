/* Forysta (áður Fjárapp): tekur við EID frá Tru-Test SRS2i um BLE (Nordic UART) og sýnir upplýsingar úr Fjárvís.
   Gögn: sameiginlegur gagnagrunnur í Supabase þegar notandi er innskráður; annars aðeins í þessu tæki. */
(() => {
  'use strict';

  // ---------- Stillingar ----------
  // Publishable-lykillinn er opinber að eðlisfari; öryggisreglur (RLS) í gagnagrunninum verja gögnin.
  const SB_URL = 'https://qcvqtqwywtourelrkjgz.supabase.co';
  const SB_KEY = 'sb_publishable_k8LPuvdb6fYFH2FutsmWIQ_eCH9coRC';

  // ---------- Geymsla í tækinu ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('fjarapp.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('fjarapp.' + k, JSON.stringify(v)); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem('fjarapp.' + k); } catch { /* */ } },
  };
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));

  // ---------- Hjálparföll ----------
  const $ = s => document.querySelector(s);
  const on = (s, ev, fn) => { const el = document.querySelector(s); if (el) el.addEventListener(ev, fn); else console.warn('Vantar ' + s); };
  const APP_VERSION = '2026-12-15a';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const p2 = n => String(n).padStart(2, '0');
  const fmtTime = ts => { const d = new Date(ts); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  const fmtDate = ts => { const d = new Date(ts); return `${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${d.getFullYear()}`; };
  const fmtDT = ts => `${fmtDate(ts).slice(0, 5)} ${fmtTime(ts)}`;
  const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
  const fmtIsDate = s => s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '';
  const normEid = s => String(s || '').replace(/\D/g, '');
  const label = a => a ? `${a.num}${a.name ? ' ' + a.name : ''}` : '';
  // Appelsínugula merkið sýnir síðasta staf fæðingarárs + þriggja stafa númerið: 21-363 → 1363
  const vidOf = num => /^\d\d-\d\d\d$/.test(num || '') ? num[1] + num.slice(3) : '';
  // Tímabil = sauðburðarár: fang frá 1. júlí tilheyrir sauðburði næsta vors. Fang og fósturtalning gilda aðeins innan síns tímabils,
  // svo ær teljast ekki „fengnar“ af hrút síðasta árs þegar nýr fengitími byrjar.
  const seasonOf = t => { const d = new Date(typeof t === 'string' && t.length === 10 ? t + 'T12:00' : t); return d.getMonth() >= 6 ? d.getFullYear() + 1 : d.getFullYear(); };
  const curSeason = () => seasonOf(Date.now());
  // Atburðir sem eru innri bókhald appsins og eiga ekki að sjást í listum: ásetningarval og merkingar á sóttum Fjárvís-skrám.
  const HIDDEN_EVENTS = new Set(['aset', 'fjx']);
  // EUROP-gerð og fituflokkur í Fjárvís eru tölur á kvarðanum 2,5,8,11,14 (P/O/R/U/E og 1–5). Meðaltal → bókstafur með +/−.
  const scaleLabel = (v, labels) => { if (v == null || isNaN(v)) return '–'; const i = Math.max(0, Math.min(4, Math.round((v - 2) / 3))); const d = v - (2 + 3 * i); return labels[i] + (d > 0.5 ? '+' : d < -0.5 ? '−' : ''); };
  const gerdTxt = v => scaleLabel(v, ['P', 'O', 'R', 'U', 'E']);
  const fitaTxt = v => scaleLabel(v, ['1', '2', '3', '4', '5']);
  const avgOf = (l, k) => { const v = l.map(x => x[k]).filter(x => x != null && !isNaN(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const kgTxt = v => v == null ? '–' : v.toFixed(1).replace('.', ',');
  const pct1 = v => v.toFixed(1).replace('.', ',') + '%';
  // Lambadauði hjarðar eftir árum: { ár: { dead, tot } } (tot = líflömb fædd á búinu + sláturlömb + dauð lömb)
  function herdLambYears() {
    const Y = {}; const g = y => (Y[y] = Y[y] || { dead: 0, tot: 0 });
    for (const d of lambDeaths) if (d.ar) { g(d.ar).dead++; g(d.ar).tot++; }
    for (const s of slaughter) if (s.tegund === 'lamb') g(s.ar).tot++;
    for (const a of DATA.animals) if (/^\d\d-\d\d\d$/.test(a.num) && (a.status === 'Lifandi' || a.status === 'Dautt') && (!a.farm || a.farm.split('/')[0] === HOME_FARM) && Number(a.year)) g(Number(a.year)).tot++;
    return Y;
  }
  // Afkvæmatölur hrúts (eða ær): líflömb, sláturlömb og dauð lömb undan grip
  function offspringStats(num, key /* 'fadir' | 'modir' */) {
    const sdKey = key === 'modir' ? 'dam' : 'sire';
    const sl = slaughter.filter(s => s.tegund === 'lamb' && numOf(s[key]) === num);
    const dead = lambDeaths.filter(d => numOf(d[key]) === num);
    const kept = DATA.animals.filter(x => /^\d\d-\d\d\d$/.test(x.num) && numOf(x[sdKey]) === num && x.status !== OTHER_FARM);
    const tot = sl.length + dead.length + kept.length;
    return { sl, dead, kept, tot, deadPct: tot ? dead.length / tot * 100 : null, kg: avgOf(sl.filter(s => s.kg != null), 'kg'), gerd: avgOf(sl, 'gerd') };
  }
  const OTHER_FARM = 'Annað bú';   // forfeður frá öðrum búum / sæðingastöðvum (úr ættartrjám Fjárvís)
  const NOT_DEAD = ['Lifandi', 'Lamb', 'Sæðingarhrútur', OTHER_FARM];
  // Aldur fjár er talinn í vetrum, ekki árum (n = ár − fæðingarár): 0 = á fyrsta vetri, 1 = veturgömul/veturgamall, annars „n vetra“.
  const vetra = (n, sex) => n <= 0 ? 'á fyrsta vetri'
    : n === 1 ? (sex === 'Ær' ? 'veturgömul' : sex === 'Hrútur' || sex === 'Sauður' ? 'veturgamall' : 'veturgamalt')
    : `${n} vetra`;
  const age = a => a.isLamb && a.birth
    ? (d => `${d} ${d === 1 ? 'dags' : 'daga'} (f. ${fmtIsDate(a.birth)})`)(Math.max(0, Math.round((Date.now() - new Date(a.birth + 'T12:00')) / 864e5)))
    : a.year && a.died ? `${vetra(Number(a.died.slice(0, 4)) - Number(a.year), a.sex)} við dauða (f. ${a.year})`
    : a.year ? `${vetra(new Date().getFullYear() - Number(a.year), a.sex)} (f. ${a.year})` : '';
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  // Villuvörn: villa í einum skjá (t.d. vegna óvæntrar gagnalínu) má ekki stöðva appið. Hún er sýnd efst svo hægt sé að segja frá henni.
  function reportError(where, err) {
    console.error(where, err);
    let b = $('#errbar');
    if (!b) { b = document.createElement('div'); b.id = 'errbar'; b.className = 'errbar'; document.querySelector('main').prepend(b); }
    b.innerHTML = `<span><strong>Villa í appinu</strong> – ${esc(where)}: ${esc((err && err.message) || err)} <small>(útgáfa ${APP_VERSION})</small></span><button type="button" aria-label="Loka">✕</button>`;
    b.querySelector('button').onclick = () => b.remove();
  }
  const safely = (where, fn) => { try { return fn(); } catch (err) { reportError(where, err); } };
  window.addEventListener('error', e => { if (e.error) reportError('Óvænt villa', e.error); });
  window.addEventListener('unhandledrejection', e => { const m = String((e.reason && (e.reason.name + ' ' + e.reason.message)) || e.reason); if (!/abort|fetch|network|load failed|lock/i.test(m)) reportError('Óvænt villa', e.reason); });

  const ALLELE = { R: 'ARR (verndandi)', T: 'T137 (mögulega verndandi)', N: 'N138', C: 'C151', H: 'H154', V: 'V136 (áhættuarfgerð)', '-': 'villigerð (engin vernd)', '?': 'óþekkt' };
  function genoInfo(g) {
    if (!g) return { cls: 'g-none', text: 'Ekki skráð' };
    const parts = g.split('').map(c => ALLELE[c] || c).join(' + ');
    let cls = 'g-other';
    if (g.includes('V')) cls = 'g-bad';
    else if (g === 'RR') cls = 'g-rr';
    else if (g.includes('R')) cls = 'g-r';
    else if (g.includes('T')) cls = 'g-t';
    else if (/^[-?]+$/.test(g)) cls = g.includes('-') ? 'g-wild' : 'g-none';
    return { cls, text: parts };
  }

  // ---------- Ástand ----------
  let mode = 'local';      // 'local' (aðeins þetta tæki) eða 'cloud' (sameiginlegur gagnagrunnur)
  let userEmail = '';
  let DATA = { animals: [], source: '', updated: '' };
  let alerts = {};         // { num: [ "texti", ... ] }
  let events = [];         // [ { id, ts, num, eid, type, value, by } ]
  let births = [];         // [ { id, ts, dam, damNum, sire, date, note, lambs: [ { sex, num, eid, note } ] } ]
  let session = null;      // { id, name, started, scanned: { num: ts } }
  let matings = [];        // [ { id, ts, ewe, ram, date, method, note, by } ]  (fang)
  let aiRams = [];         // sæðingarhrútar: [ { num, name, group, region, geno, prp, isNew } ]
  let aiAnimals = [];      // sömu hrútar á sama formi og gripir (til leitar, fangs og útreikninga)
  let slaughter = [];      // sláturgögn úr Fjárvís (tafla slatrun): [ { ar, tegund, gripur, kyn, fadir, modir, date, kg, gerd, fita } ]
  let lambDeaths = [];     // lömb sem drápust / vantar (tafla lamba_afdrif): [ { ar, gripur, fadir, modir, date, afdrif } ]
  // Kynbótamat (BLUP) úr Fjárvís (tafla kynbotamat). Valnúmer endurtaka sig milli búa, svo parað er fyrst eftir
  // Fjárvís-auðkenni (gripir.fjarvis_id = GRIPUR_NUMER), síðan eftir valnúmeri innan búsins, síðast í hrútalistanum.
  const BL = { byId: new Map(), farm: new Map(), rams: new Map(), updated: '' };
  // Heimabúið er lesið úr gögnunum en ekki skrifað í kóðann (kóðinn er opinber): nafnið er búið sem flestir lifandi gripir eru á
  // (seinni hluti „fæðingarbú/núverandi bú“), búsnúmerið kemur úr kynbótamatsfærslum búsins. Síðustu gildi geymd í tækinu.
  let HOME_FARM = store.get('homeFarm', ''), HOME_FARM_ID = store.get('homeFarmId', '');
  function deriveHome() {
    const top = l => { const m = new Map(); let best = '', n = 0; for (const x of l) { if (!x) continue; const c = (m.get(x) || 0) + 1; m.set(x, c); if (c > n) { n = c; best = x; } } return best; };
    const name = top(live.map(a => (a.farm || '').split('/').pop().trim()));
    const id = (/^\d+/.exec(top([...BL.farm.values()].map(r => r.stadsetning || ''))) || [''])[0];
    if (name && name !== HOME_FARM) { HOME_FARM = name; store.set('homeFarm', name); }
    if (id && id !== HOME_FARM_ID) { HOME_FARM_ID = id; store.set('homeFarmId', id); }
  }
  const ramBlup = (num, a) => { const l = BL.rams.get(num); if (!l) return null; if (l.length === 1) return l[0];
    return (a && a.farm && l.find(r => (r.stadsetning || '').includes(a.farm))) || l.find(r => /Sæðinga/.test(r.hrutur_tegund || '')) || l[0]; };
  function blupOf(a) {
    if (!a || !a.num) return null;
    const f = a.fid && BL.byId.get(Number(a.fid)); if (f) return f;
    if (a.status === OTHER_FARM || a.status === 'Sæðingarhrútur') return ramBlup(a.num, a);
    if (BL.farm.has(a.num)) return BL.farm.get(a.num);
    const r = ramBlup(a.num, a); return r && HOME_FARM_ID && (r.stadsetning || '').includes(HOME_FARM_ID) ? r : null;
  }
  // Riðuflokkar landsáætlunar: V = R171, MV = T137/C151/H154, VRQ = V136 (áhætta), x = annað. Arfgerðargreining (tafla arfgerdir) gengur fyrir flöggum gripalistans.
  const ARF = { byId: new Map(), byNum: new Map() };
  // Riðuáætlun og tilbúnar viðvaranir – sjálfgefin gildi; lesin úr SQL-töflunni vallistar ef hún er til (applyVallistar)
  let RIDU_HOLF = '';   // heiti varnarhólfsins – úr vallistum (flokkur ridu_holf), ekki skrifað í kóðann
  let RIDU_AER = { 2026: 25, 2027: 37, 2028: 50, 2029: 63, 2030: 77, 2031: 90 };
  let RIDU_HRUT = [{ y: 2026, pct: 25, rest: ['V', 'MV', 'MVMV'], restTxt: 'V/x eða MV/x' }, { y: 2027, pct: 50, rest: ['V', 'MV', 'MVMV'], restTxt: 'V/x eða MV/x' },
    { y: 2028, pct: 75, rest: ['MVMV'], restTxt: 'MV/MV' }];
  const ramTarget = y => { const t = RIDU_HRUT.filter(x => x.y <= y).sort((a, b) => b.y - a.y)[0]; return t ? { pct: t.pct, rest: t.rest, restTxt: t.restTxt } : null; };
  const eweTarget = y => { let v = 0; for (const k of Object.keys(RIDU_AER).map(Number).sort((a, b) => a - b)) if (k <= y) v = RIDU_AER[k]; return v; };
  let ALERT_PRESETS = ['Ekki setja á', 'Sónarskoða', 'Lyfjagjöf', 'Skoða júgur', 'Skoða klaufir', 'Selja'];
  const alFlag = f => f === 7 ? 'V' : [3, 5, 6, 8, 9].includes(f) ? 'MV' : f === 2 ? 'VRQ' : f === 1 || f === 4 ? 'x' : null;
  const alGeno = c => c === 'R' ? 'V' : c === 'T' || c === 'C' || c === 'H' ? 'MV' : c === 'V' ? 'VRQ' : c === '-' || c === 'N' ? 'x' : null;
  function riduCat(a) {
    const d = (a.fid && ARF.byId.get(Number(a.fid))) || ARF.byNum.get(a.num);
    const al = d ? [alFlag(d.flag1), alFlag(d.flag2)] : String(a.geno || '??').padEnd(2, '?').slice(0, 2).split('').map(alGeno);
    const full = !al.includes(null);
    if (al.includes('VRQ')) return { bin: 'risk', full };
    const nV = al.filter(x => x === 'V').length, nM = al.filter(x => x === 'MV').length;
    const bin = !al.some(Boolean) ? 'empty' : nV === 2 ? 'VV' : nV && nM ? 'VMV' : nV ? 'V' : nM === 2 ? 'MVMV' : nM ? 'MV' : 'x';
    return { bin, full };
  }
  const RIDU_BINS = [['VV', 'V/V', '#0f6e56'], ['VMV', 'V/MV', '#1d9e75'], ['V', 'V/x', '#5dcaa5'], ['MVMV', 'MV/MV', '#378add'], ['MV', 'MV/x', '#85b7eb'], ['x', 'x/x', '#ef9f27'], ['risk', 'VRQ', '#e24b4a'], ['empty', 'ógreind', '#c9c7bd']];
  const blCls = v => v == null ? '' : v >= 110 ? 'b3' : v >= 105 ? 'b2' : v >= 95 ? 'b1' : 'b0';
  const fmtB = v => v == null ? '–' : String(Math.round(v));
  let photos = new Map(), photosOk = false;   // myndir af gripum: num -> [ { id, slod, tekin, by } ] (nýjasta fyrst)
  let colorList = [], hornList = [];   // vallistar úr töflum litir og hornalag: [ { heiti, kodi, rodun } ]
  const traitVal = r => r.kodi != null ? `${r.kodi} ${r.heiti}` : r.heiti;
  const byEid = new Map(), byNum = new Map();
  const lambByEid = new Map();   // örmerki -> lamb skráð í appinu (tengir ásettan grip við lambsskráninguna sína)
  let live = [];

  function rebuildIndex() {
    byEid.clear(); byNum.clear(); lambByEid.clear();
    // Dauðir gripir geta borið sama örmerki og lifandi (endurnýtt merki) – lifandi gripur gengur fyrir.
    for (const a of DATA.animals) {
      const k = normEid(a.eid);
      if (k && (a.status === 'Lifandi' || !byEid.has(k))) byEid.set(k, a);
      if (a.status === 'Lifandi' || !byNum.has(a.num)) byNum.set(a.num, a);
    }
    for (const b of births) b.lambs.forEach((l, i) => {
      const a = { isLamb: true, birthId: b.id, eid: l.eid || '', num: l.num || `L-${b.id}-${i + 1}`, name: l.num ? '' : `(lamb ${i + 1})`,
        year: b.date ? b.date.slice(0, 4) : '', sex: l.sex === 'H' ? 'Hrútlamb' : 'Gimbur', dam: b.dam, sire: b.sire || '',
        color: '', horns: '', status: 'Lamb', geno: '', birth: b.date, lambNote: l.note || '' };
      byNum.set(a.num, a);
      // Lifandi gripur úr Fjárvís með sama örmerki gengur fyrir: lambið er þá orðið ásettur gripur og skönnun á að sýna hann.
      const k = normEid(a.eid);
      if (k) { lambByEid.set(k, a); const cur = byEid.get(k); if (!cur || cur.status !== 'Lifandi') byEid.set(k, a); }
    });
    // Sæðingarhrútar úr hrútaskrá. Ef hrúturinn er líka til sem forfaðir af öðru búi (úr ættartrjám Fjárvís) fær hann foreldra þaðan.
    aiAnimals = aiRams.filter(r => !byNum.has(r.num) || byNum.get(r.num).status === OTHER_FARM).map(r => {
      const base = byNum.get(r.num) || {};
      return { eid: '', num: r.num, name: r.name, year: '20' + r.num.slice(0, 2), sex: 'Hrútur',
        sire: base.sire || '', dam: base.dam || '', color: base.color || '', horns: r.group || '', status: 'Sæðingarhrútur', geno: r.geno || base.geno || '', prp: r.prp || '',
        farm: base.farm || '', note: `${r.region || ''}${r.isNew ? ' · nýr' : ''}` };
    });
    for (const a of aiAnimals) byNum.set(a.num, a);
    live = DATA.animals.filter(a => a.status === 'Lifandi');
    deriveHome();
  }
  const newSessionObj = () => { const now = new Date(); return { id: uid(), name: `Talning ${fmtDate(now)} kl. ${fmtTime(now)}`, started: now.getTime(), scanned: {} }; };

  // Staðbundinn hamur: allt í localStorage eins og áður.
  function loadLocal() {
    mode = 'local';
    DATA = window.FJAR_DATA || store.get('data', null) || { animals: [], source: '', updated: '' };
    alerts = store.get('alerts', {});
    events = store.get('events', []).map(e => e.id ? e : { ...e, id: uid() });
    births = store.get('births', []);
    matings = store.get('matings', []);
    aiRams = DATA.ai || [];
    DATA.animals = DATA.animals.filter(a => a.status !== 'Sæðingarhrútur'); // eldri gagnaskrár höfðu þá með gripum
    session = store.get('session', null) || newSessionObj();
    if (!session.id) session.id = uid();
    rebuildIndex();
  }
  function saveLocal() {
    if (mode !== 'local') return;
    store.set('alerts', alerts); store.set('events', events); store.set('births', births); store.set('session', session); store.set('matings', matings);
  }

  // ---------- Supabase ----------
  const sb = window.supabase ? window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true } }) : null;
  let outbox = store.get('outbox', []);
  let flushing = false, flushTimer = null, flushDelay = 0;
  let sendKind = '', loadErr = '';   // síðasta villa við sendingu ('net' | 'auth') og við að sækja gögn

  function setSync(state, text, short) {
    const el = $('#syncStatus'); if (el) { el.className = 'sync ' + state; el.textContent = text; }
    const h = $('#heroSync'); if (h) h.textContent = short || text;
  }
  // Skráningar sem grunnurinn hafnaði (lagast ekki við endurtekningu): geymdar til hliðar og sýndar undir „Samstilling“.
  const failedOps = () => store.get('outbox_villur', []);
  function syncStatus() {
    if (mode !== 'cloud') return;
    const n = outbox.length, bad = failedOps().length;
    if (flushing) return setSync('busy', `Sendi ${n}…`);
    if (n) return setSync('warn', `${n} bíða${sendKind === 'auth' ? ' – innskráning óvirk' : !navigator.onLine ? ' sambands' : sendKind === 'net' ? ' – næ ekki í grunninn' : ''}`, `${n} bíða`);
    if (bad) return setSync('warn', `⚠ ${bad} tókst ekki að senda`, `⚠ ${bad} ósendar`);
    if (loadErr) return setSync('warn', loadErr, 'Ótengt');
    setSync('ok', 'Samstillt');
  }
  function enqueue(op) { outbox.push(op); store.set('outbox', outbox); flush(); }

  // Svör grunnsins. Endursending sömu færslu (sama client_id) má rekast á „duplicate key“ – þá er hún þegar komin (idem).
  // Annars staðar er „duplicate key“ raunveruleg villa (t.d. örmerki á tveimur gripum) og má ekki gleypast (strict).
  const isDup = e => /duplicate key|23505/.test(String(e && e.message) + (e && e.code));
  const strict = r => { if (r.error) throw r.error; return r; };
  const idem = r => { if (r.error && !isDup(r.error)) throw r.error; return r; };

  async function runOp(op) {
    const p = op.p;
    switch (op.k) {
      case 'event.add': return idem(await sb.from('atburdir').insert(p));
      case 'event.del': return strict(await sb.from('atburdir').update({ eytt: true }).eq('client_id', p.client_id));
      case 'alerts.set':
        strict(await sb.from('vidvaranir').update({ eytt: true }).eq('num', p.num).eq('eytt', false));
        if (p.list.length) strict(await sb.from('vidvaranir').insert(p.list.map(t => ({ num: p.num, texti: t }))));
        return;
      case 'birth.add': {
        const { lambs, ...b } = p;
        idem(await sb.from('burdur').insert(b));
        const r = strict(await sb.from('burdur').select('id').eq('client_id', b.client_id).single());
        // Aðeins lömb sem vantar eru send (endursending eftir rof má ekki tvískrá og ekki sleppa lambi)
        const have = strict(await sb.from('lomb').select('nr').eq('burdur_id', r.data.id));
        const haveNr = new Set(have.data.map(x => x.nr));
        const rows = lambs.filter(l => !haveNr.has(l.nr)).map(l => ({ ...l, burdur_id: r.data.id }));
        if (!rows.length) return;
        // Örmerki eru einkvæm í grunninum. Merki sem situr eftir á lambi í EYDDUM burði er losað, annars væri nýju lömbunum hafnað
        // (burði eytt og hann skráður aftur með sama merki).
        const eids = rows.map(l => l.eid).filter(Boolean);
        if (eids.length) {
          const old = strict(await sb.from('lomb').select('id,burdur_id').in('eid', eids)).data;
          if (old.length) {
            const gone = strict(await sb.from('burdur').select('id').eq('eytt', true).in('id', [...new Set(old.map(x => x.burdur_id))])).data.map(x => x.id);
            const free = old.filter(x => gone.includes(x.burdur_id)).map(x => x.id);
            if (free.length) strict(await sb.from('lomb').update({ eid: null }).in('id', free));
          }
        }
        const ins = await sb.from('lomb').insert(rows);
        if (!ins.error) return;
        if (!isDup(ins.error)) throw ins.error;
        // Merkið er á lambi í öðrum gildum burði: lömbin eru vistuð samt og merkið sett í athugasemd, svo ekkert lamb tapist.
        for (const row of rows) {
          const one = await sb.from('lomb').insert(row);
          if (!one.error) continue;
          if (!isDup(one.error) || !row.eid) throw one.error;
          strict(await sb.from('lomb').insert({ ...row, eid: null, athugasemd: [row.athugasemd, `Örmerki ${row.eid} var þegar á öðru lambi`].filter(Boolean).join(' · ') }));
        }
        return;
      }
      case 'birth.del': return strict(await sb.from('burdur').update({ eytt: true }).eq('client_id', p.client_id));
      case 'fang.add': return idem(await sb.from('fang').insert(p));
      case 'fang.del': return strict(await sb.from('fang').update({ eytt: true }).eq('client_id', p.client_id));
      case 'session.new':
        strict(await sb.from('talningar').update({ lokid: true }).eq('lokid', false).neq('id', p.id));   // ekki loka sjálfri sér við endursendingu
        return idem(await sb.from('talningar').insert(p));
      case 'scan.add': return strict(await sb.from('talning_skannar').upsert(p, { onConflict: 'talning_id,num', ignoreDuplicates: true }));
      case 'ai.upsert':
        return strict(await sb.from('saedingarhrutar').upsert(p.rows, { onConflict: 'num' }));
      case 'gripir.patch':
        { const { num, ...f } = p; return strict(await sb.from('gripir').update(f).eq('num', num)); }
      case 'gripir.upsert': {
        // Reitir sem hefur verið breytt í appinu (handbreytt) halda gildinu sínu þegar gögn eru uppfærð úr Fjárvís.
        const keep = new Map();
        const hr = await sb.from('gripir').select('*').neq('handbreytt', '{}');
        if (!hr.error) for (const x of hr.data) keep.set(x.num, x);
        const rows = p.rows.map(r => { const k = keep.get(r.num); if (!k) return r; const c = { ...r }; for (const f of k.handbreytt || []) if (f in k) c[f] = k[f]; return c; });
        // Örmerki sem hefur flust á annan grip er fyrst losað af þeim gamla (örmerki eru einkvæm; annars væri heilum bút hafnað).
        const want = new Map(); for (const r of rows) if (r.eid) want.set(normEid(r.eid), r.num);
        const moved = [];
        for (let i = 0; ; i += 1000) {
          const g = strict(await sb.from('gripir').select('num,eid').not('eid', 'is', null).order('num').range(i, i + 999)).data;
          for (const x of g) { const w = want.get(normEid(x.eid)); if (w && w !== x.num) moved.push(x.num); }
          if (g.length < 1000) break;
        }
        for (let i = 0; i < moved.length; i += 200) strict(await sb.from('gripir').update({ eid: null }).in('num', moved.slice(i, i + 200)));
        for (let i = 0; i < rows.length; i += 500) strict(await sb.from('gripir').upsert(rows.slice(i, i + 500), { onConflict: 'num' }));
        return;
      }
    }
  }
  // Flokkun villna við sendingu:
  //   'net'  = ekkert samband eða óþekkt villa (t.d. tímamörk, 5xx) → reynt aftur síðar, ekkert tekið úr biðröðinni
  //   'auth' = innskráning/heimild virkar ekki (t.d. útrunnin innskráning sem náði ekki að endurnýjast) → reynt aftur, engu hent
  //   'data' = grunnurinn hafnar færslunni sjálfri (lagast ekki við endurtekningu) → sett til hliðar og sýnt notanda
  const errTxt = err => String((err && (err.message || err.error_description)) || err || 'óþekkt villa');
  function errKind(err) {
    const code = String((err && err.code) || ''), msg = errTxt(err);
    if (!navigator.onLine) return 'net';
    if (code === '42501' || /^PGRST3/.test(code) || /jwt|permission denied|not authorized|unauthorized/i.test(msg)) return 'auth';
    if (/^(22|23|42)/.test(code) || /^PGRST[12]/.test(code)) return 'data';
    return 'net';
  }
  function setAside(op, err) {
    const big = op.k === 'gripir.upsert' || op.k === 'ai.upsert';   // heilar gripaskrár eru ekki geymdar – skránni er hlaðið inn aftur
    const bad = failedOps();
    bad.push({ op: big ? { k: op.k, p: { n: ((op.p || {}).rows || []).length } } : op, err: errTxt(err), ts: Date.now(), big });
    store.set('outbox_villur', bad);
  }
  // Einn tímamælir í einu: næsta tilraun er annaðhvort strax (200 ms) eða eftir vaxandi bið þegar sending mistekst.
  function flushSoon(ms) { clearTimeout(flushTimer); flushTimer = setTimeout(() => { flushTimer = null; flush(); }, ms); }
  async function flush() {
    if (flushing || mode !== 'cloud') return;
    clearTimeout(flushTimer); flushTimer = null;
    if (!outbox.length) { sendKind = ''; return syncStatus(); }
    flushing = true; syncStatus();
    let wait = 200, aside = false;
    try {
      while (outbox.length) {
        await runOp(outbox[0]);
        outbox.shift(); store.set('outbox', outbox); flushDelay = 0; sendKind = '';
      }
    } catch (err) {
      console.warn('Samstilling mistókst', err);
      const kind = errKind(err);
      if (kind === 'data') {
        // Grunnurinn hafnar þessari færslu: hún er sett til hliðar (sést undir „Samstilling“) svo biðröðin stíflist ekki.
        setAside(outbox.shift(), err); store.set('outbox', outbox); aside = true;
      } else {
        // Ekkert tekið úr biðröðinni. Beðið 2, 4, 8 … mest 60 sekúndur á milli tilrauna.
        sendKind = kind; flushDelay = Math.min(60000, flushDelay ? flushDelay * 2 : 2000); wait = flushDelay;
        if (kind === 'auth' && navigator.onLine) Promise.resolve(sb.auth.refreshSession()).catch(() => {});
      }
    } finally { flushing = false; }
    syncStatus();
    if (aside) { toast('Skráning komst ekki í grunninn – sjá „Samstilling“ neðst á síðunni'); if (activeTab === 'home') safely('Forsíða', renderHome); }
    if (outbox.length) flushSoon(wait);
  }
  window.addEventListener('online', () => { flushDelay = 0; flush(); if (mode === 'cloud') reloadCloud(); });

  const fromRow = r => ({ eid: r.eid || '', num: r.num, name: r.nafn || '', year: r.faedingarar || '', sex: r.kyn || '', sire: r.fadir || '',
    dam: r.modir || '', color: r.litur || '', horns: r.horn || '', status: r.stada || '', geno: r.arfgerd || '', note: r.athugasemd || '',
    farm: r.bu || '', fid: r.fjarvis_id || '', afdrif: r.afdrif || '', died: r.danardagur || '', edited: r.handbreytt || [],
    flagErr: r.flag_villa || '' });   // FLAG_VILLA úr Fjárvís (t.d. „Greiningum gripsins ber ekki saman“) – aðeins lesið, toRow skrifar það aldrei
  const toRow = a => ({ num: a.num, eid: a.eid || null, nafn: a.name || null, faedingarar: a.year || null, kyn: a.sex || null, fadir: a.sire || null,
    modir: a.dam || null, litur: a.color || null, horn: a.horns || null, stada: a.status || null, arfgerd: a.geno || null, athugasemd: a.note || null,
    bu: a.farm || null, fjarvis_id: a.fid ? Number(a.fid) : null, afdrif: a.afdrif || null, danardagur: a.died || null,
    heimild: a.source || null, uppfaert: new Date().toISOString() });

  // ---------- Gögn úr grunninum ----------
  // Tvenns konar gögn:
  //  • Lifandi gögn (gripir og skráningar): sótt samhliða við ræsingu; eftir það er aðeins sú tafla sótt sem breyttist (rauntími).
  //  • Fjárvís-gögn (kynbótamat, slátrun, dómar …): breytast bara þegar lesið er inn úr Fjárvís. Þau eru geymd í tækinu (IndexedDB),
  //    birtast strax við ræsingu (líka án nets) og eru aðeins sótt aftur ef taflan hefur breyst eða afritið er orðið sólarhringsgamalt.
  const q = async b => { const r = await b; if (r.error) throw r.error; return r.data; };
  // Supabase skilar mest 1000 röðum í einu – sækja í síðum svo ekkert vanti.
  const all = async mk => { const out = []; for (let i = 0; ; i += 1000) { const d = await q(mk().range(i, i + 999)); out.push(...d); if (d.length < 1000) return out; } };

  // Lítil lyklageymsla í IndexedDB (rúmar megabæt, ólíkt localStorage). Ef hún er ekki í boði virkar appið áfram án hennar.
  const idb = (() => {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('fjarapp', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('idb blocked'));
    }));
    const tx = (rw, fn) => open().then(db => new Promise((res, rej) => {
      const t = db.transaction('kv', rw ? 'readwrite' : 'readonly'); const rq = fn(t.objectStore('kv'));
      t.oncomplete = () => res(rq.result); t.onerror = t.onabort = () => rej(t.error);
    }));
    return { get: k => tx(false, s => s.get(k)).catch(() => undefined), set: (k, v) => tx(true, s => s.put(v, k)).then(() => true, () => false), del: k => tx(true, s => s.delete(k)).catch(() => {}) };
  })();

  // --- Lifandi gögn: einn sækir á hverja töflu ---
  const LIVE = {
    gripir: async () => {
      const gr = await all(() => sb.from('gripir').select('*').order('num'));
      DATA = { animals: gr.map(fromRow).filter(a => a.status !== 'Sæðingarhrútur'), source: gr[0]?.heimild || 'Sameiginlegur gagnagrunnur',
        updated: gr.reduce((m, r) => r.uppfaert > m ? r.uppfaert : m, '').slice(0, 16).replace('T', ' ') };
    },
    vidvaranir: async () => {
      const vi = await all(() => sb.from('vidvaranir').select('num,texti').eq('eytt', false).order('id'));
      alerts = {}; for (const r of vi) (alerts[r.num] = alerts[r.num] || []).push(r.texti);
    },
    atburdir: async () => {
      const at = await all(() => sb.from('atburdir').select('*').eq('eytt', false).order('skrad_tima').order('id'));
      events = at.map(r => ({ id: r.client_id || r.id, ts: Date.parse(r.skrad_tima), num: r.num, eid: r.eid, type: r.tegund, value: r.gildi, by: r.skrad_af }));
    },
    burdur: async () => {
      const bu = await all(() => sb.from('burdur').select('*, lomb(*)').eq('eytt', false).order('faedingardagur').order('id'));
      births = bu.map(r => ({ id: r.client_id || r.id, ts: Date.parse(r.skrad_tima), damNum: r.modir, dam: r.modir, sire: r.fadir || '',
        date: r.faedingardagur, note: r.athugasemd || '', by: r.skrad_af,
        lambs: (r.lomb || []).sort((x, y) => x.nr - y.nr).map(l => ({ sex: l.kyn, num: l.lambanumer || '', eid: l.eid || '', note: l.athugasemd || '' })) }));
    },
    fang: async () => {
      const fa = await all(() => sb.from('fang').select('*').eq('eytt', false).order('dagsetning').order('id'));
      matings = fa.map(r => ({ id: r.client_id || r.id, ts: Date.parse(r.skrad_tima), ewe: r.aer, ram: r.hrutur || '', date: r.dagsetning,
        method: r.adferd || '', note: r.athugasemd || '', by: r.skrad_af }));
    },
    talning: async () => {
      const ta = await q(sb.from('talningar').select('*').eq('lokid', false).order('hafin', { ascending: false }).limit(1));
      if (ta.length) {
        const sc = await all(() => sb.from('talning_skannar').select('num,skannad').eq('talning_id', ta[0].id).order('num'));
        session = { id: ta[0].id, name: ta[0].heiti, started: Date.parse(ta[0].hafin), cloud: true, scanned: Object.fromEntries(sc.map(s => [s.num, Date.parse(s.skannad)])) };
      } else if (!(session && session.cloud && outbox.some(o => o.k === 'session.new' && o.p.id === session.id))) {
        // Engin opin talning í grunninum (og engin á leiðinni): stofna nýja sameiginlega talningu.
        session = { ...newSessionObj(), cloud: true };
        enqueue({ k: 'session.new', p: { id: session.id, heiti: session.name, hafin: new Date(session.started).toISOString() } });
      }
    },
    // Töflurnar hér fyrir neðan mega vanta (SQL ekki keyrt enn) – appið heldur þá áfram án þeirra.
    saedingarhrutar: async () => {
      const sr = await sb.from('saedingarhrutar').select('*').eq('virkur', true).order('num');
      if (sr.error) { console.warn('saedingarhrutar:', sr.error.message); if (errKind(sr.error) !== 'data') throw sr.error; aiRams = []; return; }
      aiRams = sr.data.map(r => ({ num: r.num, name: r.nafn, group: r.hornalag || '', region: r.stod || '', geno: r.arfgerd || '', prp: r.prp || '', isNew: !!r.nyr }));
    },
    myndir: async () => {
      try {
        const ph = await all(() => sb.from('myndir').select('id,num,slod,tekin,skrad_af').eq('eytt', false).order('tekin', { ascending: false }).order('id'));
        const m = new Map();
        for (const r of ph) { if (!m.has(r.num)) m.set(r.num, []); m.get(r.num).push({ id: r.id, slod: r.slod, tekin: r.tekin, by: r.skrad_af }); }
        photos = m; photosOk = true;
      } catch (e) { console.warn('myndir:', e.message); if (errKind(e) !== 'data') throw e; photosOk = false; }
    },
    vallistar: async () => {
      const vl = await sb.from('vallistar').select('flokkur,kyn,kodi,heiti,gildi,auka,rodun').eq('virkur', true);
      if (vl.error) { console.warn('vallistar:', vl.error.message); if (errKind(vl.error) !== 'data') throw vl.error; return; }
      if (vl.data.length) { applyVallistar(vl.data); store.set('vallistar', vl.data); }
    },
    litir: async () => {
      const [li, ho] = await Promise.all([sb.from('litir').select('heiti,kodi,rodun').eq('virkur', true), sb.from('hornalag').select('heiti,kodi,rodun').eq('virkur', true)]);
      for (const r of [li, ho]) if (r.error && errKind(r.error) !== 'data') throw r.error;
      const srt = l => l.sort((x, y) => (x.rodun ?? x.kodi ?? 999) - (y.rodun ?? y.kodi ?? 999) || x.heiti.localeCompare(y.heiti));
      colorList = li.error ? [] : srt(li.data); hornList = ho.error ? [] : srt(ho.data);
    },
  };
  const LIVE_ALL = Object.keys(LIVE);
  // Tafla sem breyttist (rauntími) → hvaða sækir þarf að keyra
  const RT = { gripir: 'gripir', vidvaranir: 'vidvaranir', atburdir: 'atburdir', burdur: 'burdur', lomb: 'burdur', fang: 'fang', talning_skannar: 'talning', talningar: 'talning',
    saedingarhrutar: 'saedingarhrutar', myndir: 'myndir', vallistar: 'vallistar', litir: 'litir', hornalag: 'litir' };
  let liveLoadedAt = 0;
  async function loadLive(keys = LIVE_ALL) {
    await Promise.all(keys.map(k => LIVE[k]()));
    const tmp = new Map(DATA.animals.map(a => [a.num, a]));
    for (const b of births) if (b.damNum) b.dam = label(tmp.get(b.damNum)) || b.damNum;
    applyOutbox(n => label(tmp.get(n)) || n);
    rebuildIndex();
    if (keys.length === LIVE_ALL.length) liveLoadedAt = Date.now();
    store.set('cloudcache', { DATA, alerts, events, births, session, matings, aiRams });
  }
  // Það sem bíður enn sendingar á ekki að hverfa af skjánum þegar gögn eru sótt (og það sem var eytt á ekki að birtast aftur).
  function applyOutbox(nameOf) {
    for (const op of outbox) {
      const p = op.p || {};
      if (op.k === 'event.add' && !events.some(e => e.id === p.client_id)) events.push({ id: p.client_id, ts: Date.parse(p.skrad_tima), num: p.num, eid: p.eid, type: p.tegund, value: p.gildi, by: userEmail });
      if (op.k === 'event.del') events = events.filter(e => e.id !== p.client_id);
      if (op.k === 'scan.add' && session && p.talning_id === session.id) session.scanned[p.num] = Date.parse(p.skannad);
      if (op.k === 'fang.add' && !matings.some(m => m.id === p.client_id)) matings.push({ id: p.client_id, ts: Date.parse(p.skrad_tima), ewe: p.aer, ram: p.hrutur || '', date: p.dagsetning, method: p.adferd || '', note: p.athugasemd || '', by: userEmail });
      if (op.k === 'fang.del') matings = matings.filter(m => m.id !== p.client_id);
      if (op.k === 'birth.add' && !births.some(b => b.id === p.client_id)) births.push({ id: p.client_id, ts: Date.parse(p.skrad_tima), damNum: p.modir, dam: nameOf(p.modir), sire: p.fadir || '',
        date: p.faedingardagur, note: p.athugasemd || '', by: userEmail, lambs: (p.lambs || []).map(l => ({ sex: l.kyn, num: l.lambanumer || '', eid: l.eid || '', note: l.athugasemd || '' })) });
      if (op.k === 'birth.del') births = births.filter(b => b.id !== p.client_id);
      if (op.k === 'alerts.set') { if ((p.list || []).length) alerts[p.num] = p.list; else delete alerts[p.num]; }
      if (op.k === 'gripir.patch') { const a = DATA.animals.find(x => x.num === p.num);
        if (a) { if ('nafn' in p) a.name = p.nafn || ''; if ('litur' in p) a.color = p.litur || ''; if ('horn' in p) a.horns = p.horn || ''; if (p.handbreytt) a.edited = p.handbreytt; } }
    }
  }

  // --- Fjárvís-gögn: sótt sjaldan, geymd í tækinu ---
  const STATIC = {
    slatrun: () => all(() => sb.from('slatrun').select('id,ar,tegund,gripur,kyn,fadir,modir,dagsetning,fallthungi,vodvi_nr,fita_nr').order('id')),
    lamba_afdrif: () => all(() => sb.from('lamba_afdrif').select('id,ar,gripur,fadir,modir,dagsetning,afdrif').order('id')),
    kynbotamat: () => all(() => sb.from('kynbotamat').select('id,num,gripur,kyn,stada,heild,skrokk,gerd,omvodvi,fita,omfita,frjosemi,mjolk,fallth_b,fallth_m,riduonaemi,fadir,modir,stadsetning,hrutur_tegund,uppruni,uppfaert')
      .neq('num', '').order('id')),
    domar: () => all(() => sb.from('domar').select('id,ar,gripur,kyn,stada,fadir,modir,lifthungi,omvodvi,omfita,logun,laeri,heildarstig,flag1,flag2').order('id')),
    burdir_fjarvis: () => all(() => sb.from('burdir_fjarvis').select('id,aer,ar,burdur,afdrif_fangs').order('id')),
    arfgerdir: () => all(() => sb.from('arfgerdir').select('id,num,flag1,flag2').order('id')),
  };
  const STATIC_MAX_AGE = 24 * 3600e3;
  let staticRaw = {}, staticMeta = { fp: {}, at: {} }, staticCheckedAt = 0;
  // Hráar raðir úr grunninum → gagnagrindur appsins. Aðeins töflur sem eru í „raw“ eru uppfærðar.
  function applyStatic(raw) {
    if (raw.slatrun) slaughter = raw.slatrun.map(r => ({ ar: r.ar, tegund: r.tegund, gripur: r.gripur || '', kyn: r.kyn, fadir: r.fadir || '', modir: r.modir || '', date: r.dagsetning || '',
      kg: r.fallthungi == null ? null : Number(r.fallthungi), gerd: r.vodvi_nr == null ? null : Number(r.vodvi_nr), fita: r.fita_nr == null ? null : Number(r.fita_nr) }));
    if (raw.lamba_afdrif) lambDeaths = raw.lamba_afdrif.map(r => ({ ar: r.ar, gripur: r.gripur || '', fadir: r.fadir || '', modir: r.modir || '', date: r.dagsetning || '', afdrif: r.afdrif || '' }));
    if (raw.kynbotamat) {
      BL.byId.clear(); BL.farm.clear(); BL.rams.clear(); BL.updated = '';
      for (const r of raw.kynbotamat) {
        for (const k of ['heild', 'skrokk']) if (r[k] != null) r[k] = Number(r[k]);
        BL.byId.set(Number(r.id), r);
        if (r.uppruni === 'bu') BL.farm.set(r.num, r);
        else { if (!BL.rams.has(r.num)) BL.rams.set(r.num, []); BL.rams.get(r.num).push(r); }
        if (r.uppfaert > BL.updated) BL.updated = r.uppfaert;
      }
      deriveHome();
    }
    if (raw.domar) domar = raw.domar.map(r => { for (const k of ['lifthungi', 'omvodvi', 'omfita', 'logun', 'laeri', 'heildarstig']) if (r[k] != null) r[k] = Number(r[k]); return r; });
    if (raw.burdir_fjarvis) burdirFj = raw.burdir_fjarvis;
    if (raw.arfgerdir) { ARF.byId.clear(); ARF.byNum.clear(); for (const r of raw.arfgerdir) { ARF.byId.set(Number(r.id), r); if (r.num) ARF.byNum.set(r.num, r); } }
  }
  async function loadStaticCache() {
    const c = await idb.get('static');
    if (!c || c.v !== 1 || !c.raw) return false;
    staticRaw = c.raw; staticMeta = c.meta || { fp: {}, at: {} };
    applyStatic(staticRaw); return true;
  }
  // „Fingrafar“ töflu = fjöldi raða + nýjasti tímastimpill. Ein lítil beiðni í stað þess að sækja töfluna alla.
  const fingerprint = async t => { const r = await sb.from(t).select('uppfaert', { count: 'exact' }).order('uppfaert', { ascending: false }).limit(1);
    if (r.error) throw r.error; return `${r.count}|${(r.data[0] || {}).uppfaert || ''}`; };
  // Skilar true ef eitthvað var sótt. force = sækja allt aftur óháð fingrafari („Sækja Fjárvís-gögn aftur“).
  async function refreshStatic(force) {
    staticCheckedAt = Date.now();
    let changed = false;
    await Promise.all(Object.keys(STATIC).map(async t => {
      try {
        const fp = await fingerprint(t);
        if (!force && staticRaw[t] && staticMeta.fp[t] === fp && Date.now() - (staticMeta.at[t] || 0) < STATIC_MAX_AGE) return;
        staticRaw[t] = await STATIC[t](); staticMeta.fp[t] = fp; staticMeta.at[t] = Date.now(); changed = true;
      } catch (e) { console.warn(t + ':', (e && e.message) || e); }   // tafla ekki til eða næst ekki: fyrri gögn (ef einhver) gilda áfram
    }));
    if (changed) { applyStatic(staticRaw); idb.set('static', { v: 1, raw: staticRaw, meta: staticMeta }); }
    return changed;
  }
  function clearStatic() {
    staticRaw = {}; staticMeta = { fp: {}, at: {} }; staticCheckedAt = 0;
    applyStatic({ slatrun: [], lamba_afdrif: [], kynbotamat: [], domar: [], burdir_fjarvis: [], arfgerdir: [] });
    idb.del('static');
  }

  // --- Samstilling: allt sótt (ræsing, samband kemst á, síminn vaknar) ---
  let loadTimer = null, loadDelay = 0;
  async function syncAll() {
    clearTimeout(loadTimer); loadTimer = null;
    if (mode !== 'cloud') return false;
    try { await loadLive(); loadErr = ''; loadDelay = 0; } catch (err) {
      // Gögn náðust ekki (t.d. netlaust): unnið áfram með síðustu gögn og reynt aftur með vaxandi bið (15 s … 2 mín).
      console.warn('Sæki gögn', err);
      const auth = errKind(err) === 'auth';
      loadErr = auth ? 'Innskráning óvirk – sýni síðustu gögn' : 'Næ ekki í gagnagrunn – sýni síðustu gögn';
      if (auth && navigator.onLine) Promise.resolve(sb.auth.refreshSession()).catch(() => {});
      loadDelay = Math.min(120000, loadDelay ? loadDelay * 2 : 15000);
      loadTimer = setTimeout(syncAll, loadDelay);
      refreshUi(true); return false;
    }
    refreshUi(true);
    // Fjárvís-gögnin: fingrafar athugað í mesta lagi á 10 mínútna fresti (sex litlar beiðnir), töflur aðeins sóttar ef þær breyttust
    if (!staticCheckedAt || Date.now() - staticCheckedAt > 10 * 60e3) { try { if (await refreshStatic(false)) refreshUi(true); } catch (err) { console.warn(err); } }
    return true;
  }
  // Rauntími: aðeins það sem breyttist er sótt aftur (t.d. ein lítil beiðni fyrir skönnun í talningu). '*' = allt.
  const rtPending = new Set();
  const rtRun = debounce(async () => {
    if (mode !== 'cloud' || !rtPending.size) return;
    if (rtPending.has('*')) { rtPending.clear(); return syncAll(); }
    const keys = [...rtPending]; rtPending.clear();
    try { await loadLive(keys); loadErr = ''; refreshUi(true); } catch (err) { console.warn(err); loadErr = 'Næ ekki í gagnagrunn – sýni síðustu gögn'; syncStatus(); }
  }, 500);
  function rtChanged(table) { const k = RT[table]; if (k) { rtPending.add(k); rtRun(); } }
  function reloadCloud() { rtPending.add('*'); rtRun(); }
  // Síminn vaknar eða appið kemur aftur á skjáinn: senda það sem bíður og sækja það sem aðrir skráðu á meðan.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || mode !== 'cloud') return;
    flush();
    if (Date.now() - liveLoadedAt > 60e3) reloadCloud();
    else if (Date.now() - staticCheckedAt > 10 * 60e3) refreshStatic(false).then(ch => { if (ch) refreshUi(true); }).catch(() => {});
  });

  let channel = null, rtSeen = false;
  async function enterCloud(email) {
    mode = 'cloud'; userEmail = email; store.set('cloudUser', email);
    const cache = store.get('cloudcache', null);
    if (cache) {
      ({ DATA, alerts, events, births, session } = cache); matings = cache.matings || []; aiRams = cache.aiRams || [];
      rebuildIndex(); applyOutbox(n => label(byNum.get(n)) || n); rebuildIndex(); refreshUi(true);
    }
    setSync('busy', 'Sæki gögn…');
    // Fjárvís-gögnin úr geymslu tækisins birtast strax (líka án nets)
    loadStaticCache().then(ok => { if (ok && mode === 'cloud') refreshUi(true); });
    if (!channel) channel = sb.channel('fjarapp').on('postgres_changes', { event: '*', schema: 'public' }, p => rtChanged(p && p.table))
      .subscribe(st => { if (st === 'SUBSCRIBED') { if (rtSeen) reloadCloud(); rtSeen = true; } });   // endurtenging: sækja það sem fór fram hjá
    if (await syncAll()) offerMigration();
  }
  function leaveCloud() {
    clearTimeout(loadTimer); loadTimer = null; loadDelay = 0; loadErr = ''; sendKind = '';
    if (channel) { try { sb.removeChannel(channel); } catch { /* */ } channel = null; rtSeen = false; }
    store.del('cloudcache'); store.del('cloudUser'); clearStatic();
    loadLocal(); refreshUi(true);
  }

  // Flytja það sem skráð var í þessu tæki utan innskráningar („Aðeins í þessu tæki“) yfir í sameiginlega grunninn.
  // Boðið við hverja innskráningu ef eitthvað slíkt finnst; að flutningi loknum eru staðbundnu skráningarnar hreinsaðar
  // svo þær séu ekki boðnar aftur. (Eldri útgáfur skildu þær eftir og buðu aðeins einu sinni – þá gátu nýjar skráningar orðið eftir.)
  let migrating = false;
  async function offerMigration() {
    if (migrating || mode !== 'cloud') return;
    migrating = true;
    try {
      const legacy = store.get('migrated', false) === true;
      const lEvents = store.get('events', []), lBirths = store.get('births', []), lMatings = store.get('matings', []);
      const lAlerts = legacy ? {} : store.get('alerts', {});   // gamlar viðvaranir voru fluttar á sínum tíma og mega ekki skrifa yfir nýrri
      const localData = window.FJAR_DATA || store.get('data', null);
      const needAnimals = !DATA.animals.length && localData && localData.animals && localData.animals.length;
      // Hvað er þegar í grunninum? Líka það sem hefur verið eytt þar – það á ekki að flytja aftur.
      const known = async (table, ids) => { const s = new Set(outbox.map(o => o.p && o.p.client_id).filter(Boolean));
        for (let i = 0; i < ids.length; i += 100) for (const x of await q(sb.from(table).select('client_id').in('client_id', ids.slice(i, i + 100)))) s.add(x.client_id);
        return s; };
      const [kE, kB, kM] = await Promise.all([known('atburdir', lEvents.map(e => e.id).filter(Boolean)), known('burdur', lBirths.map(b => b.id).filter(Boolean)), known('fang', lMatings.map(m => m.id).filter(Boolean))]);
      const nE = lEvents.filter(e => !e.id || !kE.has(e.id)), nB = lBirths.filter(b => !kB.has(b.id)), nM = lMatings.filter(m => !kM.has(m.id));
      const nA = Object.entries(lAlerts).filter(([, l]) => l && l.length);
      const done = () => { for (const k of ['events', 'births', 'matings', 'alerts']) store.del(k); store.set('migrated', 2); };
      if (!nE.length && !nB.length && !nM.length && !nA.length && !needAnimals) return done();
      const msg = [needAnimals ? `• ${localData.animals.length} gripi úr Fjárvís-skránni` : '', nE.length ? `• ${nE.length} atburði` : '',
        nB.length ? `• ${nB.length} burði` : '', nM.length ? `• ${nM.length} fangskráningar` : '', nA.length ? `• viðvaranir á ${nA.length} gripum` : ''].filter(Boolean).join('\n');
      if (!confirm(`Flytja úr þessu tæki í sameiginlega gagnagrunninn?\n\n${msg}`)) return;   // spurt aftur við næstu innskráningu
      if (needAnimals) uploadAnimals(localData);
      for (const e of nE) enqueue({ k: 'event.add', p: { client_id: e.id || uid(), num: e.num, eid: e.eid || null, tegund: e.type, gildi: String(e.value), skrad_tima: new Date(e.ts).toISOString() } });
      for (const [num, list] of nA) ops.setAlerts(num, [...new Set([...(alerts[num] || []), ...list])]);   // bætt við þær sem fyrir eru
      for (const b of nB) enqueue({ k: 'birth.add', p: birthRow(b) });
      for (const m of nM) enqueue({ k: 'fang.add', p: matingRow(m) });
      done();
      reloadCloud();
    } catch (err) { console.warn('Flutningur úr tæki tókst ekki – reynt aftur næst', err); }
    finally { migrating = false; }
  }
  function uploadAnimals(obj) {
    enqueue({ k: 'gripir.upsert', p: { rows: obj.animals.map(a => toRow({ ...a, source: obj.source })) } });
  }
  const birthRow = b => ({ client_id: b.id, modir: b.damNum || String(b.dam).split(' ')[0], fadir: b.sire || null, faedingardagur: b.date,
    athugasemd: b.note || null, skrad_tima: new Date(b.ts).toISOString(),
    lambs: b.lambs.map((l, i) => ({ nr: i + 1, kyn: l.sex, lambanumer: l.num || null, eid: l.eid || null, athugasemd: l.note || null })) });

  const matingRow = m => ({ client_id: m.id, aer: m.ewe, hrutur: m.ram || null, dagsetning: m.date, adferd: m.method || null,
    athugasemd: m.note || null, skrad_tima: new Date(m.ts).toISOString() });

  // ---------- Breytingar (fara bæði á skjá og í geymslu) ----------
  const ops = {
    addMating(m) {
      matings.push(m); saveLocal();
      if (mode === 'cloud') enqueue({ k: 'fang.add', p: matingRow(m) });
    },
    delMating(id) {
      matings = matings.filter(m => m.id !== id); saveLocal();
      if (mode === 'cloud') enqueue({ k: 'fang.del', p: { client_id: id } });
    },
    addEvent(a, type, value, ts = Date.now()) {
      const e = { id: uid(), ts, num: a.num, eid: a.eid || '', type, value, by: userEmail };
      events.push(e); saveLocal();
      if (mode === 'cloud') enqueue({ k: 'event.add', p: { client_id: e.id, num: e.num, eid: e.eid || null, tegund: type, gildi: String(value), skrad_tima: new Date(e.ts).toISOString() } });
    },
    delEvent(id) {
      events = events.filter(e => e.id !== id); saveLocal();
      if (mode === 'cloud') enqueue({ k: 'event.del', p: { client_id: id } });
    },
    setTraits(a, color, horns) {
      const ch = [color !== a.color ? 'litur' : '', horns !== a.horns ? 'horn' : ''].filter(Boolean);
      if (!ch.length) return;
      a.color = color; a.horns = horns; a.edited = [...new Set([...(a.edited || []), ...ch])];
      saveLocal();
      if (mode === 'cloud') enqueue({ k: 'gripir.patch', p: { num: a.num, litur: color || null, horn: horns || null, handbreytt: a.edited } });
    },
    // Breyting komin í Fjárvís: reiturinn er ekki lengur varinn (næsta uppfærsla úr Fjárvís má skrifa yfir hann)
    confirmFj(a, fields) {
      const keep = (a.edited || []).filter(f => !fields.includes(f));
      if (keep.length === (a.edited || []).length) return;
      a.edited = keep; saveLocal();
      if (mode === 'cloud') enqueue({ k: 'gripir.patch', p: { num: a.num, handbreytt: a.edited } });
    },
    // Nýtt örmerki (t.d. merki týndist og nýtt sett í): vistast í gripir.eid og merkist handbreytt
    setEid(a, eid) {
      if (eid === (a.eid || '')) return;
      a.eid = eid; a.edited = [...new Set([...(a.edited || []), 'eid'])];
      saveLocal(); rebuildIndex();
      if (mode === 'cloud') enqueue({ k: 'gripir.patch', p: { num: a.num, eid: eid || null, handbreytt: a.edited } });
    },
    setName(a, name) {
      if (name === (a.name || '')) return;
      a.name = name; a.edited = [...new Set([...(a.edited || []), 'nafn'])];
      saveLocal();
      if (mode === 'cloud') enqueue({ k: 'gripir.patch', p: { num: a.num, nafn: name || null, handbreytt: a.edited } });
    },
    setAlerts(num, list) {
      if (list.length) alerts[num] = list; else delete alerts[num];
      saveLocal();
      if (mode === 'cloud') enqueue({ k: 'alerts.set', p: { num, list } });
    },
    addBirth(b) {
      births.push(b); saveLocal(); rebuildIndex();
      if (mode === 'cloud') enqueue({ k: 'birth.add', p: birthRow(b) });
    },
    delBirth(id) {
      births = births.filter(b => b.id !== id); saveLocal(); rebuildIndex();
      if (mode === 'cloud') enqueue({ k: 'birth.del', p: { client_id: id } });
    },
    scan(num) {
      if (session.scanned[num]) return false;
      session.scanned[num] = Date.now(); saveLocal();
      if (mode === 'cloud') enqueue({ k: 'scan.add', p: { talning_id: session.id, num, skannad: new Date().toISOString() } });
      return true;
    },
    newSession() {
      session = { ...newSessionObj(), cloud: mode === 'cloud' }; saveLocal();
      if (mode === 'cloud') enqueue({ k: 'session.new', p: { id: session.id, heiti: session.name, hafin: new Date(session.started).toISOString() } });
    },
  };

  // ---------- Flipar ----------
  let activeTab = 'home';
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.tab === 'more') return openMore();
    if (b.dataset.tab === activeTab) window.scrollTo(0, 0);   // ýtt á flipann sem er opinn = efst á síðuna
    showTab(b.dataset.tab);
  }));
  function showTab(name) {
    const same = name === activeTab;   // sami skjár teiknaður upp á nýtt (t.d. ný gögn bárust): skrunstaðan helst
    activeTab = name;
    if (name === 'home') safely('Forsíða', renderHome);
    if (!same) window.scrollTo(0, 0);
    document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
    if (name === 'count') safely('Talning', renderCount);
    if (name === 'alerts') safely('Viðvaranir', renderAlerts);
    if (name === 'events') safely('Atburðir', renderEvents);
    if (name === 'births') safely('Burður', renderBirths);
    if (name === 'fang') safely('Fang', renderFang);
    if (name === 'herd') safely('Gripalisti', renderHerd);
    if (name === 'aset') safely('Ásetning', renderAset);
    if (name === 'stats') safely('Ársyfirlit', renderStats);
    navSchedule();
  }

  // ---------- Til baka: saga skjáa (history API – bakk-stroka/hnappur símans virkar líka) ----------
  // Hver skjár = { tab, num }. „← Gripir“ í hausnum fer á skjáinn sem maður kom frá.
  const TAB_LABEL = { home: 'Heim', fang: 'Fang', births: 'Burður', herd: 'Gripir', aset: 'Ásetning', stats: 'Ársyfirlit', count: 'Talning', alerts: 'Viðvaranir', events: 'Atburðir', scan: 'Leit' };
  const navY = new Map();                    // skrunstaða hvers skjás (id -> y)
  let navRestoring = false, navReplace = false, navPending = false, navSeq = Date.now();
  try { history.scrollRestoration = 'manual'; } catch { /* */ }
  const screenNow = () => ({ tab: activeTab, num: activeTab === 'scan' && current ? current.num : null });
  const screenName = s => s.num ? (s.num + (byNum.get(s.num)?.name ? ' ' + byNum.get(s.num).name : '')) : (TAB_LABEL[s.tab] || 'Til baka');
  function navSchedule() { if (navRestoring || navPending) return; navPending = true; queueMicrotask(navRecord); }
  function navRecord() {
    navPending = false;
    const s = screenNow(), cur = history.state;
    if (cur && cur.tab === s.tab && cur.num === s.num) { navReplace = false; return navButton(); }
    if (!cur || navReplace) history.replaceState({ ...s, id: cur?.id || ++navSeq, depth: cur?.depth || 0, prev: cur?.prev || '' }, '');
    else history.pushState({ ...s, id: ++navSeq, depth: (cur.depth || 0) + 1, prev: screenName(cur) }, '');
    navReplace = false;
    navButton();
  }
  function navButton() {
    const st = history.state || {}, btn = $('#navBack'), vis = (st.depth || 0) > 0 && st.tab !== 'home';
    btn.hidden = !vis; $('.topbar .brand').hidden = vis;
    if (vis) btn.querySelector('span').textContent = st.prev || 'Til baka';
  }
  addEventListener('scroll', () => { if (history.state?.id) navY.set(history.state.id, scrollY); }, { passive: true });
  addEventListener('popstate', e => {
    const st = e.state; if (!st) return;
    if ($('#dlg').open) $('#dlg').close();
    navRestoring = true;
    try {
      showTab(st.tab);
      if (st.num) { const a = byNum.get(st.num); if (a) show(a, { quiet: true }); }
    } finally { navRestoring = false; }
    navButton();
    const y = navY.get(st.id) || 0; requestAnimationFrame(() => scrollTo(0, y));
  });
  on('#navBack', 'click', () => history.back());

  // ---------- Ásetningarhjálp: hvaða lömb á að setja á ----------
  // Einkunn = vegin z-gildi innan árgangs (sama ár og kyn): dómar (ómvöðvi, læri, lögun, ómfita, lífþungi),
  // væntanlegt kynbótamat (meðaltal foreldra), frjósemi móður og fallþungi lamba undan henni,
  // + riðuflokkur (V/V best, VRQ verst) − skyldleikarækt. Hrútlömb: aðeins V/V eða V/MV teljast hrútsefni (riðuáætlun).
  let domar = [];
  const aset = { year: null, sex: 'G', sort: 'score', n: {} };
  const ASET_RAM_PCT = y => ramTarget(y)?.pct ?? 0;
  const ASET_EWE_PCT = y => eweTarget(y);
  const RIDU_BONUS = { VV: 0.9, VMV: 0.7, V: 0.45, MVMV: 0.3, MV: 0.15, x: -0.4, risk: -1.5, empty: -0.2 };
  const binOfFlags = (f1, f2) => { const al = [alFlag(f1), alFlag(f2)];
    if (al.includes('VRQ')) return 'risk';
    const nV = al.filter(x => x === 'V').length, nM = al.filter(x => x === 'MV').length;
    return !al.some(Boolean) ? 'empty' : nV === 2 ? 'VV' : nV && nM ? 'VMV' : nV ? 'V' : nM === 2 ? 'MVMV' : nM ? 'MV' : 'x'; };
  const binLabel = b => (RIDU_BINS.find(x => x[0] === b) || [, '?'])[1];
  const binColor = b => (RIDU_BINS.find(x => x[0] === b) || [, , '#ccc'])[2];
  const asetKey = d => 'aset:' + d.id;
  const asetPick = d => { const e = events.filter(x => x.type === 'aset' && x.num === asetKey(d)).sort((p, q) => q.ts - p.ts)[0]; return !e || e.value === '' ? null : e.value === '1'; };
  function asetCohort(year, sex) {
    const kyn = sex === 'G' ? 'Gimbrarlamb' : 'Hrútlamb';
    const list = domar.filter(d => d.ar === year && d.kyn === kyn);
    const kin = makeKin();
    // Meðalfallþungi hjarðar eftir árum – afurðir móður = meðalfrávik lamba hennar frá meðaltali sama árs
    const yk = {}; for (const s of slaughter) if (s.tegund === 'lamb' && s.kg != null) (yk[s.ar] = yk[s.ar] || []).push(s.kg);
    const yMean = {}; for (const y in yk) yMean[y] = yk[y].reduce((a, b) => a + b, 0) / yk[y].length;
    const damDiff = dN => { const l = slaughter.filter(s => s.tegund === 'lamb' && s.kg != null && numOf(s.modir) === dN && yMean[s.ar] != null);
      return l.length ? l.reduce((a, s) => a + s.kg - yMean[s.ar], 0) / l.length : null; };
    // Valnúmer ásettra lamba: sama ár, faðir, móðir og kyn (tvílembingar fá sitt hvort)
    const used = new Set();
    const rows = list.map(d => {
      const sN = numOf(d.fadir), dN = numOf(d.modir);
      const sire = byNum.get(sN), dam = byNum.get(dN);
      const sb = sire ? blupOf(sire) : ramBlup(sN), db = dam ? blupOf(dam) : null;
      const ex = sb?.heild != null && db?.heild != null ? (sb.heild + db.heild) / 2 : sb?.heild ?? db?.heild ?? null;
      const F = sN && dN ? kin.lambF({ num: refKey(d.modir) || dN }, { num: refKey(d.fadir) || sN }) : 0;
      // Valnúmer: Fjárvís skráir það í svigum við lambanúmerið, t.d. „L0167 (26-021)“
      const vm = /\((\d\d-\d\d\d)\)/.exec(d.gripur || '');
      let own = vm ? byNum.get(vm[1]) || null : null;
      if (own) used.add(own.num);
      else if (d.stada === 'Lifandi' && !vm) {
        own = DATA.animals.find(a => !used.has(a.num) && a.year === String(year) && numOf(a.sire) === sN && numOf(a.dam) === dN && (a.sex === (sex === 'G' ? 'Ær' : 'Hrútur')));
        if (own) used.add(own.num);
      }
      return { d, sN, dN, sb, db, ex, F, bin: binOfFlags(d.flag1, d.flag2), damFrj: db?.frjosemi ?? null,
        damKg: dN ? damDiff(dN) : null, lnum: (d.gripur || '').replace(/\s*\(.*\)\s*/, ''), own, ownBl: own ? blupOf(own) : null, pick: asetPick(d) };
    });
    const W = sex === 'G'
      ? [['omvodvi', .22], ['laeri', .13], ['logun', .08], ['omfita', -.08], ['lifthungi', .07], ['ex', .22], ['damFrj', .10], ['damKg', .10]]
      : [['omvodvi', .28], ['laeri', .15], ['logun', .10], ['omfita', -.10], ['lifthungi', .07], ['ex', .25], ['damKg', .05]];
    const val = (r, k) => r.d[k] ?? r[k];
    const stat = {};
    for (const [k] of W) { const v = rows.map(r => val(r, k)).filter(x => x != null && !isNaN(x)).map(Number);
      const m = v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0; const sd = v.length > 1 ? Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)) : 0;
      stat[k] = { m, sd }; }
    for (const r of rows) {
      let S = 0;
      for (const [k, w] of W) { const v = val(r, k); if (v == null || isNaN(v) || !stat[k].sd) continue; S += w * (Number(v) - stat[k].m) / stat[k].sd; }
      S += RIDU_BONUS[r.bin] ?? 0;
      S -= r.F >= 0.125 ? 1.5 : (r.F * 100 / 6.25) * 0.5;
      r.gate = sex === 'H' && !['VV', 'VMV'].includes(r.bin);   // hrútlamb sem uppfyllir ekki riðuáætlun
      if (r.gate) S -= 2;
      r.S = S; r.score = Math.max(0, Math.min(100, Math.round(50 + 15 * S)));
    }
    rows.sort((p, q) => q.S - p.S);
    rows.forEach((r, i) => { r.rank = i + 1; });
    const decided = rows.some(r => r.d.stada === 'Dautt') && rows.some(r => r.d.stada === 'Lifandi');
    return { rows, decided };
  }
  // ---------- Förgunartillögur: x-ær (og VRQ) fyrst, svo ógreindar, svo eftir förgunareinkunn ----------
  // Förgunareinkunn (hærri = frekar farga) = vegin z-gildi meðal fullorðinna áa: lágt kynbótamat og frjósemismat,
  // léleg lömb (fallþungi miðað við sama ár), lambadauði, fá lömb í burði, geldar, aldur, atburðir (júgur, fætur,
  // tannlos, „Farga næsta haust“…) og viðvaranir („Ekki setja á“, „Selja“). V/V og V/MV ær færast aftar.
  let burdirFj = [];
  const CULL_EV = { 1: .6, 16: .7, 24: .5, 25: .5, 26: .5, 27: .5, 28: .5, 12: .6, 33: .6, 34: .5, 8: .7, 10: 1.5, 11: .5, 21: .5, 14: .4, 13: .3, 22: -.3 };
  const CULL_RIDA = { VV: -.9, VMV: -.7, V: -.45, MVMV: -.3, MV: -.15, x: 0, risk: 0, empty: 0 };
  // 0 = staðfest x/x eða VRQ · 1 = ógreind eða hálfgreind x/? (gæti borið V) · 2 = aðrar
  const cullGroup = (b, full) => b === 'risk' || (b === 'x' && full) ? 0 : b === 'empty' || (b === 'x' && !full) ? 1 : 2;
  function cullRows(Y) {
    const yk = {}; for (const s of slaughter) if (s.tegund === 'lamb' && s.kg != null) (yk[s.ar] = yk[s.ar] || []).push(s.kg);
    const yMean = {}; for (const y in yk) yMean[y] = yk[y].reduce((a, b) => a + b, 0) / yk[y].length;
    const bBy = new Map(); for (const b of burdirFj) { const n = numOf(b.aer); if (n) { if (!bBy.has(n)) bBy.set(n, []); bBy.get(n).push(b); } }
    const ewes = live.filter(a => a.sex === 'Ær' && a.year && Number(a.year) < Y);   // ekki gimbrar haustsins
    const rows = ewes.map(a => {
      const bl = blupOf(a) || {}, rc = riduCat(a);
      const sl = slaughter.filter(s => s.tegund === 'lamb' && s.kg != null && numOf(s.modir) === a.num && yMean[s.ar] != null);
      const kgDiff = sl.length ? sl.reduce((t, s) => t + s.kg - yMean[s.ar], 0) / sl.length : null;
      const os = offspringStats(a.num, 'modir');
      const bs = bBy.get(a.num) || [], held = bs.filter(b => b.afdrif_fangs === 1 && b.burdur != null);
      const meanL = held.length ? held.reduce((t, b) => t + b.burdur, 0) / held.length : null;
      const geld = bs.filter(b => b.afdrif_fangs === 3).length, lastB = bs.slice().sort((p, q) => q.ar - p.ar)[0];
      const evs = events.filter(e => e.num === a.num && e.type === 'fjev').map(e => ({ code: Number(String(e.value).split(' ')[0]), txt: String(e.value).replace(/^\d+\s*/, '') }));
      const al = (alerts[a.num] || []).filter(t => /ekki setja á|selja|farga/i.test(t));
      return { a, bl, bin: rc.bin, full: rc.full, age: Y - Number(a.year), kgDiff, deadPct: os.tot >= 3 ? os.deadPct : null, nLambs: os.tot,
        meanL, geld, lastB, evs, al, cull: lastCull(a.num) };
    });
    const W = [['heild', -.25, r => r.bl.heild], ['frj', -.15, r => r.bl.frjosemi], ['kg', -.15, r => r.kgDiff], ['dead', .10, r => r.deadPct], ['meanL', -.15, r => r.meanL], ['age', .10, r => r.age]];
    const st = {}; for (const [k, , f] of W) { const v = rows.map(f).filter(x => x != null && !isNaN(x)).map(Number); const m = v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0;
      st[k] = { m, sd: v.length > 1 ? Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)) : 0 }; }
    for (const r of rows) {
      let S = 0;
      for (const [k, w, f] of W) { const v = f(r); if (v == null || isNaN(v) || !st[k].sd) continue; S += w * (Number(v) - st[k].m) / st[k].sd; }
      S += .25 * r.geld + r.evs.reduce((t, e) => t + (CULL_EV[e.code] || 0), 0) + (r.al.length ? .8 : 0) + (CULL_RIDA[r.bin] ?? 0);
      r.S = S; r.score = Math.max(0, Math.min(100, Math.round(50 + 15 * S))); r.grp = cullGroup(r.bin, r.full);
    }
    return rows.sort((p, q) => p.grp - q.grp || q.S - p.S);
  }
  function renderCull() {
    const Y = aset.year;
    const rows = cullRows(Y);
    const nKey = `${Y}F`;
    // Gimbrar haustsins (valdar eða tillaga) – sjálfgefið er fargað jafnmörgum ám svo hjörðin haldist jafnstór
    const g = asetCohort(Y, 'G'); const gAny = g.rows.some(r => r.pick != null);
    const gN = aset.n[`${Y}G`] ?? (g.decided ? g.rows.filter(r => r.d.stada === 'Lifandi').length : 0);
    let k = 0; const gChosen = g.rows.filter(r => gAny ? r.pick === true : (!r.gate && k++ < gN));
    if (aset.n[nKey] == null) aset.n[nKey] = gChosen.length || Math.round(rows.length * 0.15);
    const N = Math.max(0, Math.min(rows.length, aset.n[nKey]));
    const order = { tillaga: (p, q) => p.grp - q.grp || q.S - p.S, score: (p, q) => q.S - p.S, age: (p, q) => q.age - p.age || q.S - p.S, blup: (p, q) => (p.bl.heild ?? 999) - (q.bl.heild ?? 999) }[aset.csort || 'tillaga'];
    const ranked = rows.slice().sort(order);
    ranked.forEach((r, i) => { r.rank = i + 1; r.rec = i < N; });
    const marked = rows.filter(r => r.cull);
    // Áhrif á riðuáætlun: ær eftir förgun tillögunnar (eða merktra ef einhverjar) + gimbrar haustsins (valdar eða tillaga)
    const out = new Set((marked.length ? marked : ranked.filter(r => r.rec)).map(r => r.a.num));
    const keep = rows.filter(r => !out.has(r.a.num));
    const good = ['VV', 'VMV', 'V', 'MVMV', 'MV'];
    const tot = keep.length + gChosen.length, nGood = keep.filter(r => good.includes(r.bin)).length + gChosen.filter(r => good.includes(r.bin)).length;
    const nX = keep.filter(r => r.bin === 'x').length + gChosen.filter(r => r.bin === 'x').length;
    const pct = tot ? nGood / tot * 100 : 0, target = eweTarget(Y), xPct = tot ? nX / tot * 100 : 0;
    $('#asetTitle').textContent = `${rows.length} ær · ${rows.filter(r => r.grp === 0).length} staðfestar x/x eða VRQ · ${marked.length} merktar`;
    $('#asetSummary').innerHTML = `
      <div class="hrow"><span class="lbl">Ær til förgunar</span>
        <span class="stepper"><button type="button" data-n="-1" aria-label="Færri">−</button><b>${N}</b><button type="button" data-n="1" aria-label="Fleiri">+</button></span></div>
      <div class="hrow"><span class="lbl">${marked.length ? `Merktar til förgunar: <b>${marked.length}</b>` : `Tillaga: <b>${N}</b> efstu`} · ásettar gimbrar ${gChosen.length}</span></div>
      <div class="hrow"><span class="lbl">Ær með V eða MV eftir förgun og ásetningu</span><span class="cnt ${pct > target ? 'ok' : 'bad'}">${pct1(pct)}${target ? ` · markmið &gt;${target}%` : ''}</span></div>
      <div class="rpbar"><div class="fill ${pct > target ? 'ok' : 'bad'}" style="width:${Math.min(100, pct)}%"></div>${target ? `<i style="left:${target}%"></i>` : ''}</div>
      <div class="hrow"><span class="lbl">x/x ær eftir: ${nX} (${pct1(xPct)}) · markmið 2031 &lt;10%</span></div>
      <div class="segctl asetsort cullsort">${[['tillaga', 'Tillaga'], ['score', 'Einkunn'], ['age', 'Aldur'], ['blup', 'Kynbótamat']].map(([k2, t]) => `<button type="button" data-csort="${k2}" class="${(aset.csort || 'tillaga') === k2 ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    const nf = v => v == null ? '–' : String(Math.round(v * 10) / 10).replace('.', ',');
    const grpHead = { 0: 'Staðfestar x/x og VRQ – fyrst út samkvæmt riðuáætlun', 1: 'Ógreindar eða hálfgreindar (x/?) – gætu borið V, arfgerðargreina', 2: 'Aðrar ær eftir förgunareinkunn' };
    let lastG = null;
    $('#asetList').innerHTML = ranked.map(r => {
      const head = (aset.csort || 'tillaga') === 'tillaga' && r.grp !== lastG ? `<li class="cullhead">${grpHead[r.grp]}</li>` : ''; lastG = r.grp;
      const a = r.a, why = [];
      if (r.bl.heild != null) why.push(`kynbótamat ${fmtB(r.bl.heild)}${r.bl.frjosemi != null ? ` · frjósemi ${fmtB(r.bl.frjosemi)}` : ''}`);
      if (r.meanL != null) why.push(`${nf(r.meanL)} lömb í burði${r.geld ? ` · geld ${r.geld}×` : ''}`);
      if (r.kgDiff != null) why.push(`lömb ${r.kgDiff >= 0 ? '+' : ''}${kgTxt(r.kgDiff)} kg`);
      if (r.deadPct != null && r.deadPct > 0) why.push(`lambadauði ${pct1(r.deadPct)}`);
      return `${head}<li class="asetrow${r.rec ? ' on' : ''}${r.cull ? ' culled' : ''}" data-num="${esc(a.num)}">
        <div class="asettop">
          <span class="asetrank">${r.rank}</span>
          <span class="asetname"><button type="button" class="plink" data-num="${esc(a.num)}">${esc(label(a))} ›</button><small>${vetra(r.age, a.sex)}${a.sire ? ' · ' + esc(numOf(a.sire)) : ''}</small></span>
          <span class="gchip" style="background:${binColor(r.bin)};color:#fff">${r.bin === 'x' && !r.full ? 'x/?' : esc(binLabel(r.bin)) + (r.full || r.bin === 'empty' ? '' : '?')}</span>
          <span class="asetscore ${r.score >= 65 ? 'b0' : r.score >= 55 ? 'b1' : r.score >= 45 ? 'b2' : 'b3'}" title="Förgunareinkunn – hærri = frekar farga">${r.score}</span>
          <button type="button" class="asetpick cullpick${r.cull ? ' on' : ''}" data-cull="${esc(a.num)}" aria-label="${r.cull ? 'Breyta förgun' : 'Merkja til förgunar'}">${r.cull ? '✕' : '−'}</button>
        </div>
        ${why.length ? `<div class="sub">${why.join(' · ')}</div>` : ''}
        ${r.evs.length || r.al.length ? `<div class="sub">${[...r.evs.map(e => esc(e.txt.split(' – ')[0])), ...r.al.map(esc)].join(' · ')}</div>` : ''}
        ${r.cull ? `<div class="kinwarn">Merkt til förgunar: ${esc(cullReason(r.cull.value))}</div>` : ''}
      </li>`; }).join('');
    $('#asetList').querySelectorAll('.plink[data-num]').forEach(b => b.addEventListener('click', () => { const x = byNum.get(b.dataset.num); if (x) { showTab('scan'); show(x, { quiet: true }); scrollTo(0, 0); } }));
    $('#asetList').querySelectorAll('[data-cull]').forEach(b => b.addEventListener('click', async () => {
      const x = byNum.get(b.dataset.cull); if (!x) return;
      const r = rows.find(y => y.a === x);
      current = x;
      await action('cull', { suggest: r && r.grp === 0 ? 'Fellt vegna arfgerðar' : '' });
      renderAset();
    }));
    $('#asetSummary').querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', () => { aset.n[nKey] = Math.max(0, Math.min(rows.length, N + Number(b.dataset.n))); renderAset(); }));
    $('#asetSummary').querySelectorAll('[data-csort]').forEach(b => b.addEventListener('click', () => { aset.csort = b.dataset.csort; renderAset(); }));
  }
  function renderAset() {
    document.querySelector('.asetsort:not(.cullsort)').hidden = aset.sex === 'F';
    const years =[...new Set(domar.map(d => d.ar))].filter(y => domar.filter(d => d.ar === y).length >= 5).sort((a, b) => b - a);
    const ys = $('#asetYear');
    if (!years.length) { $('#asetList').innerHTML = '<li class="hint">Engir lambadómar í gögnunum. Dómar haustsins koma úr Fjárvís (töflunni domar).</li>'; $('#asetSummary').innerHTML = ''; return; }
    if (!aset.year || !years.includes(aset.year)) aset.year = years[0];
    ys.innerHTML = years.map(y => `<option value="${y}"${y === aset.year ? ' selected' : ''}>Haust ${y}</option>`).join('');
    document.querySelectorAll('.asetsex [data-sex]').forEach(b => b.classList.toggle('on', b.dataset.sex === aset.sex));
    document.querySelectorAll('.asetsort [data-sort]').forEach(b => b.classList.toggle('on', b.dataset.sort === aset.sort));
    if (aset.sex === 'F') return renderCull();
    const Y = aset.year, sex = aset.sex, isG = sex === 'G';
    const { rows, decided } = asetCohort(Y, sex);
    // Fjöldi til ásetningar: valið í þessu tæki, annars það sem var sett á (ef slátrun er búin), annars sami fjöldi og í fyrra
    const nKey = `${Y}${sex}`;
    if (aset.n[nKey] == null) {
      const prev = asetCohort(Y - 1, sex);
      aset.n[nKey] = decided ? rows.filter(r => r.d.stada === 'Lifandi').length
        : prev.decided ? prev.rows.filter(r => r.d.stada === 'Lifandi').length : Math.round(rows.length * (isG ? 0.6 : 0.2));
    }
    const N = Math.max(0, Math.min(rows.length, aset.n[nKey]));
    let k = 0; for (const r of rows) { r.rec = !r.gate && k < N; if (r.rec) k++; }
    const anyPick = rows.some(r => r.pick != null);
    const chosen = rows.filter(r => anyPick ? r.pick === true : r.rec);
    // Áhrif á riðuáætlun: lifandi gripir sem ekki eru úr þessum árgangi + valin lömb
    const pool = live.filter(a => a.sex === (isG ? 'Ær' : 'Hrútur') && a.year !== String(Y));
    const good = isG ? ['VV', 'VMV', 'V', 'MVMV', 'MV'] : ['VV', 'VMV'];
    const nGood = pool.filter(a => good.includes(riduCat(a).bin)).length + chosen.filter(r => good.includes(r.bin)).length;
    const tot = pool.length + chosen.length, pct = tot ? nGood / tot * 100 : 0, target = isG ? ASET_EWE_PCT(Y) : ASET_RAM_PCT(Y);
    const exAvg = avgOf(chosen.filter(r => r.ex != null), 'ex');
    $('#asetTitle').textContent = `${rows.length} ${isG ? 'gimbrar' : 'hrútlömb'} dæmd${decided ? ` · ${rows.filter(r => r.d.stada === 'Lifandi').length} sett á` : ''}`;
    $('#asetSummary').innerHTML = `
      <div class="hrow"><span class="lbl">${isG ? 'Gimbrar' : 'Hrútlömb'} til ásetningar</span>
        <span class="stepper"><button type="button" data-n="-1" aria-label="Færri">−</button><b>${N}</b><button type="button" data-n="1" aria-label="Fleiri">+</button></span></div>
      <div class="hrow"><span class="lbl">${anyPick ? `Valin: <b>${chosen.length}</b>` : `Tillaga: <b>${chosen.length}</b> efstu`}${exAvg != null ? ` · kynbótamat foreldra ${fmtB(exAvg)}` : ''}</span>
        ${anyPick ? '<button type="button" class="linkbtn" data-clear>Hreinsa val</button>' : ''}</div>
      <div class="hrow"><span class="lbl">${isG ? 'Ær með V eða MV' : 'Hrútar V/V eða V/MV'} eftir ásetningu</span><span class="cnt ${pct > target ? 'ok' : 'bad'}">${pct1(pct)}${target ? ` · markmið &gt;${target}%` : ''}</span></div>
      <div class="rpbar"><div class="fill ${pct > target ? 'ok' : 'bad'}" style="width:${Math.min(100, pct)}%"></div>${target ? `<i style="left:${target}%"></i>` : ''}</div>`;
    const srt = { score: (p, q) => q.S - p.S, omv: (p, q) => (q.d.omvodvi ?? -1) - (p.d.omvodvi ?? -1), blup: (p, q) => (q.ex ?? -1) - (p.ex ?? -1),
      rida: (p, q) => ((RIDU_BONUS[q.bin] ?? 0) - (RIDU_BONUS[p.bin] ?? 0)) || q.S - p.S }[aset.sort];
    const nf = v => v == null ? '–' : String(Math.round(v * 10) / 10).replace('.', ',');
    $('#asetList').innerHTML = rows.slice().sort(srt).map(r => {
      const d = r.d, on = anyPick ? r.pick === true : r.rec;
      return `<li class="asetrow${on ? ' on' : ''}${r.gate ? ' gate' : ''}" data-id="${d.id}">
        <div class="asettop">
          <span class="asetrank">${r.rank}</span>
          <span class="asetname"><strong>${esc(r.lnum || d.gripur)}</strong>${r.own ? ` <button type="button" class="plink" data-num="${esc(r.own.num)}">${esc(label(r.own))} ›</button>` : ''}
            <small>${esc(d.fadir || '?')} × ${esc(d.modir || '?')}</small></span>
          <span class="gchip" style="background:${binColor(r.bin)};color:#fff">${esc(binLabel(r.bin))}</span>
          <span class="asetscore ${r.score >= 65 ? 'b3' : r.score >= 55 ? 'b2' : r.score >= 45 ? 'b1' : 'b0'}">${r.score}</span>
          <button type="button" class="asetpick${on ? ' on' : ''}" data-pick="${d.id}" aria-label="${on ? 'Hætta við' : 'Velja til ásetningar'}">${on ? '✓' : '+'}</button>
        </div>
        <div class="sub">Ómv ${nf(d.omvodvi)} · ómf ${nf(d.omfita)} · lögun ${nf(d.logun)} · læri ${nf(d.laeri)} · ${nf(d.lifthungi)} kg</div>
        <div class="sub">Foreldrar ${fmtB(r.ex)}${r.sb?.heild != null || r.db?.heild != null ? ` (hr ${fmtB(r.sb?.heild)} · ær ${fmtB(r.db?.heild)})` : ''}${r.damFrj != null ? ` · frjósemi móður ${fmtB(r.damFrj)}` : ''}${r.damKg != null ? ` · lömb móður ${r.damKg >= 0 ? '+' : ''}${kgTxt(r.damKg)} kg` : ''}${r.ownBl?.heild != null ? ` · eigið mat ${fmtB(r.ownBl.heild)}` : ''}</div>
        ${r.F >= 0.01 ? `<div class="sub"><span class="kpi f-${fCls(r.F)}" style="display:inline-block;padding:0 6px"><small>Skyldl.</small> <b>${fTxt(r.F)}</b></span></div>` : ''}
        ${r.gate ? '<div class="kinwarn">Ekki hrútsefni skv. riðuáætlun (þarf V/V eða V/MV)</div>' : ''}
        ${decided ? `<div class="sub">${d.stada === 'Lifandi' ? '✔ Sett á' : 'Ekki sett á'}</div>` : ''}
      </li>`; }).join('');
    $('#asetList').querySelectorAll('.plink[data-num]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); const a = byNum.get(b.dataset.num); if (a) { showTab('scan'); show(a, { quiet: true }); scrollTo(0, 0); } }));
    $('#asetList').querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
      const r = rows.find(x => String(x.d.id) === b.dataset.pick); if (!r) return;
      const cur = anyPick ? r.pick === true : r.rec;
      if (!anyPick) for (const x of rows) if (x.rec && x !== r) ops.addEvent({ num: asetKey(x.d), eid: '' }, 'aset', '1');   // fyrsta breyting: tillagan verður að vali
      ops.addEvent({ num: asetKey(r.d), eid: '' }, 'aset', cur ? '0' : '1');
      renderAset();
    }));
    $('#asetSummary').querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', () => { aset.n[nKey] = Math.max(0, Math.min(rows.length, N + Number(b.dataset.n))); renderAset(); }));
    $('#asetSummary').querySelector('[data-clear]')?.addEventListener('click', () => {
      if (!confirm('Hreinsa valið og fara aftur í tillöguna?')) return;
      for (const r of rows) if (r.pick != null) ops.addEvent({ num: asetKey(r.d), eid: '' }, 'aset', '');
      renderAset();
    });
  }
  on('#asetYear', 'change', e => { aset.year = Number(e.target.value); renderAset(); });
  document.querySelectorAll('.asetsex [data-sex]').forEach(b => b.addEventListener('click', () => { aset.sex = b.dataset.sex; renderAset(); }));
  document.querySelectorAll('.asetsort [data-sort]').forEach(b => b.addEventListener('click', () => { aset.sort = b.dataset.sort; renderAset(); }));

  // ---------- Gripalisti (eins og Gripaleit í Fjárvís) ----------
  const herdView = { q: '', status: 'live', sex: '', year: '', geno: '', lambs: '', kg: '', blup: '', sort: 'num', dir: 1 };
  const HERD_RESET = { q: '', status: 'live', sex: '', year: '', geno: '', lambs: '', kg: '', blup: '' };
  // "a-b", "a-" eða "-b" → bil (b ekki með fyrir kg, með fyrir fjölda)
  const inRange = (v, spec, inclusiveTop) => { const [lo, hi] = spec.split('-'); return (lo === '' || v >= Number(lo)) && (hi === '' || hi === undefined || (inclusiveTop ? v <= Number(hi) : v < Number(hi))); };
  const GENO_ORDER = { rr: 0, r: 1, t: 2, other: 3, wild: 4, none: 5 };
  const genoKey = g => /V/.test(g || '') ? 'v' : genoClass(g);
  function openHerd(preset = {}) {
    Object.assign(herdView, HERD_RESET, preset);
    showTab('herd');
  }
  function renderHerd() {
    const own = a => /^\d\d-\d\d\d$/.test(a.num) && a.status !== OTHER_FARM;
    const base = DATA.animals.filter(own);
    const years = [...new Set(base.map(a => a.year).filter(Boolean))].sort((a, b) => b - a);
    const ys = $('#herdYear'); const keepY = herdView.year;
    ys.innerHTML = '<option value="">Öll ár</option>' + years.map(y => `<option value="${esc(y)}">${esc(y)}</option>`).join('');
    ys.value = keepY;
    $('#herdQ').value = herdView.q; $('#herdStatus').value = herdView.status; $('#herdSex').value = herdView.sex; $('#herdGeno').value = herdView.geno;
    $('#herdLambs').value = herdView.lambs; $('#herdKg').value = herdView.kg; $('#herdBlup').value = herdView.blup;
    const hOf = a => (blupOf(a) || {}).heild ?? null;
    // Fjöldi lamba undan hverjum grip (móðir eða faðir): líflömb + sláturlömb + dauð lömb
    const LC = new Map(); const lc = n => { if (!LC.has(n)) LC.set(n, { tot: 0, dead: 0, kgS: 0, kgN: 0, gS: 0, gN: 0 }); return LC.get(n); };
    const addL = (ref, dead, s) => { const n = numOf(ref); if (!n) return; const o = lc(n); o.tot++; if (dead) o.dead++;
      if (s && s.kg != null) { o.kgS += s.kg; o.kgN++; } if (s && s.gerd != null) { o.gS += s.gerd; o.gN++; } };
    for (const s of slaughter) if (s.tegund === 'lamb') { addL(s.modir, false, s); addL(s.fadir, false, s); }
    for (const x of lambDeaths) { addL(x.modir, true); addL(x.fadir, true); }
    for (const x of base) { addL(x.dam); addL(x.sire); }
    const lambsOf = a => LC.get(a.num) || { tot: 0, dead: 0, kgN: 0, gN: 0 };
    const kgOf = a => { const o = lambsOf(a); return o.kgN ? o.kgS / o.kgN : null; };
    const q = herdView.q.trim().toLowerCase();
    let rows = base.filter(a =>
      (herdView.status === 'all' || (herdView.status === 'live' ? a.status === 'Lifandi' : a.status !== 'Lifandi')) &&
      (!herdView.sex || (herdView.sex === 'other' ? a.sex !== 'Ær' && a.sex !== 'Hrútur' : a.sex === herdView.sex)) &&
      (!herdView.year || a.year === herdView.year) &&
      (!herdView.geno || genoKey(a.geno) === herdView.geno) &&
      (!q || `${a.num} ${vidOf(a.num)} ${a.name} ${a.sire} ${a.dam}`.toLowerCase().includes(q)) &&
      (!herdView.lambs || (herdView.lambs === 'dead' ? lambsOf(a).dead > 0 : herdView.lambs === 'nodead' ? lambsOf(a).tot > 0 && !lambsOf(a).dead : inRange(lambsOf(a).tot, herdView.lambs, true))) &&
      (!herdView.kg || (kgOf(a) != null && inRange(kgOf(a), herdView.kg, false))) &&
      (!herdView.blup || (herdView.blup === 'none' ? hOf(a) == null : hOf(a) != null && inRange(hOf(a), herdView.blup, false))));
    const k = herdView.sort, d = herdView.dir;
    const val = a => k === 'geno' ? (genoKey(a.geno) === 'v' ? 6 : GENO_ORDER[genoClass(a.geno)] ?? 9) : k === 'year' ? Number(a.year) || 0 : k === 'lambs' ? lambsOf(a).tot : k === 'kg' ? (kgOf(a) ?? -1) : k === 'blup' ? (hOf(a) ?? -1) : String(a[k] || '');
    rows.sort((x, y) => { const p = val(x), r = val(y); return (p < r ? -1 : p > r ? 1 : 0) * d || x.num.localeCompare(y.num); });
    document.querySelectorAll('.herdtable th').forEach(th => { th.classList.toggle('sorted', th.dataset.sort === k); th.dataset.dir = th.dataset.sort === k ? (d > 0 ? '↑' : '↓') : ''; });
    $('#herdCount').textContent = `${rows.length} gripir`;
    const pl = ref => { const n = numOf(ref); const nm = String(ref || '').split(' ').slice(1).join(' ');
      return ref ? `<span class="hn">${esc(n)}</span>${nm ? `<span class="hs">${esc(nm)}</span>` : ''}` : '–'; };
    $('#herdBody').innerHTML = rows.map(a => `<tr data-num="${esc(a.num)}"${a.status !== 'Lifandi' ? ' class="dead"' : ''}>
      <td><span class="hn">${esc(a.num)}</span>${a.name ? `<span class="hs">${esc(a.name)}</span>` : ''}</td>
      <td><span class="gchip ${genoInfo(a.geno).cls}">${esc(a.geno || '–')}</span></td>
      <td>${pl(a.sire)}</td><td>${pl(a.dam)}</td>
      <td class="lc">${(o => o.tot ? `<span class="hn">${o.tot}</span>${o.dead ? `<span class="hs dead" title="${o.dead} dauð">† ${o.dead}</span>` : ''}` : '–')(lambsOf(a))}</td>
      <td class="lc">${(o => o.kgN ? `<span class="hn">${kgTxt(o.kgS / o.kgN)}</span><span class="hs">${o.gN ? gerdTxt(o.gS / o.gN) : ''} · ${o.kgN}</span>` : '–')(lambsOf(a))}</td>
      <td class="lc">${(b => b && b.heild != null ? `<span class="hn blv ${blCls(b.heild)}">${fmtB(b.heild)}</span><span class="hs">${b.frjosemi != null ? 'frj ' + fmtB(b.frjosemi) : ''}</span>` : '–')(blupOf(a))}</td></tr>`).join('') || '<tr><td colspan="7" class="hint">Enginn gripur passar við síurnar.</td></tr>';
  }
  on('#herdBody', 'click', e => { const tr = e.target.closest('tr[data-num]'); if (!tr) return; const a = byNum.get(tr.dataset.num); if (a) { showTab('scan'); show(a, { quiet: true }); } });
  document.querySelectorAll('.herdtable th[data-sort]').forEach(th => th.addEventListener('click', () => {
    if (herdView.sort === th.dataset.sort) herdView.dir *= -1; else { herdView.sort = th.dataset.sort; herdView.dir = ['year', 'lambs', 'kg', 'blup'].includes(th.dataset.sort) ? -1 : 1; }
    renderHerd();
  }));
  on('#herdQ', 'input', debounce(e => { herdView.q = e.target.value; renderHerd(); }, 200));
  [['#herdStatus', 'status'], ['#herdSex', 'sex'], ['#herdYear', 'year'], ['#herdGeno', 'geno'], ['#herdLambs', 'lambs'], ['#herdKg', 'kg'], ['#herdBlup', 'blup']].forEach(([s, k]) => on(s, 'change', e => { herdView[k] = e.target.value; renderHerd(); }));
  on('#herdReset', 'click', () => { Object.assign(herdView, HERD_RESET); renderHerd(); });
  // Hæð haussins → CSS, svo fyrirsagnir gripalistans festist rétt undir honum þegar skrunað er
  const setTopbarH = () => document.documentElement.style.setProperty('--topbar-h', $('.topbar').offsetHeight + 'px');
  setTopbarH(); addEventListener('resize', setTopbarH);
  if (window.ResizeObserver) new ResizeObserver(setTopbarH).observe($('.topbar'));

  // ---------- Upphafssíða ----------
  const MONTHS = ['janúar', 'febrúar', 'mars', 'apríl', 'maí', 'júní', 'júlí', 'ágúst', 'september', 'október', 'nóvember', 'desember'];
  const DAYS = ['Sunnudagur', 'Mánudagur', 'Þriðjudagur', 'Miðvikudagur', 'Fimmtudagur', 'Föstudagur', 'Laugardagur'];
  const genoClass = g => !g ? 'none' : g === 'RR' ? 'rr' : g.includes('R') ? 'r' : g.includes('T') ? 't' : /[NCH]/.test(g) ? 'other' : g === '--' ? 'wild' : 'none';
  const GENO_GROUPS = [['rr', 'RR', '#0f6e56'], ['r', 'eitt ARR', '#5dcaa5'], ['t', 'T137', '#97c459'], ['other', 'önnur', '#85b7eb'], ['wild', 'villigerð', '#ef9f27'], ['none', 'óvíst', '#c9c7bd']];

  function listDialog(title, animals, sub = () => '') {
    const dlg = $('#dlg');
    $('#dlgTitle').textContent = title;
    $('#dlgOk').textContent = 'Loka';
    $('#dlgBody').innerHTML = `<ul class="list">${animals.map(a => `<li data-num="${esc(a.num)}"><span>${esc(label(a))} <span class="gchip ${genoInfo(a.geno).cls}">${esc(a.geno || '–')}</span><div class="sub">${sub(a)}</div></span><span>›</span></li>`).join('') || '<li class="empty">Ekkert</li>'}</ul>`;
    $('#dlgBody').querySelectorAll('li[data-num]').forEach(li => li.addEventListener('click', () => {
      const a = byNum.get(li.dataset.num); dlg.close(); if (a) { showTab('scan'); show(a, { quiet: true }); }
    }));
    dlg.onclose = null; dlg.returnValue = ''; dlg.showModal();
  }
  // Ættartré: foreldrar, afar/ömmur og langafar/langömmur. Gripir sem eru í gögnunum eru smellanlegir.
  function openPedigree(a) {
    const MAXG = 3;
    const node = (ref, sex) => {             // ref: strengur "num nafn" úr sire/dam-reit
      const num = numOf(ref);
      const x = num ? byNum.get(num) : null;
      return { ref: ref || '', num, a: x, sex };
    };
    const parentsOf = n => n && n.a ? [node(n.a.sire, 'H'), node(n.a.dam, 'Æ')] : [node('', 'H'), node('', 'Æ')];
    const gens = [[node(a.sire, 'H'), node(a.dam, 'Æ')]];
    for (let g = 1; g < MAXG; g++) gens.push(gens[g - 1].flatMap(parentsOf));
    while (gens.length > 1 && gens[gens.length - 1].every(n => !n.ref)) gens.pop();
    const G = gens.length;
    // Sláturlömb undan hverjum grip (allar slátranir í gögnunum): fjöldi · meðalfallþungi · gerð
    const slBy = { H: new Map(), 'Æ': new Map() };
    for (const s of slaughter) if (s.tegund === 'lamb' && s.kg != null) {
      for (const [k, sx] of [['fadir', 'H'], ['modir', 'Æ']]) { const n = numOf(s[k]); if (n) { const m = slBy[sx]; if (!m.has(n)) m.set(n, []); m.get(n).push(s); } }
    }
    const slStat = (num, sex) => { const l = (slBy[sex] && slBy[sex].get(num)) || []; return l.length ? { n: l.length, kg: avgOf(l, 'kg'), gerd: avgOf(l, 'gerd') } : null; };
    const slLine = st => st ? `<span class="pslat" title="${st.n} sláturlömb · ${kgTxt(st.kg)} kg meðalfallþungi · gerð ${gerdTxt(st.gerd)}">${st.n} · ${kgTxt(st.kg)} · ${gerdTxt(st.gerd)}</span>` : '';
    const card = n => {
      if (!n.ref) return `<div class="pcard empty"><span class="psex ${n.sex === 'H' ? 'm' : 'f'}"></span><span class="pnum">óþekkt</span></div>`;
      const x = n.a, name = x ? x.name : n.ref.split(' ').slice(1).join(' ');
      const geno = x && x.geno ? `<span class="gchip ${genoInfo(x.geno).cls}">${esc(x.geno)}</span>` : '';
      // Sæðingarhrútar: "sæð.stöð"; annars fæðingarbú (fyrri hluti "fæðingarbú/núverandi bú"), ekki sýnt ef það er heimabúið
      const farmShort = !x || !x.farm ? '' : /Sæðingastöð$/.test(x.farm) ? 'sæð.stöð' : (b => b === HOME_FARM ? '' : b)(x.farm.split('/')[0]);
      const sub = x ? (x.status === 'Sæðingarhrútur' ? 'sæðingarhr.' : farmShort || (x.year ? `f. ${x.year}` : '')) : '';
      return `<${x ? `button type="button" data-num="${esc(x.num)}"` : 'div'} class="pcard${x ? ' known' : ''}">
        <span class="psex ${n.sex === 'H' ? 'm' : 'f'}"></span>
        <span class="pnum">${esc(n.num)}</span>${name ? `<span class="pname">${esc(name)}</span>` : ''}
        ${geno || sub ? `<span class="pmeta">${geno}${sub ? `<small>${esc(sub)}</small>` : ''}</span>` : ''}
        ${slLine(slStat(n.num, n.sex))}</${x ? 'button' : 'div'}>`;
    };
    const tree = (g, i) => `<div class="pn">${card(gens[g][i])}${g + 1 < G ? `<div class="pp">${tree(g + 1, i * 2)}${tree(g + 1, i * 2 + 1)}</div>` : ''}</div>`;
    const kids = [...byNum.values()].filter(x => x.num !== a.num && (numOf(x.sire) === a.num || numOf(x.dam) === a.num) && (x.status === 'Lifandi' || x.status === 'Lamb'));
    const fewDead = DATA.animals.filter(x => x.status && x.status !== 'Lifandi').length < 20;
    const dlg = $('#dlg');
    $('#dlgTitle').textContent = `Ættartré – ${label(a)}`;
    $('#dlgOk').textContent = 'Loka';
    $('#dlgBody').innerHTML = `
      <div class="pedhead"><span class="gchip ${genoInfo(a.geno).cls}">${esc(a.geno || '–')}</span> ${esc(a.sex || '')}${a.year ? ` · f. ${esc(a.year)}` : ''}${(st => st ? ` · <span class="pslat inline">${st.n} sláturlömb · ${kgTxt(st.kg)} kg · ${gerdTxt(st.gerd)}</span>` : '')(slStat(a.num, a.sex === 'Ær' ? 'Æ' : 'H'))}</div>
      <div class="pedwrap"><div class="ped g${G}"><div class="pp root">${tree(0, 0)}${tree(0, 1)}</div></div></div>
      <div class="pedlegend"><span><span class="psex m"></span> hrútur</span><span><span class="psex f"></span> ær</span>${slaughter.length ? '<span><span class="pslat inline">12 · 18,4 · U</span> sláturlömb undan grip · meðalfallþungi (kg) · gerð</span>' : ''}<span>Ýttu á grip til að opna hann</span></div>
      ${kids.length ? `<div class="field"><div class="fl">Afkvæmi á lífi (${kids.length})</div>
        <div class="kids">${kids.sort((p, q) => String(q.year || q.birth || '').localeCompare(String(p.year || p.birth || ''))).map(k => `<button type="button" data-num="${esc(k.num)}">${esc(label(k))} <span class="gchip ${genoInfo(k.geno).cls}">${esc(k.geno || '–')}</span></button>`).join('')}</div></div>` : ''}
      ${fewDead ? '<p class="hint small">Gögnin úr Fjárvís ná bara yfir gripi á lífi, svo forfeður sem eru fallnir sjást án foreldra.</p>' : ''}`;
    $('#dlgBody').querySelectorAll('[data-num]').forEach(b => b.addEventListener('click', () => {
      const x = byNum.get(b.dataset.num); if (!x) return;
      dlg.classList.remove('peddlg'); dlg.close(); showTab('scan'); show(x, { quiet: true });
    }));
    dlg.classList.add('peddlg');
    if (!dlg.dataset.pedHook) { // fjarlægja breiða útlitið um leið og glugginn lokast, hvernig sem honum er lokað
      dlg.dataset.pedHook = '1';
      new MutationObserver(() => { if (!dlg.open) dlg.classList.remove('peddlg'); }).observe(dlg, { attributes: true, attributeFilter: ['open'] });
    }
    dlg.onclose = null; dlg.returnValue = ''; dlg.showModal();
  }
  function openMore() {
    const dlg = $('#dlg');
    $('#dlgTitle').textContent = 'Meira';
    $('#dlgOk').textContent = 'Loka';
    $('#dlgBody').innerHTML = `<div class="menu">
      <button type="button" data-go="count">Talning <span>${Object.keys(session.scanned).length} / ${live.length}</span></button>
      <button type="button" data-go="alerts">Viðvaranir <span>${Object.keys(alerts).length}</span></button>
      <button type="button" data-go="events">Atburðir <span>${events.filter(e => !HIDDEN_EVENTS.has(e.type)).length}</span></button>
      <button type="button" data-go="aset">Ásetning <span>›</span></button>
      <button type="button" data-go="stats">Ársyfirlit <span>›</span></button>
      <button type="button" data-fjd>Fjárvís-skrár <span>${fjxPending() || '›'}</span></button>
      <button type="button" data-go="scan">Leit og skönnun <span>›</span></button></div>`;
    $('#dlgBody').querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => { dlg.close(); showTab(b.dataset.go); }));
    $('#dlgBody').querySelector('[data-fjd]').addEventListener('click', fjarvisDialog);
    dlg.onclose = null; dlg.returnValue = ''; dlg.showModal();
  }

  // ---------- Ársyfirlit: slátrun, lambadauði, heimtur af fjalli, ending áa og samanburður á milli ára ----------
  // Reiknað á einum stað: forsíðan sýnir aðeins lykiltölurnar (kp), spjöldin sjálf eru á skjánum „Ársyfirlit“ (renderStats).
  function yearStats() {
    const now = new Date();
    const ewes = live.filter(a => a.sex === 'Ær');
    // Samanburður á milli ára: (1) riðuvernd eftir árgöngum, (2) sauðburðarár á móti ári.
    const cohorts = {};
    for (const a of live) { const y = Number(a.year); if (!y) continue; const c = cohorts[y] = cohorts[y] || { n: 0 }; c.n++; const k = genoClass(a.geno); c[k] = (c[k] || 0) + 1; }
    const cohortYears = Object.keys(cohorts).map(Number).sort((a, b) => a - b).filter(y => cohorts[y].n >= 3);
    const pctR = c => Math.round(((c.rr || 0) + (c.r || 0)) / c.n * 100);
    const cohortRows = cohortYears.map(y => { const c = cohorts[y];
      return `<div class="yrow"><span class="yy">${y}</span>
        <div class="stack sm">${GENO_GROUPS.map(([k, , col]) => c[k] ? `<div style="width:${c[k] / c.n * 100}%;background:${col}"></div>` : '').join('')}</div>
        <span class="yp"><b>${pctR(c)}%</b><span class="lbl"> · ${c.n}</span></span></div>`; }).join('');
    const trend = cohortYears.length >= 2 ? pctR(cohorts[cohortYears[cohortYears.length - 1]]) - pctR(cohorts[cohortYears[0]]) : 0;

    const seasons = {};   // eftir sauðburðarári: fang í nóv–des → sauðburður næsta vor (seasonOf)
    const S = y => (seasons[y] = seasons[y] || { mated: new Set(), fetus: new Map(), births: 0, lambs: 0 });
    for (const x of matings) if (x.date) S(seasonOf(x.date)).mated.add(x.ewe);
    for (const e of events.filter(e => e.type === 'fetus')) { const s = S(seasonOf(e.ts)); const prev = s.fetus.get(e.num); if (!prev || prev.ts < e.ts) s.fetus.set(e.num, e); }
    for (const b of births) if (b.date) { const s = S(Number(b.date.slice(0, 4))); s.births++; s.lambs += b.lambs.length; }
    const seasonYears = Object.keys(seasons).map(Number).sort((a, b) => b - a).slice(0, 5);
    const dash = v => v ? v : '–';
    const seasonRows = seasonYears.map(y => { const s = seasons[y]; const exp = [...s.fetus.values()].reduce((t, f) => t + Number(f.value), 0);
      return `<tr><td>${y}</td><td>${dash(s.mated.size)}</td><td>${dash(exp)}</td><td>${dash(s.lambs)}</td><td>${s.births ? (s.lambs / s.births).toFixed(2).replace('.', ',') : '–'}</td></tr>`; }).join('');

    const compare = `<div class="hcard" id="compareCard"><div class="hrow"><h3>Samanburður á milli ára</h3>${cohortYears.length >= 2 ? `<span class="cnt ${trend > 0 ? 'ok' : trend < 0 ? 'bad' : 'none'}">${trend > 0 ? '+' : ''}${trend} prósentustig</span>` : ''}</div>
      <div class="lbl" style="margin:6px 0 4px">Hlutfall með ARR eftir fæðingarárgangi (lifandi gripir)</div>
      <div class="years">${cohortRows || '<p class="lbl">Engin gögn um fæðingarár.</p>'}</div>
      <div class="lbl" style="margin:12px 0 4px">Eftir sauðburðarári</div>
      ${seasonRows ? `<table class="ytable"><thead><tr><th>Ár</th><th>Fengnar</th><th>Fóstur</th><th>Fædd lömb</th><th>Lömb/á</th></tr></thead><tbody>${seasonRows}</tbody></table>`
        : '<p class="lbl" style="margin:4px 0">Fyllist út þegar fang, fósturtalning og burður eru skráð – þá sést samanburður við fyrri ár.</p>'}</div>`;

    // Ending áa: aldur (vetur = dánarár − fæðingarár) og orsakir brottfalls, úr afdrifum Fjárvís.
    const nowY = now.getFullYear();
    const gone = DATA.animals.filter(a => a.sex === 'Ær' && a.status === 'Dautt' && a.died && Number(a.year) && a.afdrif !== 'Felldur úr kerfi')
      .map(a => ({ a, y: Number(a.died.slice(0, 4)), age: Number(a.died.slice(0, 4)) - Number(a.year) }));
    const last5 = gone.filter(g => g.y > nowY - 5), last10 = gone.filter(g => g.y > nowY - 10);
    const mean = l => l.length ? l.reduce((s, g) => s + g.age, 0) / l.length : 0;
    const f1 = v => v.toFixed(1).replace('.', ',');
    const adultEwes = ewes.filter(e => Number(e.year) && nowY - Number(e.year) >= 1);   // án ásettra gimbra ársins
    const liveEweAge = adultEwes.length ? adultEwes.reduce((s, e) => s + (nowY - Number(e.year)), 0) / adultEwes.length : 0;
    const old6 = last5.length ? Math.round(last5.filter(g => g.age >= 6).length / last5.length * 100) : 0;
    const ageBins = Array.from({ length: 10 }, (_, i) => last10.filter(g => (i === 9 ? g.age >= 10 : g.age === i + 1)).length);
    const maxBin = Math.max(1, ...ageBins);
    const CAUSES = [['slatr', 'Slátrað', '#7a9a86', /^Slátrað/], ['burd', 'Burður', '#ef9f27', /burð/i], ['afv', 'Afvelta', '#d85a4a', /afvelta/i],
      ['fjall', 'Fjall', '#85b7eb', /fjall/i], ['sjuk', 'Sjúkdómar', '#9b7bc4', /júgur|doða|fóður|bráðapest|öndunar|riðu/i], ['ann', 'Annað', '#c9c7bd', /./]];
    const causeOf = f => (CAUSES.find(c => c[3].test(f || '')) || CAUSES[CAUSES.length - 1])[0];   // óskráð afdrif → „Annað“
    const cc = {}; for (const g of last5) { const k = causeOf(g.a.afdrif); cc[k] = (cc[k] || 0) + 1; }
    const yearsBack = [...new Set(gone.map(g => g.y))].sort((a, b) => b - a).slice(0, 6);
    // Öll afdrif Fjárvís síðustu 10 ár: fjöldi og meðalaldur
    const fateMap = {}; for (const g of last10) { const f = g.a.afdrif || 'Óskráð'; (fateMap[f] = fateMap[f] || []).push(g); }
    const fateRows = Object.entries(fateMap).sort((p, q) => q[1].length - p[1].length)
      .map(([f, l]) => `<tr><td><i style="background:${CAUSES.find(c => c[0] === causeOf(f))[2]}"></i>${esc(f)}</td><td>${l.length}</td><td>${f1(mean(l))}</td></tr>`).join('');
    // Ástæður förgunar skráðar í appinu (nýjasta skráning á hverjum grip)
    const cullBy = new Map(); for (const e of events.filter(e => e.type === 'cull')) { const p = cullBy.get(e.num); if (!p || p.ts < e.ts) cullBy.set(e.num, e); }
    const culls = [...cullBy.values()];
    const cullCount = {}; for (const e of culls) { const r = cullReason(e.value); cullCount[r] = (cullCount[r] || 0) + 1; }
    const maxCull = Math.max(1, ...Object.values(cullCount));
    const cullHtml = culls.length
      ? `<div class="cullbars">${Object.entries(cullCount).sort((p, q) => q[1] - p[1]).map(([r, n]) => `<button type="button" class="cbar" data-cullreason="${esc(r)}"><span>${esc(r)}</span><div><div style="width:${n / maxCull * 100}%"></div></div><b>${n}</b></button>`).join('')}</div>`
      : '<p class="lbl" style="margin:4px 0">Engin skráð enn. Ýttu á <b>Förgun</b> á spjaldi kindar til að skrá ástæðu – þá safnast hér yfirlit.</p>';
    const ending = gone.length || culls.length ? `<div class="hcard" id="endingCard"><div class="hrow"><h3>Ending áa</h3><span class="cnt ok">${f1(mean(last5))} vetra</span></div>
      <div class="kpis">
        <div><b>${f1(mean(last5))}</b><span class="lbl">meðalaldur við brottfall (5 ár)</span></div>
        <div><b>${old6}%</b><span class="lbl">náðu 6 vetrum eða meira</span></div>
        <div><b>${f1(liveEweAge)}</b><span class="lbl">meðalaldur fullorðinna áa á lífi</span></div>
      </div>
      <div class="lbl" style="margin:12px 0 4px">Aldur við brottfall, síðustu 10 ár (${last10.length} ær)</div>
      <div class="agebars">${ageBins.map((n, i) => `<div class="ab"><span class="abn">${n || ''}</span><div style="height:${Math.round(n / maxBin * 100)}%"></div><span class="abl">${i === 9 ? '10+' : i + 1}</span></div>`).join('')}</div>
      <div class="lbl" style="margin:12px 0 4px">Orsakir brottfalls, síðustu 5 ár (${last5.length} ær)</div>
      <div class="stack">${CAUSES.map(([k, , c]) => cc[k] ? `<div style="width:${cc[k] / last5.length * 100}%;background:${c}"></div>` : '').join('')}</div>
      <div class="legend">${CAUSES.map(([k, t, c]) => `<span><i style="background:${c}"></i>${t} ${cc[k] || 0}</span>`).join('')}</div>
      <details class="fates"><summary>Öll afdrif síðustu 10 ár</summary>
        <table class="ytable ftable"><thead><tr><th>Afdrif</th><th>Fjöldi</th><th>Meðalaldur</th></tr></thead><tbody>${fateRows}</tbody></table></details>
      <div class="lbl" style="margin:12px 0 4px">Ástæður förgunar – skráðar í appinu${culls.length ? ` (${culls.length})` : ''}</div>
      ${cullHtml}
      <div class="lbl" style="margin:12px 0 4px">Eftir árum – ýttu á ár til að sjá ærnar</div>
      <div class="years">${yearsBack.map(y => { const l = gone.filter(g => g.y === y); const m2 = mean(l);
        return `<button type="button" class="yrow ybtn" data-endyear="${y}"><span class="yy">${y}</span><div class="mbar"><div style="width:${Math.min(100, m2 / 10 * 100)}%"></div></div><span class="yp"><b>${f1(m2)}</b><span class="lbl"> · ${l.length}</span></span></button>`; }).join('')}</div>
    </div>` : '';

    // Slátrun: lömb eftir árum, bestu hrútar (afkvæmi) og afurðahæstu ær síðasta hausts
    const slLambs = slaughter.filter(s => s.tegund === 'lamb' && s.kg != null);
    const slYears = [...new Set(slLambs.map(s => s.ar))].sort((a, b) => b - a);
    const slY = slYears[0];
    const inY = y => slLambs.filter(s => s.ar === y);
    const cur = slY ? inY(slY) : [], prev = slYears[1] ? inY(slYears[1]) : [];
    const dKg = cur.length && prev.length ? avgOf(cur, 'kg') - avgOf(prev, 'kg') : null;
    const groupBy = (l, k) => { const m = new Map(); for (const s of l) { const key = numOf(s[k]); if (!key) continue; if (!m.has(key)) m.set(key, { label: s[k], l: [] }); m.get(key).l.push(s); } return [...m.values()]; };
    const topRams = groupBy(cur, 'fadir').filter(g => g.l.length >= 4)
      .sort((p, q) => (avgOf(q.l, 'gerd') - avgOf(p.l, 'gerd')) || (avgOf(q.l, 'kg') - avgOf(p.l, 'kg'))).slice(0, 5);
    const topEwes = groupBy(cur, 'modir').map(g => ({ ...g, sum: g.l.reduce((t, s) => t + s.kg, 0) })).sort((p, q) => q.sum - p.sum).slice(0, 5);
    const slRow = (g, cells) => { const n = numOf(g.label); return `<tr${byNum.has(n) ? ` data-slnum="${esc(n)}"` : ''}><td>${esc(g.label)}</td>${cells}</tr>`; };
    const slaughterCard = slY ? `<div class="hcard" id="slaughterCard"><div class="hrow"><h3>Slátrun haustið ${slY}</h3>${dKg != null ? `<span class="cnt ${dKg >= 0 ? 'ok' : 'bad'}">${dKg >= 0 ? '+' : ''}${kgTxt(dKg)} kg</span>` : ''}</div>
      <div class="kpis">
        <div><b>${cur.length}</b><span class="lbl">lömb slátrað</span></div>
        <div><b>${kgTxt(avgOf(cur, 'kg'))}</b><span class="lbl">kg meðalfallþungi</span></div>
        <div><b>${gerdTxt(avgOf(cur, 'gerd'))} · ${fitaTxt(avgOf(cur, 'fita'))}</b><span class="lbl">gerð · fita (meðaltal)</span></div>
      </div>
      <div class="lbl" style="margin:12px 0 4px">Eftir árum (lömb)</div>
      <table class="ytable"><thead><tr><th>Ár</th><th>Lömb</th><th>Fallþ.</th><th>Gerð</th><th>Fita</th></tr></thead><tbody>
        ${slYears.slice(0, 8).map(y => { const l = inY(y); return `<tr><td>${y}</td><td>${l.length}</td><td>${kgTxt(avgOf(l, 'kg'))}</td><td>${gerdTxt(avgOf(l, 'gerd'))}</td><td>${fitaTxt(avgOf(l, 'fita'))}</td></tr>`; }).join('')}</tbody></table>
      ${topRams.length ? `<div class="lbl" style="margin:12px 0 4px">Hrútar – sláturlömb ${slY} (4+ lömb, bestu gerð efst)</div>
        <table class="ytable sltable"><thead><tr><th>Faðir</th><th>Lömb</th><th>Fallþ.</th><th>Gerð</th></tr></thead><tbody>
        ${topRams.map(g => slRow(g, `<td>${g.l.length}</td><td>${kgTxt(avgOf(g.l, 'kg'))}</td><td>${gerdTxt(avgOf(g.l, 'gerd'))}</td>`)).join('')}</tbody></table>` : ''}
      ${topEwes.length ? `<div class="lbl" style="margin:12px 0 4px">Afurðahæstu ærnar ${slY} (samtals fallþungi lamba)</div>
        <table class="ytable sltable"><thead><tr><th>Móðir</th><th>Lömb</th><th>Samtals</th><th>Gerð</th></tr></thead><tbody>
        ${topEwes.map(g => slRow(g, `<td>${g.l.length}</td><td>${kgTxt(g.sum)}</td><td>${gerdTxt(avgOf(g.l, 'gerd'))}</td>`)).join('')}</tbody></table>` : ''}
    </div>` : '';

    // Lambadauði eftir árum: dauð lömb / (líflömb fædd á búinu + sláturlömb + dauð lömb)
    const ownBorn = a => /^\d\d-\d\d\d$/.test(a.num) && (a.status === 'Lifandi' || a.status === 'Dautt') && (!a.farm || a.farm.split('/')[0] === HOME_FARM);
    const LD = {}; const LDy = y => (LD[y] = LD[y] || { dead: [], sl: 0, kept: 0 });
    for (const d of lambDeaths) if (d.ar) LDy(d.ar).dead.push(d);
    for (const s of slaughter) if (s.tegund === 'lamb') LDy(s.ar).sl++;
    for (const a of DATA.animals) if (ownBorn(a) && Number(a.year)) LDy(Number(a.year)).kept++;
    const ldYears = Object.keys(LD).map(Number).filter(y => LD[y].dead.length && LD[y].sl).sort((a, b) => b - a);
    const ldTot = y => LD[y].dead.length + LD[y].sl + LD[y].kept;
    const ldPct = y => LD[y].dead.length / ldTot(y) * 100;
    const pctTxt = v => v.toFixed(1).replace('.', ',') + '%';
    const DCAT = [['vor', 'Að vori', '#d85a4a', /vori/], ['sumar', 'Um sumar', '#ef9f27', /sumar/], ['haust', 'Að hausti', '#9b7bc4', /hausti/], ['fjall', 'Vantar af fjalli', '#85b7eb', /fjall/i]];
    const dcat = f => (DCAT.find(c => c[3].test(f || '')) || DCAT[0])[0];
    const ldLast5 = ldYears.slice(0, 5).flatMap(y => LD[y].dead);
    const dc = {}; for (const d of ldLast5) { const k = dcat(d.afdrif); dc[k] = (dc[k] || 0) + 1; }
    const ldMax = Math.max(1, ...ldYears.slice(0, 10).map(ldPct));
    const ldAvg5 = ldYears.slice(0, 5).length ? ldYears.slice(0, 5).reduce((s, y) => s + LD[y].dead.length, 0) / ldYears.slice(0, 5).reduce((s, y) => s + ldTot(y), 0) * 100 : 0;
    const ldY = ldYears[0];
    const lambDeathCard = ldY ? `<div class="hcard" id="lambDeathCard"><div class="hrow"><h3>Lambadauði ${ldY}</h3><span class="cnt ${ldPct(ldY) <= ldAvg5 ? 'ok' : 'bad'}">${pctTxt(ldPct(ldY))}</span></div>
      <div class="kpis">
        <div><b>${LD[ldY].dead.length}</b><span class="lbl">lömb dauð eða vantar af ${ldTot(ldY)}</span></div>
        <div><b>${LD[ldY].dead.filter(d => dcat(d.afdrif) === 'fjall').length}</b><span class="lbl">vantar af fjalli</span></div>
        <div><b>${pctTxt(ldAvg5)}</b><span class="lbl">meðaltal síðustu 5 ára</span></div>
      </div>
      <div class="lbl" style="margin:12px 0 4px">Orsakir, síðustu 5 ár (${ldLast5.length} lömb)</div>
      <div class="stack">${DCAT.map(([k, , c]) => dc[k] ? `<div style="width:${dc[k] / ldLast5.length * 100}%;background:${c}"></div>` : '').join('')}</div>
      <div class="legend">${DCAT.map(([k, t, c]) => `<span><i style="background:${c}"></i>${t} ${dc[k] || 0}</span>`).join('')}</div>
      <div class="lbl" style="margin:12px 0 4px">Eftir árum – ýttu á ár til að sjá ærnar</div>
      <div class="years">${ldYears.slice(0, 10).map(y => `<button type="button" class="yrow ybtn" data-ldyear="${y}"><span class="yy">${y}</span><div class="mbar dead"><div style="width:${ldPct(y) / ldMax * 100}%"></div></div><span class="yp"><b>${pctTxt(ldPct(y))}</b><span class="lbl"> · ${LD[y].dead.length}/${ldTot(y)}</span></span></button>`).join('')}</div>
      <p class="lbl" style="margin:8px 0 0">Lömb alls = líflömb fædd á búinu + sláturlömb + dauð lömb. Lömb sem aldrei voru skráð í Fjárvís eru ekki talin.</p>
    </div>` : '';

    // Heimtur af fjalli: lömb sem vantar af fjalli / lömb sem fóru á fjall (öll lömb ársins nema þau sem drápust að vori)
    const fjall = y => LD[y].dead.filter(d => dcat(d.afdrif) === 'fjall');
    const onMountain = y => ldTot(y) - LD[y].dead.filter(d => dcat(d.afdrif) === 'vor').length;
    const fjPct = y => onMountain(y) ? fjall(y).length / onMountain(y) * 100 : 0;
    const fjYears = ldYears.slice(0, 10);
    const fjMax = Math.max(1, ...fjYears.map(fjPct));
    const fj5 = fjYears.slice(0, 5);
    const fjAvg5 = fj5.length ? fj5.reduce((s, y) => s + fjall(y).length, 0) / Math.max(1, fj5.reduce((s, y) => s + onMountain(y), 0)) * 100 : 0;
    const fjY = fjYears[0];
    const fjallCard = fjY ? `<div class="hcard" id="fjallCard"><div class="hrow"><h3>Heimtur af fjalli ${fjY}</h3><span class="cnt ${fjPct(fjY) <= fjAvg5 ? 'ok' : 'bad'}">${pctTxt(100 - fjPct(fjY))} heimtust</span></div>
      <div class="kpis">
        <div><b>${pctTxt(fjPct(fjY))}</b><span class="lbl">lamba vantar af fjalli</span></div>
        <div><b>${fjall(fjY).length}</b><span class="lbl">lömb af ${onMountain(fjY)} sem fóru á fjall</span></div>
        <div><b>${pctTxt(fjAvg5)}</b><span class="lbl">vantaði að meðaltali síðustu 5 ár</span></div>
      </div>
      <div class="lbl" style="margin:12px 0 4px">Hlutfall lamba sem vantar – ýttu á ár til að sjá ærnar</div>
      <div class="years">${fjYears.map(y => `<button type="button" class="yrow ybtn" data-fjyear="${y}"><span class="yy">${y}</span><div class="mbar fj"><div style="width:${fjPct(y) / fjMax * 100}%"></div></div><span class="yp"><b>${pctTxt(fjPct(y))}</b><span class="lbl"> · ${fjall(y).length}/${onMountain(y)}</span></span></button>`).join('')}</div>
      <p class="lbl" style="margin:8px 0 0">Lömb sem fóru á fjall = öll skráð lömb ársins nema þau sem drápust að vori.</p>
    </div>` : '';

    const kp = [
      slY ? ['slaughterCard', `Slátrun ${slY}`, `${kgTxt(avgOf(cur, 'kg'))} kg`, `meðalfallþungi · ${cur.length} lömb`] : null,
      ldY ? ['lambDeathCard', `Lambadauði ${ldY}`, pctTxt(ldPct(ldY)), `${LD[ldY].dead.length} af ${ldTot(ldY)} lömbum`] : null,
      fjY ? ['fjallCard', `Heimtur af fjalli ${fjY}`, pctTxt(100 - fjPct(fjY)), `${fjall(fjY).length} lömb vantar`] : null,
      last5.length ? ['endingCard', 'Ending áa', `${f1(mean(last5))} vetra`, 'meðalaldur við brottfall'] : null,
    ].filter(Boolean);
    const wire = el => {
      el.querySelectorAll('[data-fjyear]').forEach(b => b.addEventListener('click', () => {
        const y = Number(b.dataset.fjyear);
        const cnt = new Map(); for (const d of fjall(y)) { const n = numOf(d.modir); if (n) cnt.set(n, (cnt.get(n) || 0) + 1); }
        const moms = [...cnt.keys()].map(n => byNum.get(n)).filter(Boolean).sort((p, q) => cnt.get(q.num) - cnt.get(p.num));
        listDialog(`Vantar af fjalli ${y}: ${fjall(y).length} lömb undan ${cnt.size} ám`, moms, m => `${cnt.get(m.num)} ${cnt.get(m.num) === 1 ? 'lamb' : 'lömb'} vantar`);
      }));
      el.querySelectorAll('[data-ldyear]').forEach(b => b.addEventListener('click', () => {
        const y = Number(b.dataset.ldyear);
        const byMother = new Map(); for (const d of LD[y].dead) { const n = numOf(d.modir); if (!n) continue; if (!byMother.has(n)) byMother.set(n, []); byMother.get(n).push(d); }
        const moms = [...byMother.keys()].map(n => byNum.get(n)).filter(Boolean).sort((p, q) => byMother.get(q.num).length - byMother.get(p.num).length);
        const grp = l => { const m = {}; for (const d of l) { const t = DCAT.find(c => c[0] === dcat(d.afdrif))[1].toLowerCase(); m[t] = (m[t] || 0) + 1; } return Object.entries(m).map(([t, n]) => `${n} ${t}`).join(' · '); };
        listDialog(`Lambadauði ${y}: ${LD[y].dead.length} lömb undan ${byMother.size} ám`, moms, m => esc(grp(byMother.get(m.num))));
      }));
      el.querySelectorAll('[data-slnum]').forEach(tr => tr.addEventListener('click', () => { const a = byNum.get(tr.dataset.slnum); if (a) { showTab('scan'); show(a, { quiet: true }); } }));
      el.querySelectorAll('[data-endyear]').forEach(b => b.addEventListener('click', () => {
        const y = Number(b.dataset.endyear);
        const l = gone.filter(g => g.y === y).sort((p, q) => q.a.died.localeCompare(p.a.died));
        listDialog(`Ær sem féllu frá ${y} (${l.length})`, l.map(g => g.a), a => `${esc(a.afdrif)} ${esc(fmtIsDate(a.died))} · ${vetra(Number(a.died.slice(0, 4)) - Number(a.year), a.sex)}`);
      }));
      const cullSub = a => { const e = cullBy.get(a.num); return e ? `${esc(e.value)} · ${esc(fmtDate(e.ts))}${a.status !== 'Lifandi' ? ' · ' + esc((a.afdrif || a.status).toLowerCase()) : ''}` : ''; };
      el.querySelectorAll('[data-cullreason]').forEach(b => b.addEventListener('click', () => {
        const l = culls.filter(e => cullReason(e.value) === b.dataset.cullreason).map(e => byNum.get(e.num)).filter(Boolean);
        listDialog(`Förgun: ${b.dataset.cullreason} (${l.length})`, l, cullSub);
      }));

    };
    return { cards: [slaughterCard, lambDeathCard, fjallCard, ending, compare].filter(Boolean), kp, wire };
  }
  function renderStats() {
    const el = $('#stats'); if (!el) return;
    const s = yearStats();
    const nav = [['slaughterCard', 'Slátrun'], ['lambDeathCard', 'Lambadauði'], ['fjallCard', 'Heimtur'], ['endingCard', 'Ending'], ['compareCard', 'Milli ára']];
    el.innerHTML = `<div class="sessionhead"><div><div class="label">Ársyfirlit</div><div class="sessionname">Úr gögnum Fjárvís og skráningum í appinu</div></div></div>
      <div class="statnav">${nav.map(([id, t]) => `<button type="button" data-anchor="${id}">${t}</button>`).join('')}</div>
      <div class="hgrid">${s.cards.join('')}</div>`;
    el.querySelectorAll('.statnav [data-anchor]').forEach(b => { const t = document.getElementById(b.dataset.anchor);
      if (!t) b.remove(); else b.addEventListener('click', () => t.scrollIntoView({ behavior: 'smooth' })); });
    if (el.querySelectorAll('.statnav button').length < 2) el.querySelector('.statnav').remove();
    s.wire(el);
  }

  // ---------- Kynbótaframför: meðalkynbótamat ásettra gripa eftir fæðingarári, síðustu 10 árgangar ----------
  // Lesið úr kynbótamati búsins (BL.farm, nýjasta mat úr Fjárvís). Fæðingarár = fyrstu tveir stafir valnúmers.
  const TREND_TRAITS = [['heild', 'Heildareinkunn', 'var(--accent)'], ['skrokk', 'Skrokkgæði', '#ef9f27'], ['frjosemi', 'Frjósemi', '#9b7bc4'], ['mjolk', 'Mjólkurlagni', '#378add']];
  function breedTrend() {
    const by = new Map();
    for (const r of BL.farm.values()) {
      const m = /^(\d\d)-\d{3}$/.exec(r.num || ''); if (!m || r.heild == null) continue;
      const y = Number(m[1]) + (Number(m[1]) > 50 ? 1900 : 2000);
      if (!by.has(y)) by.set(y, []); by.get(y).push(r);
    }
    const ys = [...by.keys()].filter(y => by.get(y).length >= 3).sort((a, b) => a - b);
    if (ys.length < 2) return null;
    const last = ys[ys.length - 1];
    return ys.filter(y => y > last - 10).map(y => { const l = by.get(y), o = { y, n: l.length };
      for (const [k] of TREND_TRAITS) { const v = l.filter(r => r[k] != null).map(r => Number(r[k])).filter(Number.isFinite);
        o[k] = v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; }
      return o; });
  }
  function trendCard() {
    const rows = breedTrend(); if (!rows) return { html: '', wire: () => {} };
    const f1 = v => v == null ? '–' : v.toFixed(1).replace('.', ',');
    let on = store.get('trendTraits', TREND_TRAITS.map(t => t[0])).filter(k => TREND_TRAITS.some(t => t[0] === k));
    if (!on.length) on = ['heild'];
    let sel = rows.length - 1;   // valinn árgangur (sjálfgefið nýjastur)
    const W = 320, H = 170, L = 26, R = 16, T = 8, B = 20;
    const inner = () => {
      const tr = TREND_TRAITS.filter(t => on.includes(t[0]));
      const vals = [100, ...rows.flatMap(o => tr.map(t => o[t[0]]).filter(v => v != null))];
      const step = Math.max(...vals) - Math.min(...vals) > 24 ? 10 : 5;
      const lo = Math.floor((Math.min(...vals) - 1) / step) * step, hi = Math.ceil((Math.max(...vals) + 1) / step) * step;
      const x = i => L + i * (W - L - R) / Math.max(1, rows.length - 1);
      const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
      let g = '';
      for (let v = lo; v <= hi; v += step) g += `<line class="${v === 100 ? 'base' : 'grid'}" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 4}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
      rows.forEach((o, i) => { if ((rows.length - 1 - i) % 2 === 0) g += `<text x="${x(i)}" y="${H - 5}" text-anchor="middle">${o.y}</text>`; });
      g += `<line class="sel" x1="${x(sel)}" x2="${x(sel)}" y1="${T}" y2="${H - B}"/>`;
      for (const [k, , c] of tr) {
        const pts = rows.map((o, i) => o[k] == null ? null : [x(i), y(o[k])]).filter(Boolean);
        g += `<polyline points="${pts.map(p => p.join(',')).join(' ')}" style="fill:none;stroke:${c};stroke-width:${k === 'heild' ? 3 : 2};stroke-linejoin:round;stroke-linecap:round"/>`;
        g += rows.map((o, i) => o[k] == null ? '' : `<circle cx="${x(i)}" cy="${y(o[k])}" r="${i === sel ? 4 : 2.2}" style="fill:${c}"/>`).join('');
      }
      g += rows.map((o, i) => `<rect data-ti="${i}" x="${x(i) - (W - L - R) / Math.max(1, rows.length - 1) / 2}" y="0" width="${(W - L - R) / Math.max(1, rows.length - 1)}" height="${H}" fill="transparent"/>`).join('');
      const o = rows[sel], first = rows[0], lastR = rows[rows.length - 1];
      const d = lastR.heild - first.heild;
      return `<div class="hrow"><h3>Kynbótaframför</h3><span class="cnt ${d >= 0 ? 'ok' : 'bad'}">${d >= 0 ? '+' : ''}${f1(d)} stig frá ${first.y}</span></div>
        <div class="lbl" style="margin-top:4px">Meðalkynbótamat eftir fæðingarári · ýttu á ár til að sjá tölurnar</div>
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Meðalkynbótamat eftir fæðingarári ${first.y}–${lastR.y}">${g}</svg>
        <div class="hrow trsel"><strong>Árgangur ${o.y}</strong><span class="lbl">${o.n} ${o.n % 10 === 1 && o.n % 100 !== 11 ? 'gripur' : 'gripir'}</span></div>
        <div class="trchips">${TREND_TRAITS.map(([k, t, c]) => `<button type="button" data-tk="${k}" class="${on.includes(k) ? '' : 'off'}"><i style="background:${c};color:${c}"></i>${t} <b>${f1(o[k])}</b></button>`).join('')}</div>
        <p class="lbl" style="margin:8px 0 0">Gripir sem settir voru á (lifandi og dauðir), nýjasta kynbótamat úr Fjárvís. 100 = meðaltal viðmiðunarhóps. Ýttu á eiginleika til að fela eða sýna línuna.</p>`;
    };
    const wire = root => {
      const card = root.querySelector('#trendCard'); if (!card) return;
      const redraw = () => { card.innerHTML = inner(); bind(); };
      const bind = () => {
        card.querySelectorAll('[data-ti]').forEach(r => r.addEventListener('click', () => { sel = Number(r.dataset.ti); redraw(); }));
        card.querySelectorAll('[data-tk]').forEach(b => b.addEventListener('click', () => {
          const k = b.dataset.tk; on = on.includes(k) ? on.filter(x => x !== k) : [...on, k];
          if (!on.length) on = [k];   // a.m.k. ein lína
          store.set('trendTraits', on); redraw(); }));
      };
      bind();
    };
    return { html: `<div class="hcard trend" id="trendCard">${inner()}</div>`, wire };
  }

  function renderHome() {
    const el = $('#home'); if (!el) return;
    const now = new Date(), m = now.getMonth();
    const farm = store.get('farmName', 'Hjörðin mín');
    const ewes = live.filter(a => a.sex === 'Ær'), rams = live.filter(a => a.sex === 'Hrútur');
    const lambsYear = live.filter(a => a.year === String(now.getFullYear())).length;
    const others = live.length - ewes.length - rams.length;
    const sync = mode === 'cloud' ? (outbox.length ? `${outbox.length} bíða` : 'Samstillt') : 'Aðeins þetta tæki';

    // Fang og fóstur
    const lastM = new Map(ewes.map(e => [e.num, lastMating(e.num)]));
    const mated = ewes.filter(e => lastM.get(e.num));
    const seasonMatings = matings.filter(x => seasonOf(x.date) === curSeason());   // fang yfirstandandi tímabils
    const firstMating = seasonMatings.length ? seasonMatings.map(x => x.date).sort()[0] : null;
    const byMethod = k => mated.filter(e => lastM.get(e.num).method === k).length;
    const counted = mated.map(e => lastFetus(e.num)).filter(Boolean);
    const expected = counted.reduce((s, f) => s + Number(f.value), 0);
    const dues = mated.map(e => addDays(lastM.get(e.num).date, GESTATION)).sort();
    const thisYearBirths = births.filter(b => b.date && b.date.slice(0, 4) === String(now.getFullYear()));
    const lambsBorn = thisYearBirths.reduce((s, b) => s + b.lambs.length, 0);

    // Árstíðaspjald
    let season = '';
    if (m >= 10 || m === 0) {
      const pct = ewes.length ? Math.round(mated.length / ewes.length * 100) : 0;
      season = `<div class="hcard feature" data-go="fang"><div class="hrow"><h3>Fengitími${firstMating ? ` · dagur ${daysSince(firstMating) + 1}` : ''}</h3><span class="cnt ok">${mated.length ? 'í gangi' : 'framundan'}</span></div>
        <div class="hrow" style="margin-top:8px;align-items:flex-end"><div><span class="num2">${mated.length}</span><span class="lbl"> / ${ewes.length} fengnar</span></div><span class="lbl">${pct}%</span></div>
        <div class="bar"><div style="width:${pct}%"></div></div>
        <div class="hrow" style="margin-top:6px"><span class="lbl">${ewes.length - mated.length} ófengnar</span><span class="lbl">sæðing ${byMethod('saeding')} · náttúrulegt ${byMethod('natturulegt')}${byMethod('hopur') ? ` · hópur ${byMethod('hopur')}` : ''}</span></div></div>`;
    } else if (m <= 2) {
      const pct = mated.length ? Math.round(counted.length / mated.length * 100) : 0;
      season = `<div class="hcard feature" data-go="fang"><div class="hrow"><h3>Fósturtalning</h3><span class="cnt ok">${expected} lömb væntanleg</span></div>
        <div class="hrow" style="margin-top:8px;align-items:flex-end"><div><span class="num2">${counted.length}</span><span class="lbl"> / ${mated.length} taldar</span></div><span class="lbl">${pct}%</span></div>
        <div class="bar"><div style="width:${pct}%"></div></div>
        <div class="hrow" style="margin-top:6px"><span class="lbl">${counted.filter(f => f.value === '0').length} geldar</span><span class="lbl">${counted.length - counted.filter(f => f.value === '0').length ? (expected / (counted.length - counted.filter(f => f.value === '0').length)).toFixed(2).replace('.', ',') + ' lömb á fengna á' : ''}</span></div></div>`;
    } else if (m <= 5) {
      const target = expected || mated.length;
      const pct = target ? Math.min(100, Math.round(lambsBorn / target * 100)) : 0;
      season = `<div class="hcard feature" data-go="births"><div class="hrow"><h3>Sauðburður</h3><span class="cnt ok">${thisYearBirths.length} bornar</span></div>
        <div class="hrow" style="margin-top:8px;align-items:flex-end"><div><span class="num2">${lambsBorn}</span><span class="lbl"> lömb${expected ? ` / ${expected} væntanleg` : ''}</span></div><span class="lbl">${pct}%</span></div>
        <div class="bar"><div style="width:${pct}%"></div></div>
        <div class="hrow" style="margin-top:6px"><span class="lbl">${Math.max(0, mated.length - thisYearBirths.length)} ær óbornar</span><span class="lbl">${dues.length ? 'síðasti áætlaði burður ' + fmtIsDate(dues[dues.length - 1]).slice(0, 5) : ''}</span></div></div>`;
    } else {
      const sc = Object.keys(session.scanned).length;
      season = `<div class="hcard feature" data-go="count"><div class="hrow"><h3>${m <= 8 ? 'Sumar og smölun' : 'Haust og ásetningur'}</h3><span class="cnt ok">talning</span></div>
        <div class="hrow" style="margin-top:8px;align-items:flex-end"><div><span class="num2">${sc}</span><span class="lbl"> / ${live.length} skannaðar</span></div><span class="lbl">${live.length ? Math.round(sc / live.length * 100) : 0}%</span></div>
        <div class="bar"><div style="width:${live.length ? Math.round(sc / live.length * 100) : 0}%"></div></div></div>`;
    }

    // Riðuvernd
    const gc = {}; for (const a of live) { const c = genoClass(a.geno); gc[c] = (gc[c] || 0) + 1; }
    const withR = (gc.rr || 0) + (gc.r || 0);
    const riða = `<div class="hcard"><div class="hrow"><h3>Riðuvernd hjarðar</h3><span class="lbl">${live.length ? Math.round(withR / live.length * 100) : 0}% með ARR</span></div>
      <div class="stack">${GENO_GROUPS.map(([k, , c]) => gc[k] ? `<div style="width:${gc[k] / live.length * 100}%;background:${c}"></div>` : '').join('')}</div>
      <div class="legend">${GENO_GROUPS.map(([k, t, c]) => `<span><i style="background:${c}"></i>${t} ${gc[k] || 0}</span>`).join('')}</div></div>`;

    // Riðuáætlun (landsáætlun fyrir varnarhólf búsins): markmið hrúta og áa eftir haustum, borið saman við stöðu búsins.
    // Markmiðin og heiti hólfsins koma úr töflunni vallistar (flokkar ridu_aer, ridu_hrutar, ridu_holf).
    const autumn = m >= 6 ? now.getFullYear() : now.getFullYear() - 1;   // fengitími í jan. tilheyrir enn síðasta hausti
    const RAM_T = ramTarget, EWE_T = RIDU_AER;   // úr vallistum (SQL) eða sjálfgefnu gildunum
    const rc = new Map(live.map(a => [a.num, riduCat(a)]));
    const binOf = a => rc.get(a.num).bin;
    const isTop = a => ['VV', 'VMV'].includes(binOf(a));
    const ramCheck = y => { const t = RAM_T(y); if (!t || !rams.length) return null;
      const top = rams.filter(isTop), bad = rams.filter(a => !isTop(a) && (!t.rest.includes(binOf(a)) || !rc.get(a.num).full));
      const need = Math.floor(rams.length * t.pct / 100) + 1;
      return { y, t, top, bad, need, pct: top.length / rams.length * 100, ok: top.length >= need && !bad.length }; };
    const rNow = ramCheck(autumn), rNext = ramCheck(autumn + 1);
    const eweVM = ewes.filter(a => ['VV', 'VMV', 'V', 'MVMV', 'MV'].includes(binOf(a)));
    const ewePct = ewes.length ? eweVM.length / ewes.length * 100 : 0;
    const eb = {}; for (const a of ewes) { const b = binOf(a); eb[b] = (eb[b] || 0) + 1; }
    const xEwes = ewes.filter(a => binOf(a) === 'x');
    const ungen = ewes.filter(a => binOf(a) === 'empty' || !rc.get(a.num).full);
    const ramMoms = ewes.filter(a => isTop(a)).sort((p, q) => ((blupOf(q) || {}).heild ?? 0) - ((blupOf(p) || {}).heild ?? 0));
    const pct1r = v => v.toFixed(1).replace('.', ',') + '%';
    const ramLine = r => r ? `<div class="rpbar"><div class="fill ${r.ok ? 'ok' : 'bad'}" style="width:${Math.min(100, r.pct)}%"></div><i style="left:${r.t.pct}%"></i></div>` : '';
    // Ásetning: spjald ágúst–desember ef lambadómar eru til
    const asetYear = domar.length ? Math.max(...domar.map(d => d.ar)) : null;
    const asetCard = asetYear && (m >= 7 || asetYear === now.getFullYear()) ? (() => {
      const g = domar.filter(d => d.ar === asetYear && d.kyn === 'Gimbrarlamb').length, h = domar.filter(d => d.ar === asetYear && d.kyn === 'Hrútlamb').length;
      const picked = events.filter(e => e.type === 'aset').length;
      return `<div class="hcard" data-go="aset"><div class="hrow"><h3>Ásetning</h3><span class="lbl">haust ${asetYear} ›</span></div>
        <div class="lbl" style="margin-top:6px">${g} gimbrar og ${h} hrútlömb dæmd. Röðun eftir dómum, kynbótamati foreldra, afurðum móður og riðuflokki – og förgunartillögur, x-ær fyrst.</div>
        ${picked ? '' : '<div class="sub" style="margin-top:4px">Ekkert valið enn – opnaðu til að sjá tillögu.</div>'}</div>`; })() : '';    const riduPlan = (rNow || ewes.length) ? `<div class="hcard ridplan">
      <div class="hrow"><h3>Riðuáætlun</h3><span class="lbl">${RIDU_HOLF ? esc(RIDU_HOLF) + ' · ' : ''}haust ${autumn}</span></div>
      ${rNow ? `<div class="rpsec">
        <div class="hrow"><strong>Hrútar</strong><span class="cnt ${rNow.ok ? 'ok' : 'bad'}">${rNow.ok ? 'Uppfyllt' : 'Ekki uppfyllt'}</span></div>
        <div class="hrow"><span><span class="num2">${rNow.top.length}</span><span class="lbl"> / ${rams.length} V/V eða V/MV</span></span><span class="lbl">${pct1r(rNow.pct)} · markmið &gt;${rNow.t.pct}%</span></div>
        ${ramLine(rNow)}
        <div class="lbl rpnote">Hinir eiga að vera ${esc(rNow.t.restTxt)} og fullgreindir.${rNow.bad.length ? ` <button type="button" class="linkbtn" data-rp="ramsbad">${rNow.bad.length} uppfylla það ekki ›</button>` : ''}</div>
        ${rNext ? `<div class="lbl rpnote">Haust ${rNext.y}: &gt;${rNext.t.pct}% → minnst <b>${rNext.need}</b> af ${rams.length} V/V eða V/MV${rNext.top.length < rNext.need ? ` (vantar ${rNext.need - rNext.top.length})` : ' ✓'}</div>` : ''}
        <div class="rpchips">${rams.slice().sort((p, q) => RIDU_BINS.findIndex(b => b[0] === binOf(p)) - RIDU_BINS.findIndex(b => b[0] === binOf(q))).map(a => { const bi = RIDU_BINS.find(b => b[0] === binOf(a));
          return `<button type="button" data-rpnum="${esc(a.num)}" style="border-color:${bi[2]}"><i style="background:${bi[2]}"></i>${esc(a.name || a.num)} <small>${bi[1]}${rc.get(a.num).full ? '' : '?'}</small></button>`; }).join('')}</div>
      </div>` : ''}
      ${ewes.length ? `<div class="rpsec">
        <div class="hrow"><strong>Ær</strong><span class="cnt ${ewePct > (EWE_T[autumn] || 0) ? 'ok' : 'bad'}">${ewePct > (EWE_T[autumn] || 0) ? 'Uppfyllt' : 'Ekki uppfyllt'}</span></div>
        <div class="hrow"><span><span class="num2">${eweVM.length}</span><span class="lbl"> / ${ewes.length} bera V eða MV</span></span><span class="lbl">${pct1r(ewePct)}</span></div>
        <div class="stack">${RIDU_BINS.map(([k, , c]) => eb[k] ? `<div style="width:${eb[k] / ewes.length * 100}%;background:${c}"></div>` : '').join('')}</div>
        <div class="legend">${RIDU_BINS.filter(([k]) => eb[k]).map(([k, t, c]) => `<span><i style="background:${c}"></i>${t} ${eb[k]}</span>`).join('')}</div>
        <div class="rpyears">${Object.entries(EWE_T).filter(([y]) => Number(y) >= autumn).map(([y, p]) => { const need = Math.floor(ewes.length * p / 100) + 1, ok = eweVM.length >= need;
          return `<div class="${ok ? 'ok' : ''}"><small>${y}</small><b>&gt;${p}%</b><span>${ok ? '✓' : 'vantar ' + (need - eweVM.length)}</span></div>`; }).join('')}</div>
        ${autumn + 5 >= 2031 ? `<div class="lbl rpnote">2031 þurfa líka færri en 10% áa að vera x/x (nú ${pct1r(ewes.length ? xEwes.length / ewes.length * 100 : 0)}).</div>` : ''}
      </div>` : ''}
      <div class="todo rptodo">
        <button type="button" data-rp="moms"><span>Hrútsmæður (V/V, V/MV) eftir kynbótamati</span><span class="cnt ok">${ramMoms.length}</span></button>
        <button type="button" data-rp="xewes"><span>x/x ær, lægsta kynbótamat fyrst</span><span class="cnt warn">${xEwes.length}</span></button>
        ${ungen.length ? `<button type="button" data-rp="ungen"><span>Ógreindar eða hálfgreindar ær</span><span class="cnt none">${ungen.length}</span></button>` : ''}
      </div></div>` : '';

    // Kynbótaframför: línurit síðustu 10 árganga
    const trend = trendCard();

    // Ársyfirlit: aðeins lykiltölur hér, spjöldin sjálf eru á skjánum „Ársyfirlit“
    const ys = yearStats();
    const statsCard = `<div class="hcard"><div class="hrow"><h3>Ársyfirlit</h3><button type="button" class="linkbtn" data-go="stats">Opna allt ›</button></div>
      ${ys.kp.length ? `<div class="statlinks">${ys.kp.map(([id, t, v, sub]) => `<button type="button" data-go="stats" data-anchor="${id}"><span class="lbl">${esc(t)}</span><b>${esc(v)}</b><span class="lbl">${esc(sub)}</span></button>`).join('')}</div>`
        : '<div class="lbl" style="margin-top:6px">Samanburður á milli ára. Slátrun, lambadauði og heimtur bætast við þegar gögn úr Fjárvís eru komin inn.</div>'}</div>`;

    // Reitir
    const sc = Object.keys(session.scanned).length;
    const tiles = `<div class="tiles">
      <button type="button" class="tile" data-go="fang-fetus"><span class="lbl">Væntanleg lömb</span><span class="num2">${counted.length ? expected : '–'}</span><span class="lbl">${counted.length ? `úr ${counted.length} fósturtalningum` : 'eftir fósturtalningu'}</span></button>
      <button type="button" class="tile" data-go="fang-due"><span class="lbl">Sauðburður hefst</span><span class="num2">${dues.length ? `${Number(dues[0].slice(8, 10))}. ${MONTHS[Number(dues[0].slice(5, 7)) - 1].slice(0, 3)}` : '–'}</span><span class="lbl">${dues.length ? 'fyrsta áætlaða' : 'ekkert fang skráð'}</span></button>
      <button type="button" class="tile" data-go="alerts"><span class="lbl">Viðvaranir</span><span class="num2${Object.keys(alerts).length ? ' bad' : ''}">${Object.keys(alerts).length}</span><span class="lbl">gripir merktir</span></button>
      <button type="button" class="tile" data-go="count"><span class="lbl">Talning</span><span class="num2">${sc}<span class="lbl"> / ${live.length}</span></span><span class="lbl">${live.length - sc} vantar</span></button>
    </div>`;

    // Næst á dagskrá
    const watch = mated.filter(e => { const m = lastM.get(e.num), d = daysSince(m.date); return m.method !== 'hopur' && d >= 14 && d <= 21; });   // í hópfangi er hrúturinn hjá henni
    const kin = seasonMatings.filter(x => x.ram && byNum.has(numOf(x.ram)) && byNum.get(x.ewe) && kinship(byNum.get(x.ewe), numOf(x.ram)).length);
    const noTag = live.filter(a => !a.eid);
    const toCull = live.filter(a => lastCull(a.num));
    const missingLambs = ewes.filter(e => { const f = lastFetus(e.num); if (!f) return false;
      const born = births.filter(b => (b.damNum === e.num) && new Date(b.date + 'T23:59') >= new Date(f.ts)); return born.length && born.reduce((s, b) => s + b.lambs.length, 0) < Number(f.value); });
    const lastBk = store.get('lastBackup', 0), bkDays = lastBk ? Math.floor((Date.now() - lastBk) / 864e5) : null;
    const bkDue = mode === 'cloud' && events.length + births.length + matings.length > 0 && (bkDays == null || bkDays >= 30);
    const fjN = fjxPending();
    const todos = [
      [mode === 'cloud' ? failedOps() : [], 'Skráningar sem komust ekki í grunninn', 'bad', 'syncfail'],
      [watch, 'Fylgjast með gangi aftur', 'warn', 'watch'],
      [missingLambs, 'Færri lömb en fóstur', 'bad', 'missing'],
      [kin, 'Skyldleikapörun skráð', 'bad', 'kin'],
      [toCull, 'Merktar til förgunar', 'warn', 'cull'],
      [noTag, 'Án örmerkis', 'none', 'notag'],
      // Áminning um afrit: ef skráningar eru til og ekkert afrit hefur verið tekið í þessu tæki síðustu 30 daga
      [bkDue ? [1] : [], 'Taka afrit af skráningunum', 'none', 'backup', bkDays == null ? 'aldrei tekið' : `fyrir ${bkDays} dögum`],
      // Skráningar sem eru ekki enn komnar í skrá fyrir Fjárvís (fang, atburðir, þyngd, örmerki lamba)
      [fjN ? [1] : [], 'Bíða eftir Fjárvís-skrá', 'none', 'fjx', String(fjN)],
    ].filter(([l]) => l.length);
    const todo = `<div class="hcard"><h3 style="margin-bottom:6px">Næst á dagskrá</h3><div class="todo">${todos.length
      ? todos.map(([l, t, c, k, txt]) => `<button type="button" data-todo="${k}"><span>${t}</span><span class="cnt ${c}">${txt || l.length}</span></button>`).join('')
      : '<p class="lbl" style="margin:4px 0">Ekkert sem kallar á aðgerð núna.</p>'}</div></div>`;

    // Síðast skráð
    const nm = n => label(byNum.get(n)) || n;
    const who = by => by && by !== userEmail ? ` · ${esc(by.split('@')[0])}` : '';
    const feed = [
      ...events.filter(e => !HIDDEN_EVENTS.has(e.type)).map(e => ({ ts: e.ts, t: `${typeLabel(e.type)} · ${nm(e.num)} ${e.type === 'fetus' ? FETUS_TEXT(Number(e.value)) : e.value}${e.type === 'weight' ? ' kg' : ''}`, by: e.by })),
      ...matings.map(x => ({ ts: x.ts, t: `Fang · ${nm(x.ewe)} × ${ramLabel(x.ram) || '?'}`, by: x.by })),
      ...births.map(b => ({ ts: b.ts, t: `Burður · ${b.dam} · ${b.lambs.length} ${b.lambs.length === 1 ? 'lamb' : 'lömb'}`, by: b.by })),
    ].sort((a, b) => b.ts - a.ts).slice(0, 5);
    const feedHtml = `<div class="hcard"><h3 style="margin-bottom:6px">Síðast skráð</h3>${feed.length
      ? `<ul class="list feed">${feed.map(f => `<li><span>${esc(f.t)}</span><span class="sub">${Date.now() - f.ts < 864e5 ? fmtTime(f.ts) : fmtDT(f.ts)}${who(f.by)}</span></li>`).join('')}</ul>`
      : '<p class="lbl" style="margin:4px 0">Ekkert skráð enn.</p>'}</div>`;

    el.innerHTML = `<div class="hero">
        <div class="top"><span>${DAYS[now.getDay()]} ${now.getDate()}. ${MONTHS[m]}</span><span class="chip" id="heroSync">${esc(sync)}</span></div>
        <h2><button type="button" id="farmName" title="Breyta nafni">${esc(farm)}</button></h2>
        <div class="counts"><button type="button" class="hbtn" data-herd="all"><div class="big">${live.length}</div><div class="sub2">lifandi gripir ›</div></button>
          <div class="mini"><button type="button" class="hbtn" data-herd="ewes"><b>${ewes.length}</b><span class="sub2">ær</span></button><button type="button" class="hbtn" data-herd="rams"><b>${rams.length}</b><span class="sub2">hrútar</span></button>${lambsYear ? `<button type="button" class="hbtn" data-herd="born"><b>${lambsYear}</b><span class="sub2">fædd ${now.getFullYear()}</span></button>` : ''}${others ? `<button type="button" class="hbtn" data-herd="other"><b>${others}</b><span class="sub2">annað</span></button>` : ''}</div></div>
      </div>
      <div class="hgrid">${season}${trend.html}${riða}${riduPlan}${asetCard}${tiles}${todo}${statsCard}${feedHtml}</div>`;
    trend.wire(el);
    const binTxt = a => { const r = rc.get(a.num); return r ? RIDU_BINS.find(b => b[0] === r.bin)[1] + (r.full ? '' : ' (ófullgreind)') : ''; };
    const blTxt = a => { const b = blupOf(a); return b && b.heild != null ? `kynbótamat ${fmtB(b.heild)}` : 'ekkert kynbótamat'; };
    el.querySelectorAll('[data-rp]').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.rp;
      if (k === 'ramsbad') listDialog(`Hrútar sem uppfylla ekki markmið ${autumn}`, rNow.bad, a => `${binTxt(a)} · ${blTxt(a)}`);
      if (k === 'moms') listDialog(`Hrútsmæður (${ramMoms.length}) – með RR-hrút gefa þær V/V eða V/MV hrútlömb`, ramMoms, a => `${binTxt(a)} · ${blTxt(a)} · f. ${esc(a.year || '?')}`);
      if (k === 'xewes') listDialog(`x/x ær (${xEwes.length}) – lægsta kynbótamat efst`, xEwes.slice().sort((p, q) => ((blupOf(p) || {}).heild ?? 999) - ((blupOf(q) || {}).heild ?? 999)), a => `${blTxt(a)} · f. ${esc(a.year || '?')}`);
      if (k === 'ungen') listDialog(`Ær sem þarf að arfgerðargreina (${ungen.length})`, ungen, a => `${binTxt(a)} · ${blTxt(a)}`);
    }));
    el.querySelectorAll('[data-rpnum]').forEach(b => b.addEventListener('click', () => { const a = byNum.get(b.dataset.rpnum); if (a) { showTab('scan'); show(a, { quiet: true }); } }));

    el.querySelectorAll('[data-herd]').forEach(b => b.addEventListener('click', () => openHerd({
      all: {}, ewes: { sex: 'Ær' }, rams: { sex: 'Hrútur' }, born: { year: String(now.getFullYear()) }, other: { sex: 'other' } }[b.dataset.herd])));
    on('#farmName', 'click', () => { const v = prompt('Nafn bús eða hjarðar (aðeins í þessu tæki):', farm); if (v && v.trim()) { store.set('farmName', v.trim()); renderHome(); } });
    el.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => {
      const [tab, sub] = b.dataset.go.split('-');
      showTab(tab);
      if (sub) { const sb = document.querySelector(`.fangseg[data-fang="${sub}"]`); if (sb) sb.click(); }
      if (b.dataset.anchor) { const t = document.getElementById(b.dataset.anchor); if (t) t.scrollIntoView(); }   // beint á spjaldið í ársyfirlitinu
    }));
    const lists = { watch: ['Fylgjast með gangi aftur', watch, e => `fengin ${fmtIsDate(lastM.get(e.num).date)} · dagur ${daysSince(lastM.get(e.num).date)}`],
      missing: ['Færri lömb en fóstur', missingLambs, e => `${FETUS_TEXT(Number(lastFetus(e.num).value))}`],
      kin: ['Skyldleikapörun', kin.map(x => byNum.get(x.ewe)), e => esc(kinship(e, numOf(lastMating(e.num).ram)).join(', '))],
      notag: ['Án örmerkis', noTag, () => ''],
      cull: ['Merktar til förgunar', toCull, e => esc(lastCull(e.num).value)] };
    el.querySelectorAll('[data-todo]').forEach(b => b.addEventListener('click', () => {
      if (b.dataset.todo === 'syncfail') return syncDialog();
      if (b.dataset.todo === 'backup') return makeBackup();
      if (b.dataset.todo === 'fjx') return fjarvisDialog();
      const [t, l, s] = lists[b.dataset.todo]; listDialog(t, l, s); }));
    syncStatus();   // rétt staða samstillingar í hausnum (bíða / tókst ekki að senda / ótengt)
  }

  // ---------- Spjald ----------
  let current = null;
  // Villa við að teikna spjald má ekki skilja spjald fyrri kindar eftir á skjánum (þá héldi maður að það ætti við þá sem var skönnuð).
  function show(a, opts = {}) {
    const other = !a || !current || current.num !== a.num;   // annar gripur en sá sem var á skjánum → spjaldið sýnt frá toppi
    try { showCard(a, opts); if (other) window.scrollTo(0, 0); } catch (err) {
      reportError('Spjald', err);
      const card = $('#card'); card.className = 'card';
      card.innerHTML = `<div class="notice bad"><strong>Ekki tókst að sýna ${esc(a ? label(a) : 'gripinn')}</strong><div class="sub">${esc((err && err.message) || err)}</div></div>`;
    }
  }
  function showCard(a, opts) {
    current = a;
    navSchedule();
    const card = $('#card');
    if (!a) {
      card.className = 'card';
      card.innerHTML = `<div class="notice bad"><strong>Óþekkt merki</strong><div class="eid">${esc(opts.eid)}</div>
        <div class="sub">Þetta EID er ekki í gögnunum (${esc(DATA.source)}).</div></div>`;
      flash(); return;
    }
    const g = genoInfo(a.geno);
    const al = alerts[a.num] || [];
    const seen = session.scanned[a.num];
    const dead = a.status && !NOT_DEAD.includes(a.status);
    // Ásettur gripur sem var skráður sem lamb í appinu (sama örmerki, sama fæðingarár): atburðir lambsins fylgja honum áfram
    const asLamb = !a.isLamb && a.eid ? (l => l && String(l.year) === String(a.year) ? l : null)(lambByEid.get(normEid(a.eid))) : null;
    const mine = events.filter(e => e.num === a.num || (asLamb && e.num === asLamb.num)).slice(-5).reverse();
    const isEwe = a.sex === 'Ær' && a.status === 'Lifandi';
    const myBirths = births.filter(b => b.damNum === a.num || b.dam === label(a));
    const lm = isEwe ? lastMating(a.num) : null;
    const lf = isEwe ? lastFetus(a.num) : null;
    const lfN = lf ? Number(lf.value) : null;
    const birthsSinceFetus = lf ? myBirths.filter(b => new Date(b.date + 'T23:59') >= new Date(lf.ts)) : [];
    const lambsBorn = birthsSinceFetus.reduce((s, b) => s + b.lambs.length, 0);
    const fetusBar = isEwe && fetusMode ? `<div class="fetusbar"><div class="label">Fósturtalning – ýttu á fjölda</div>
        <div class="fetusbtns">${[0, 1, 2, 3, 4].map(n => `<button type="button" data-fetus="${n}" class="${lfN === n && lf && Date.now() - lf.ts < 864e5 ? 'on' : ''}">${n === 0 ? 'Geld' : n}</button>`).join('')}</div>
        ${lf && Date.now() - lf.ts < 864e5 ? `<div class="saved">✓ Skráð: ${esc(FETUS_TEXT(lfN))} kl. ${fmtTime(lf.ts)}</div>` : ''}</div>` : '';
    const groupBar = isEwe && group ? (() => {
      const r = esc(ramLabel(group.ram)), gl = groupLast && groupLast.num === a.num ? groupLast : null, here = inGroup(a.num);
      const st = here
        ? `<div class="saved">✓ Í hópnum${gl && gl.id ? ' – skráð núna' : ''}</div>${gl && gl.id ? '<button type="button" class="linkbtn" data-act="groupundo">Afturkalla</button>' : ''}`
        : gl && gl.kin
          ? `<div class="gwarn">⚠ Skyld ${r}: ${esc(gl.kin.join(' · '))}. Ekki skráð – taktu hana úr hópnum.</div><button type="button" class="secondary" data-act="groupadd">Skrá samt í hópinn</button>`
          : `<button type="button" data-act="groupadd">Skrá í hópinn</button>`;
      return `<div class="groupbar${gl && gl.kin && !here ? ' bad' : ''}"><div class="label">Hópfang: ${r} frá ${esc(shortDate(group.date))} · ${groupCount()} ær</div>${st}</div>`; })() : '';
    const fetusInfo = lf ? `<div class="fanginfo fetusinfo">
        <div><strong>Fósturtalning ${esc(fmtDate(lf.ts))}:</strong> ${esc(FETUS_TEXT(lfN))}</div>
        ${birthsSinceFetus.length && lambsBorn < lfN ? `<div class="watch">⚠ ${lambsBorn} af ${lfN} lömbum skráð – vantar lamb?</div>` : ''}
        ${birthsSinceFetus.length && lambsBorn >= lfN ? `<div class="okline">✓ ${lambsBorn} lömb fædd</div>` : ''}
      </div>` : '';
    // Afurðir: sláturlömb undan grip (móðir eða faðir), eftir árum
    const parentKey = a.sex === 'Ær' ? 'modir' : (a.sex === 'Hrútur' || a.status === 'Sæðingarhrútur') ? 'fadir' : '';
    const offL = parentKey ? slaughter.filter(s => s.tegund === 'lamb' && numOf(s[parentKey]) === a.num && s.kg != null) : [];
    // Líflömb: afkvæmi sem voru sett á og eru skráð sem gripir (lifandi eða dauð), eftir fæðingarári
    const sireDamKey = parentKey === 'modir' ? 'dam' : 'sire';
    const kept = parentKey ? [...byNum.values()].filter(x => x.num !== a.num && /^\d\d-\d\d\d$/.test(x.num) && numOf(x[sireDamKey]) === a.num && x.status !== OTHER_FARM) : [];
    const keptYear = x => Number(x.year) || (2000 + Number(x.num.slice(0, 2)));
    const deadL = parentKey ? lambDeaths.filter(d => numOf(d[parentKey]) === a.num) : [];
    const offYears = [...new Set([...offL.map(s => s.ar), ...kept.map(keptYear), ...deadL.map(d => d.ar)])].sort((x, y) => y - x);
    const isEweP = parentKey === 'modir';
    const DEAD_SHORT = f => /vori/.test(f) ? 'vor' : /sumar/.test(f) ? 'sumar' : /hausti/.test(f) ? 'haust' : /fjall/i.test(f) ? 'fjall' : f.toLowerCase();
    const deadSum = l => { const m = {}; for (const d of l) { const k = DEAD_SHORT(d.afdrif); m[k] = (m[k] || 0) + 1; } return Object.entries(m).map(([k, n]) => `${k} ${n}`).join(' · '); };
    const keptChip = x => `<button type="button" data-num="${esc(x.num)}" class="kchip${x.status === 'Lifandi' ? ' live' : ''}">${esc(label(x))}${x.status !== 'Lifandi' ? ` <small>${esc(((x.afdrif || x.status) + '').toLowerCase())}</small>` : ''}</button>`;
    const prodInfo = offYears.length ? `<div class="recent"><h4>Lömb ${isEweP ? 'undan henni' : 'undan honum'}</h4>
      <table class="ytable lambtable"><thead><tr><th>Ár</th><th>Líf</th><th>Slátur</th><th>Dauð</th><th>${isEweP ? 'Samt. kg' : 'Fallþ.'}</th><th>Gerð</th></tr></thead><tbody>
      ${offYears.slice(0, 8).map(y => { const l = offL.filter(s => s.ar === y), k = kept.filter(x => keptYear(x) === y), d = deadL.filter(x => x.ar === y);
        const tY = k.length + l.length + d.length;
        return `<tr><td>${y}</td><td>${k.length || '–'}</td><td>${l.length || '–'}</td><td${d.length ? ` class="dead" title="${esc(deadSum(d))}"` : ''}>${d.length ? (isEweP ? d.length : `${d.length} · ${Math.round(d.length / tY * 100)}%`) : '–'}</td><td>${l.length ? kgTxt(isEweP ? l.reduce((t, s) => t + s.kg, 0) : avgOf(l, 'kg')) : '–'}</td><td>${l.length ? gerdTxt(avgOf(l, 'gerd')) : '–'}</td></tr>`; }).join('')}
      </tbody></table>
      <div class="sub">Alls ${kept.length} líflömb, ${offL.length} sláturlömb og ${deadL.length} dauð${deadL.length ? ` (${esc(deadSum(deadL))})` : ''}${offL.length ? ` · meðalfallþungi ${kgTxt(avgOf(offL, 'kg'))} kg · gerð ${gerdTxt(avgOf(offL, 'gerd'))}` : ''}</div>
      ${!isEweP && offYears.length ? (() => { const H = herdLambYears(); const yrs = offYears.filter(y => H[y]); const tot = kept.length + offL.length + deadL.length;
        const hD = yrs.reduce((s, y) => s + H[y].dead, 0), hT = yrs.reduce((s, y) => s + H[y].tot, 0);
        const mine = tot ? deadL.length / tot * 100 : 0, herd = hT ? hD / hT * 100 : 0;
        return `<div class="ldcompare ${mine <= herd ? 'ok' : 'bad'}"><b>Lambadauði undan honum: ${pct1(mine)}</b> (${deadL.length} af ${tot}) · hjörðin sömu ár: ${pct1(herd)}</div>`; })() : ''}
      ${kept.length ? `<div class="kchips">${kept.sort((p, q) => keptYear(q) - keptYear(p) || q.num.localeCompare(p.num)).slice(0, 30).map(keptChip).join('')}${kept.length > 30 ? `<span class="sub">+${kept.length - 30} fleiri</span>` : ''}</div>` : ''}</div>` : '';
    // Faðir/móðir sem hlekkur ef gripurinn er í gögnunum
    const parentLink = ref => { const n = numOf(ref); const p = n ? byNum.get(n) : null;
      const pb = p ? blupOf(p) : n ? ramBlup(n) : null;
      const badge = pb && pb.heild != null ? ` <span class="blb ${blCls(pb.heild)}" title="Kynbótamat (heildareinkunn)">${fmtB(pb.heild)}</span>` : '';
      return p ? `<button type="button" class="plink" data-num="${esc(n)}">${esc(p.name ? n + ' ' + p.name : ref)} ›</button>${badge}` : esc(ref || '–') + badge; };
    // Kynbótamat (BLUP) úr Fjárvís
    const bl = blupOf(a);
    const blupInfo = bl ? (() => {
      const isOwnLive = a.status === 'Lifandi' && (a.sex === 'Ær' || a.sex === 'Hrútur');
      const peers = isOwnLive ? live.filter(x => x.sex === a.sex).map(x => (blupOf(x) || {}).heild).filter(v => v != null).sort((p, q) => q - p) : [];
      const rank = isOwnLive && bl.heild != null ? peers.indexOf(bl.heild) + 1 : 0;
      const mean = peers.length ? peers.reduce((s, v) => s + v, 0) / peers.length : null;
      const T = [['Skrokkgæði', 'skrokk'], ['Gerð', 'gerd'], ['Fita', 'fita'], ['Ómvöðvi', 'omvodvi'], ['Ómfita', 'omfita'], ['Frjósemi', 'frjosemi'],
        ['Mjólkurlagni', 'mjolk'], ['Fallþungi', 'fallth_b'], ['Fallþ. móður', 'fallth_m'], ['Riðuþol', 'riduonaemi']];
      const where = [HOME_FARM_ID && (bl.stadsetning || '').includes(HOME_FARM_ID) ? '' : (bl.stadsetning || '').replace(/^\d+\s*/, ''), bl.hrutur_tegund || ''].filter(Boolean).join(' · ');
      return `<div class="blup">
        <div class="blhead"><div class="blbig ${blCls(bl.heild)}">${fmtB(bl.heild)}</div>
          <div><strong>Kynbótamat</strong><small>${rank ? `${rank}. sæti af ${peers.length} lifandi ${a.sex === 'Ær' ? 'ám' : 'hrútum'} · meðaltal ${fmtB(mean)}` : 'Heildareinkunn'}${where ? ' · ' + esc(where) : ''}</small></div></div>
        <div class="blgrid">${T.filter(([, k]) => bl[k] != null).map(([l, k]) => `<div class="${blCls(bl[k])}"><span>${l}</span><b>${fmtB(bl[k])}</b></div>`).join('')}</div>
        <div class="sub">Úr Fjárvís${BL.updated ? ' ' + esc(fmtIsDate(BL.updated.slice(0, 10))) : ''}. 100 = meðaltal stofnsins, hærra er betra.</div></div>`;
    })() : '';
    const canTrait = /^\d\d-\d\d\d$/.test(a.num) && !a.isLamb && a.status !== OTHER_FARM && a.status !== 'Sæðingarhrútur';
    // Fjárvís: breytingar gerðar í appinu sem á eftir að skrá þar (nafn borið saman við nafnið í Fjárvís-gögnunum)
    const fjPend = fjPending(a);
    const fjInfo = a.fid && fjPend.length ? `<div class="notice fjpend"><div>Breytt í appinu – skráðu líka í Fjárvís:</div>
        <div class="fjvals">${fjPend.map(([k, v]) => `<span><small>${esc(k)}</small> <b>${esc(v)}</b></span>`).join('')}</div>
        <div class="fjrow"><button type="button" data-act="fjopen" class="fjbtn">${fjPend.length === 1 ? `Afrita ${esc(fjPend[0][0].toLowerCase())} og opna í Fjárvís` : 'Opna í Fjárvís'} ↗</button>
        <button type="button" data-act="fjdone" class="fjbtn secondary">✓ Skráð í Fjárvís</button></div></div>` : '';
    const lcull = a.status === 'Lifandi' ? lastCull(a.num) : null;
    const cullInfo = lcull ? `<div class="notice warn"><strong>Merkt til förgunar:</strong> ${esc(cullReason(lcull.value))}${cullNote(lcull.value) ? ' – ' + esc(cullNote(lcull.value)) : ''} <span class="sub">(${esc(fmtDate(lcull.ts))})</span></div>` : '';
    const lmDays = lm ? daysSince(lm.date) : 0;
    const ramEwes = a.sex === 'Hrútur' ? live.filter(e => e.sex === 'Ær' && numOf((lastMating(e.num) || {}).ram) === a.num) : [];
    const fangInfo = lm ? `<div class="fanginfo">
        ${lm.method === 'hopur'
          // Hópfang: dagsetningin er dagurinn sem hrúturinn fór inn, svo burður dreifist yfir eina gangmálslotu þaðan
          ? `<div><strong>Í hópfangi frá ${esc(fmtIsDate(lm.date))}</strong> með ${esc(ramLabel(lm.ram) || '(hrútur ekki skráður)')}</div>
             <div>Áætlaður burður: <strong>${esc(shortDate(addDays(lm.date, GESTATION)))} – ${esc(shortDate(addDays(lm.date, GESTATION + GROUP_SPREAD)))}</strong> (eftir ${Math.max(0, GESTATION - lmDays)} daga í fyrsta lagi)</div>`
          : `<div><strong>Fengin ${esc(fmtIsDate(lm.date))}</strong> af ${esc(ramLabel(lm.ram) || '(hrútur ekki skráður)')}${lm.method ? ' · ' + esc(METHODS[lm.method] || lm.method) : ''}</div>
             <div>Áætlaður burður: <strong>${esc(fmtIsDate(addDays(lm.date, GESTATION)))}</strong> (eftir ${Math.max(0, GESTATION - lmDays)} daga)</div>
             ${lmDays >= 14 && lmDays <= 21 ? '<div class="watch">Fylgstu með hvort hún gangi aftur (dagur ' + lmDays + ' eftir fang).</div>' : ''}`}
        ${byNum.get(numOf(lm.ram)) ? `<div class="sub">Líkleg lömb: ${esc(offspringText(offspring(a.geno, byNum.get(numOf(lm.ram)).geno)))}</div>` : ''}
        ${(rb => bl && bl.heild != null && rb && rb.heild != null ? `<div class="sub">Vænt kynbótamat lamba: <strong>${fmtB((bl.heild + rb.heild) / 2)}</strong> (ær ${fmtB(bl.heild)}, hrútur ${fmtB(rb.heild)})</div>` : '')(blupOf(byNum.get(numOf(lm.ram))) || ramBlup(numOf(lm.ram)))}
        <button type="button" class="linkbtn" data-act="fangfix">Leiðrétta eða eyða þessari skráningu</button>
      </div>` : '';
    card.className = 'card';
    card.innerHTML = `
      ${groupBar}
      ${fetusBar}
      ${cullInfo}
      ${al.length ? `<div class="alertbar">${al.map(t => `<div>⚠ ${esc(t)}</div>`).join('')}</div>` : ''}
      ${a.flagErr ? `<div class="notice warn"><strong>⚠ Viðvörun í Fjárvís:</strong> ${esc(a.flagErr)}<div class="sub">Arfgerðargreining eða ætterni gripsins stemmir ekki – athugaðu flögg og foreldra áður en treyst er á arfgerðina.</div></div>` : ''}
      ${dead ? `<div class="notice bad"><strong>${esc(a.afdrif || a.status)}</strong>${a.died ? ` ${esc(fmtIsDate(a.died))}${a.year ? ` (${vetra(Number(a.died.slice(0, 4)) - Number(a.year), a.sex)})` : ''}` : ''}${a.note ? ' – ' + esc(a.note) : ''}</div>` : ''}
      ${a.status === 'Sæðingarhrútur' ? `<div class="notice">Sæðingarhrútur úr hrútaskrá · ${esc(a.horns || '')} · ${esc(a.note || '')}</div>` : ''}
      ${a.status === OTHER_FARM ? `<div class="notice">Forfaðir af öðru búi${a.farm ? ': ' + esc(a.farm) : ''} (úr ættartré Fjárvís)</div>` : ''}
      ${a.isLamb ? `<div class="notice">Lamb skráð í appinu – fætt ${esc(fmtIsDate(a.birth))}${a.lambNote ? ' · ' + esc(a.lambNote) : ''}</div>` : ''}
      ${opts.repeat ? `<div class="notice">Þegar skönnuð í þessari talningu kl. ${fmtTime(seen)}</div>` : ''}
      <div class="idrow"><span class="num">${esc(a.isLamb && a.num.startsWith('L-') ? 'Lamb' : a.num)}</span><span class="name">${esc(a.name || (a.isLamb ? '' : '(nafnlaus)'))}</span>${canTrait ? `<button type="button" class="editbtn" data-act="name" aria-label="${a.name ? 'Breyta nafni' : 'Setja inn nafn'}">✎</button>` : ''}</div>
      <div class="eid">${esc(a.eid || 'Ekkert örmerki')}${canTrait ? ' <button type="button" class="editbtn" data-act="eid" aria-label="Breyta örmerki">✎</button>' : ''}</div>
      <div class="geno ${g.cls}"><span class="code">${esc(a.geno || '–')}</span><div><strong>Riðuarfgerð</strong><small>${esc(g.text)}</small></div></div>
      <dl class="facts">
        <div><dt>Kyn</dt><dd>${esc(a.sex || '–')}</dd></div>
        <div><dt>Aldur</dt><dd>${esc(age(a) || '–')}</dd></div>
        ${asLamb ? `<div><dt>Fædd(ur)</dt><dd>${esc(fmtIsDate(asLamb.birth))}${asLamb.num.startsWith('L-') ? '' : ` · lamb ${esc(asLamb.num)}`}</dd></div><div></div>` : ''}
        <div><dt>Faðir</dt><dd>${parentLink(a.sire)}</dd></div>
        <div><dt>Móðir</dt><dd>${parentLink(a.dam)}</dd></div>
        <div><dt>Litur${canTrait ? ' <button type="button" class="editbtn" data-act="traits" aria-label="Breyta lit og hornum">✎</button>' : ''}</dt><dd>${esc(a.color || '–')}</dd></div>
        <div><dt>Horn${canTrait ? ' <button type="button" class="editbtn" data-act="traits" aria-label="Breyta lit og hornum">✎</button>' : ''}</dt><dd>${esc(a.horns || '–')}</dd></div>
        ${a.farm && a.status !== OTHER_FARM ? `<div><dt>Bú</dt><dd>${esc(a.farm)}</dd></div>` : ''}
      </dl>
      ${fjInfo}
      ${blupInfo}
      ${(canTrait || a.status === 'Sæðingarhrútur') && mode === 'cloud' ? '<div class="photos"></div>' : ''}
      ${fangInfo}
      ${fetusInfo}
      ${prodInfo}
      ${ramEwes.length ? `<div class="fanginfo"><strong>${ramEwes.length} ær fengnar</strong> af þessum hrút á fengitímanum.</div>` : ''}
      ${myBirths.length ? `<div class="recent"><h4>Burður skráður</h4><ul class="list">${myBirths.map(b => `<li><span>${esc(fmtIsDate(b.date))} · ${b.lambs.length} ${b.lambs.length === 1 ? 'lamb' : 'lömb'}<div class="sub">${b.lambs.map(l => esc(`${l.sex === 'H' ? 'hrútur' : 'gimbur'} ${l.num || '(ónúmerað)'}`)).join(' · ')}</div></span></li>`).join('')}</ul></div>` : ''}
      <div class="actions">
        ${isEwe ? `<button type="button" data-act="fang" class="fangbtn">${lm ? 'Gekk aftur' : 'Skrá fang'}</button><button type="button" data-act="birth" class="birthbtn">Skrá burð</button>
          <button type="button" data-act="fetus" class="fetusbtn wide">Fósturtalning${lf ? ` (${lfN === 0 ? 'geld' : lfN})` : ''}</button>` : ''}
        <button type="button" data-act="weight">Þyngd</button>
        <button type="button" data-act="med">Lyfjagjöf</button>
        <button type="button" data-act="note">Athugasemd</button>
        <button type="button" data-act="fjev">Atburður</button>
        ${a.status === 'Lifandi' ? `<button type="button" data-act="cull" class="cullbtn">${lcull ? 'Breyta förgun' : 'Förgun'}</button>` : ''}
        <button type="button" data-act="tree" class="secondary${a.status === 'Lifandi' ? '' : ' wide'}">Ættartré</button>
        <button type="button" data-act="alert" class="secondary wide">${al.length ? 'Breyta viðvörunum' : 'Bæta við viðvörun'}</button>
        ${a.fid ? '<button type="button" data-act="fjopen" class="secondary wide fjbtn">Opna í Fjárvís ↗</button>' : ''}
      </div>
      ${mine.length ? `<div class="recent"><h4>Síðustu atburðir</h4><ul class="list">${mine.map(e => `<li><span>${esc(typeLabel(e.type))}: <strong>${esc(e.value)}</strong></span><span class="sub">${fmtDT(e.ts)}${e.by && e.by !== userEmail ? ' · ' + esc(e.by.split('@')[0]) : ''}</span></li>`).join('')}</ul></div>` : ''}`;
    card.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => action(b.dataset.act)));
    renderPhotos(a, card.querySelector('.photos'));
    card.querySelectorAll('.plink[data-num]').forEach(b => b.addEventListener('click', () => { const x = byNum.get(b.dataset.num); if (x) { show(x, { quiet: true }); window.scrollTo(0, 0); } }));
    card.querySelectorAll('.kchip[data-num]').forEach(b => b.addEventListener('click', () => { const x = byNum.get(b.dataset.num); if (x) { show(x, { quiet: true }); window.scrollTo(0, 0); } }));
    card.querySelectorAll('[data-fetus]').forEach(b => b.addEventListener('click', () => {
      const prev = lastFetus(a.num);
      if (prev && Date.now() - prev.ts < 864e5) ops.delEvent(prev.id); // leiðrétting sama dag skrifar yfir
      ops.addEvent(a, 'fetus', b.dataset.fetus);
      show(a, { quiet: true });
    }));
    if (!opts.quiet) { if (al.length || dead) warnSignal(); flash(); }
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
    if (eidFill && $('#dlg').open) { eidFill(raw); return; }  // örmerkjagluggi opinn: nýja merkið fer í reitinn
    if (lambDlg.active) { lambDlg.fill(raw.trim()); return; } // burðarskráning opin: merkið fer í örmerkjareit
    if (fangDlg.active) { fangDlg.scan(raw); return; }         // fanggluggi opinn: hrúturinn sem er skannaður er valinn
    const a = byEid.get(eid);
    // Skönnun í röð (t.d. talning) skiptir út spjaldinu í sögunni í stað þess að hlaða upp hundruðum skjáa
    if (activeTab === 'scan' && history.state?.tab === 'scan' && history.state?.num) navReplace = true;
    showTab('scan'); window.scrollTo(0, 0);   // hver skönnun sýnir spjaldið frá toppi (líka sama kind aftur)
    $('#searchResults').innerHTML = '';
    if (!a) { show(null, { eid: raw.trim() }); return; }
    const repeat = !ops.scan(a.num);
    updateBadge();
    if (group && a.sex === 'Ær' && a.status === 'Lifandi') groupScan(a);   // hópfang: skönnuð ær fer í hópinn
    show(a, { repeat });
  }

  // ---------- Leit ----------
  on('#searchForm', 'submit', e => {
    e.preventDefault();
    const q = $('#searchInput').value.trim();
    if (!q) return;
    const digits = normEid(q);
    if (digits.length >= 12) { handleEid(q); return; }
    const ql = q.toLowerCase();
    const isVid = /^\d{4}$/.test(q);   // númerið af appelsínugula merkinu, t.d. 1363 = 21-363
    const onTag = a => isVid && vidOf(a.num) === q;
    const alive = a => a.status === 'Lifandi' || a.status === 'Lamb';
    const rank = a => (onTag(a) ? 0 : 2) + (alive(a) ? 0 : 1);   // merkisnúmer fyrst, lifandi á undan dauðum
    const hits = [...byNum.values()].filter(a => a.num.includes(q) || onTag(a) || (a.name && a.name.toLowerCase().includes(ql)) || (digits.length >= 3 && normEid(a.eid).endsWith(digits)))
      .sort((p, r) => rank(p) - rank(r)).slice(0, 12);
    const tagLive = hits.filter(a => onTag(a) && alive(a));
    if (hits.length === 1 || tagLive.length === 1) { $('#searchResults').innerHTML = ''; show(tagLive[0] || hits[0]); return; }
    $('#searchResults').innerHTML = hits.length
      ? hits.map(a => `<button type="button" data-num="${esc(a.num)}">${esc(label(a))} <span class="sub">${esc(a.geno || '')}${a.status && !NOT_DEAD.includes(a.status) ? ` · ${esc((a.afdrif || a.status).toLowerCase())}${a.died ? ' ' + esc(a.died.slice(0, 4)) : ''}${a.year ? ' (f. ' + esc(a.year) + ')' : ''}` : ''}</span></button>`).join('')
      : '<p class="hint">Ekkert fannst.</p>';
    $('#searchResults').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { $('#searchResults').innerHTML = ''; show(byNum.get(b.dataset.num)); }));
  });

  // ---------- Atburðir og viðvaranir ----------
  const TYPES = { weight: 'Þyngd (kg)', score: 'Holdastig', med: 'Lyfjagjöf', note: 'Athugasemd', fetus: 'Fósturtalning', cull: 'Ástæða förgunar', fjev: 'Atburður' };
  // Atburðir – sömu listar og númer og í „Skrá atburð“ í Fjárvís (eftir kyni gripsins)
  const FJ_EVENTS = {
    L: ['2 Vanskapað / óskilgreint', '3 Slasaðist / troðið undir', '4 Ómarktækur til einkunna', '5 Síðheimtungur', '6 Fékk slefsýki', '7 Fékk blóðsótt', '8 Fékk stíuskjögur',
      '9 Beitt á grænfóður', '10 Skoða lamb til lífs í haust', '11 Lambið fæddist lífslítið', '12 Lambið er heimalningur', '14 Erfitt að koma á spena', '15 Joðskortur',
      '16 Naflaslit / kviðslit', '17 Fótagallar', '19 Annað', '29 Áverkar eftir dýrbít'],
    H: ['3 Kviðrif', '4 Fóðureitrun', '5 Sólarofnæmi', '8 Tannlos', '9 Slasaðist', '10 Farga næsta haust', '11 Vanþrif', '12 Slæmir fætur', '13 Afvelta', '19 Annað', '29 Áverkar eftir dýrbít'],
    'Æ': ['1 Júgúrbólga', '2 Fékk doða', '3 Kviðrif', '4 Fóðureitrun', '5 Sólarofnæmi', '6 Leg gekk út', '7 Skeiðarsig', '8 Tannlos', '9 Slasaðist', '10 Farga næsta haust',
      '11 Vanþrif', '12 Slæmir fætur', '13 Afvelta', '14 Ill við lambið', '15 Ærin sædd', '16 Skemmt júgur', '17 Gefnir frjósemishormónar', '18 Óvenjuleg beiðslishegðun',
      '19 Annað', '20 Burðarerfiðleikar', '21 Mjólkar lítið', '22 Mjólkar vel', '23 Keisaraskurður', '24 Júgurgallar - illa staðsettur', '25 Júgurgallar - dvergspenar',
      '26 Júgurgallar - stórspena', '27 Júgurgallar - misjúgra', '28 Júgurgallar - stórt júgur', '29 Áverkar eftir dýrbít', '31 Legsnúningur', '32 Bóglos',
      '33 Slæmar klaufir', '34 Helti/slys', '35 Öndunarfæravandamál'] };
  const FJ_KIND = { L: 'Lömb', H: 'Hrútar', 'Æ': 'Ær' };
  async function registerFjEvent(a) {
    let kind = a.isLamb ? 'L' : a.sex === 'Hrútur' ? 'H' : 'Æ';
    const opts = k => '<option value="">– veldu atburð –</option>' + FJ_EVENTS[k].map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
    const p = dialog(`Atburður – ${label(a)}`, `
      <div class="field"><div class="fl">Kyn (eins og í Fjárvís)</div>
        <div class="segctl fjkind">${Object.entries(FJ_KIND).map(([k, t]) => `<button type="button" data-k="${k}" class="${k === kind ? 'on' : ''}">${t}</button>`).join('')}</div></div>
      <label class="fl">Atburður<select name="v" required>${opts(kind)}</select></label>
      ${dateChipsHtml(isoToday())}
      <label class="fl">Athugasemd<input name="note" placeholder="Valfrjálst"></label>
      <p class="lbl">Sami listi og „Skrá atburð“ í Fjárvís. Atburðurinn fer í Fjárvís-skrána undir Meira, sem þú lest svo inn í Fjárvís.</p>`);
    const body = $('#dlgBody');
    wireDateChips(body);
    body.querySelectorAll('.fjkind [data-k]').forEach(b => b.addEventListener('click', () => {
      kind = b.dataset.k; body.querySelectorAll('.fjkind [data-k]').forEach(x => x.classList.toggle('on', x === b));
      body.querySelector('[name=v]').innerHTML = opts(kind);
    }));
    const v = await p;
    if (v == null || v === '') return;
    const note = (body.querySelector('[name=note]').value || '').trim();
    const date = body.querySelector('[name=date]').value;
    const ts = date === isoToday() ? Date.now() : new Date(date + 'T12:00:00').getTime();
    ops.addEvent(a, 'fjev', note ? `${v} – ${note}` : v, ts);
    show(a, { quiet: true });
  }
  const FETUS_TEXT = n => ({ 0: 'Geld (engin fóstur)', 1: '1 fóstur', 2: '2 fóstur', 3: '3 fóstur', 4: '4 fóstur' }[n] || `${n} fóstur`);
  // Nýjasta fósturtalning ærinnar á tímabilinu (sjálfgefið: yfirstandandi tímabil)
  const lastFetus = (num, season = curSeason()) => events.filter(e => e.num === num && e.type === 'fetus' && seasonOf(e.ts) === season).sort((a, b) => b.ts - a.ts)[0];
  let fetusMode = !!store.get('fetusMode', false); // talningarhamur í þessu tæki
  // ---------- Hópfang: hrútur gengur með hópi áa. Ærnar í hópnum eru skannaðar og fá sama hrút og dagsetningu. ----------
  // Hópurinn er geymdur í tækinu (eins og talningarhamur); fangið sjálft fer í sameiginlega grunninn eins og annað fang.
  let group = store.get('groupMating', null);   // { ram: valnúmer hrúts, date: dagurinn sem hann fór inn }
  let groupLast = null;                          // síðasta skönnun í hópfangi: { num, id } (skráð), { num, kin } (skyld, ekki skráð) eða { num, already }
  const GROUP_SPREAD = 17;                       // ein gangmálslota: burður getur dreifst yfir svo marga daga
  const isGroupM = (m, g = group) => g && m.method === 'hopur' && numOf(m.ram) === numOf(g.ram) && m.date === g.date;
  const inGroup = num => matings.some(m => m.ewe === num && isGroupM(m));
  const groupCount = () => new Set(matings.filter(m => isGroupM(m)).map(m => m.ewe)).size;
  const groupKin = a => { const r = byNum.get(numOf(group.ram)); if (!r) return [];
    const f = makeKin().lambF(a, r); return [...kinship(a, r.num), ...(f >= 0.0625 ? [`skyldleikarækt lambs yrði ${fTxt(f)}`] : [])]; };
  const groupAdd = a => { const m = { id: uid(), ts: Date.now(), ewe: a.num, ram: group.ram, date: group.date, method: 'hopur', note: '', by: userEmail };
    ops.addMating(m); return m.id; };
  function groupScan(a) {   // skönnuð lifandi ær á meðan hópfang er í gangi
    if (inGroup(a.num)) { groupLast = { num: a.num, already: true }; return; }
    const kin = groupKin(a);
    groupLast = kin.length ? { num: a.num, kin } : { num: a.num, id: groupAdd(a) };
  }
  async function groupStart() {
    const rams = live.filter(a => a.sex === 'Hrútur').sort((p, q) => label(p).localeCompare(label(q), 'is'));
    const p = dialog('Hópfang – hrútur með hópi', `
      <p class="lbl" style="margin-top:0">Veldu hrútinn og daginn sem hann fór inn til ánna. Skannaðu svo ærnar í hópnum með stafnum – eða veldu þær úr lista á Fang-síðunni ef þú ert ekki með skanna. Hver á fær fang með þessum hrút og þessum degi.</p>
      <label class="fl">Hrútur<select name="v" required><option value="">– veldu hrút –</option>${rams.map(r => `<option value="${esc(r.num)}">${esc(label(r))} · ${esc(r.geno || '–')}</option>`).join('')}</select></label>
      ${dateChipsHtml(isoToday())}
      <p class="lbl">Ær sem er skyld hrútnum er ekki skráð sjálfkrafa – appið varar við henni svo hægt sé að taka hana úr hópnum.</p>`);
    const body = $('#dlgBody'); wireDateChips(body);
    const v = await p; if (!v) return;
    group = { ram: v, date: body.querySelector('[name=date]').value || isoToday() }; groupLast = null;
    store.set('groupMating', group);
    renderFang(); toast(`Hópfang hafið: ${ramLabel(v)} – skannaðu eða veldu ærnar`);
  }
  function groupEnd() {
    if (!confirm(`Ljúka hópfangi með ${ramLabel(group.ram)}?\n${groupCount()} ær eru skráðar í hópinn. Skráningarnar haldast.`)) return;
    group = null; groupLast = null; store.set('groupMating', null); renderFang();
    if (current) show(current, { quiet: true });
  }
  const typeLabel = t => TYPES[t] || t;
  // Ástæða förgunar – sami listi og „Skrá ástæðu förgunar“ í Fjárvís. Vistað sem atburður af tegund 'cull'.
  let CULL_REASONS = ['Elli', 'Fóðrunarvandamál', 'Fótavandamál', 'Almenn vanheilsa', 'Kviðslit', 'Bóglos', 'Fellt vegna arfgerðar', 'Annað'];
  // Vallistar úr SQL (tafla vallistar) koma í stað innbyggðu listanna; vantar flokk → innbyggði listinn gildir áfram
  function applyVallistar(rows) {
    if (!Array.isArray(rows) || !rows.length) return;
    const by = f => rows.filter(r => r.flokkur === f).sort((a, b) => (a.rodun ?? a.kodi ?? 0) - (b.rodun ?? b.kodi ?? 0));
    const ev = by('atburdur');
    if (ev.length) { const o = { L: [], H: [], 'Æ': [] }; for (const r of ev) if (o[r.kyn]) o[r.kyn].push(r.kodi != null ? `${r.kodi} ${r.heiti}` : r.heiti); for (const k in o) if (o[k].length) FJ_EVENTS[k] = o[k]; }
    const fo = by('forgun'); if (fo.length) CULL_REASONS = fo.map(r => r.heiti);
    const vi = by('vidvorun'); if (vi.length) ALERT_PRESETS = vi.map(r => r.heiti);
    const ra = by('ridu_aer').filter(r => r.kodi && r.gildi != null); if (ra.length) RIDU_AER = Object.fromEntries(ra.map(r => [r.kodi, Number(r.gildi)]));
    const rh = by('ridu_hrutar').filter(r => r.kodi && r.gildi != null);
    if (rh.length) RIDU_HRUT = rh.map(r => ({ y: r.kodi, pct: Number(r.gildi), rest: String(r.auka || '').split(',').map(s => s.trim()).filter(Boolean), restTxt: r.heiti }));
    const ho = by('ridu_holf'); RIDU_HOLF = ho.length ? ho[0].heiti : '';   // heiti varnarhólfsins (sýnt á riðuáætlunarspjaldinu ef það er skráð)
  }
  const cullReason = v => String(v || '').split(' – ')[0];
  const cullNote = v => String(v || '').split(' – ').slice(1).join(' – ');
  const lastCull = num => events.filter(e => e.num === num && e.type === 'cull').sort((a, b) => b.ts - a.ts)[0];

  // Breyta lit og hornalagi – valið úr töflunum litir og hornalag í Supabase
  async function editTraits(a) {
    if (!colorList.length || !hornList.length) { alert('Vallistar fyrir lit og horn finnast ekki. Keyra þarf supabase/2026-11-28_litir_horn.sql í Supabase (og vera innskráður).'); return; }
    const bare = v => String(v || '').replace(/^\d+\s+/, '').trim();
    const opts = (list, cur, groups) => {
      const curB = bare(cur); let found = false;
      const opt = r => { const v = traitVal(r), sel = r.heiti === curB; if (sel) found = true; return `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(v)}</option>`; };
      let html = '';
      if (groups) {
        const G = { 1: 'Hvítt', 2: 'Grátt', 3: 'Svart', 4: 'Mórautt', 5: 'Grámórautt' };
        const by = new Map(); for (const r of list) { const g = Math.floor((r.kodi ?? r.rodun ?? 0) / 10); if (!by.has(g)) by.set(g, []); by.get(g).push(r); }
        for (const [g, l] of [...by.entries()].sort((x, y) => x[0] - y[0])) html += `<optgroup label="${esc(G[g] || 'Annað')}">${l.map(opt).join('')}</optgroup>`;
      } else html = list.map(opt).join('');
      return `<option value=""${!cur ? ' selected' : ''}>– ekki skráð –</option>${cur && !found ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : ''}${html}`;
    };
    const p = dialog(`Litur og horn – ${label(a)}`, `
      <label class="fl">Litur<select name="litur">${opts(colorList, a.color, true)}</select></label>
      <label class="fl">Horn<select name="horn">${opts(hornList, a.horns, false)}</select></label>
      <p class="lbl">Breytingin geymist í appinu og helst þótt gögn séu uppfærð úr Fjárvís. Mundu að skrá hana líka í Fjárvís.</p>
      <input type="hidden" name="v" value="ok">`);
    const v = await p; if (v == null) return;
    ops.setTraits(a, $('#dlgBody [name=litur]').value, $('#dlgBody [name=horn]').value);
    show(a, { quiet: true });
  }

  // Myndir af gripum – lokuð geymsla í Supabase (bucket "myndir") + taflan myndir. Krefst nettengingar.
  const urlCache = new Map();   // slod -> { url, exp }
  async function signedUrls(paths) {
    const need = paths.filter(p => !((urlCache.get(p) || {}).exp > Date.now()));
    if (need.length) {
      const r = await sb.storage.from('myndir').createSignedUrls(need, 3600);
      if (!r.error) for (const x of r.data) if (x.signedUrl) urlCache.set(x.path, { url: x.signedUrl, exp: Date.now() + 3300e3 });
    }
    return p => (urlCache.get(p) || {}).url || '';
  }
  // Sæðingarhrútar fá sérstakan lykil (S:26-841) svo mynd þeirra lendi aldrei á eigin grip með sama valnúmer
  const isAi = a => a.status === 'Sæðingarhrútur';
  const photoKey = a => isAi(a) ? 'S:' + a.num : a.num;
  const photoDir = a => isAi(a) ? 'saedingarhrutar/' + a.num : a.num;
  const fromCatalog = p => /^saedingarhrutar\/[^/]+\.jpg$/.test(p.slod);   // mynd úr hrútaskrá
  // Smámyndir í hrútavali: <span class="ramimg" data-ph="lykill">
  async function fillThumbs(root) {
    const els = [...root.querySelectorAll('[data-ph]')].filter(e => (photos.get(e.dataset.ph) || []).length);
    if (!els.length) return;
    const url = await signedUrls(els.map(e => photos.get(e.dataset.ph)[0].slod));
    for (const e of els) { const u = url(photos.get(e.dataset.ph)[0].slod); if (u) { e.innerHTML = `<img src="${esc(u)}" alt="" loading="lazy">`; e.hidden = false; e.closest('.ramopt')?.classList.add('hasimg'); } }
  }
  async function renderPhotos(a, box, sel = 0) {
    if (!box) return;
    if (!photosOk) { box.innerHTML = '<div class="phhead"><h4>Myndir</h4></div><p class="sub">Myndageymsla er ekki uppsett – keyra þarf supabase/2026-11-28_myndir.sql í Supabase.</p>'; return; }
    const list = photos.get(photoKey(a)) || [];
    sel = Math.max(0, Math.min(sel, list.length - 1));
    const head = `<div class="phhead"><h4>Myndir${list.length > 1 ? ` (${list.length})` : ''}</h4><label class="phadd">＋ Bæta við mynd<input type="file" accept="image/*"></label></div>`;
    if (!list.length) box.innerHTML = head + '<p class="sub">Engin mynd enn. Taktu mynd eða veldu úr myndasafni símans.</p>';
    else {
      box.innerHTML = head + '<div class="phmain"><div class="phload">Sæki mynd…</div></div>' + (list.length > 1 ? '<div class="phthumbs"></div>' : '');
      const url = await signedUrls(list.map(p => p.slod));
      if (!box.isConnected) return;
      const cur = list[sel];
      box.querySelector('.phmain').innerHTML = `<img src="${esc(url(cur.slod))}" alt="Mynd af ${esc(label(a))}">
        <div class="phmeta"><span>${fromCatalog(cur) ? 'Mynd úr hrútaskrá 2026–2027' : esc(fmtIsDate(String(cur.tekin).slice(0, 10))) + (cur.by && cur.by !== userEmail ? ' · ' + esc(cur.by.split('@')[0]) : '')}</span><button type="button" class="linkbtn phdel">Eyða mynd</button></div>`;
      const th = box.querySelector('.phthumbs');
      if (th) th.innerHTML = list.map((p, i) => `<button type="button" class="phthumb${i === sel ? ' on' : ''}" data-i="${i}" aria-label="Mynd ${i + 1}"><img src="${esc(url(p.slod))}" alt=""></button>`).join('');
      box.querySelectorAll('.phthumb').forEach(b => b.addEventListener('click', () => renderPhotos(a, box, Number(b.dataset.i))));
      const img = box.querySelector('.phmain img');
      img.addEventListener('click', () => img.classList.toggle('zoom'));   // ýta á mynd = fylla skjáinn, ýta aftur = loka
      box.querySelector('.phdel').addEventListener('click', () => deletePhoto(a, cur, box));
    }
    const inp = box.querySelector('input[type=file]');
    inp.addEventListener('change', () => { const f = inp.files[0]; if (f) uploadPhoto(a, f, box); });
  }
  // Minnka mynd í mest 1600 px og vista sem JPEG (~200–400 KB) – sparar geymslu og gagnamagn
  async function shrinkImage(file, max = 1600) {
    const src = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Næ ekki að lesa myndina')); i.src = src; });
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Næ ekki að þjappa myndinni')), 'image/jpeg', 0.82));
    } finally { URL.revokeObjectURL(src); }
  }
  async function uploadPhoto(a, file, box) {
    if (!navigator.onLine) { alert('Ekkert netsamband. Myndir þarf að senda á meðan síminn er nettengdur.'); return; }
    const h = box.querySelector('.phhead h4'); if (h) h.textContent = 'Sendi mynd…';
    box.querySelector('.phadd')?.classList.add('busy');
    try {
      const blob = await shrinkImage(file);
      const key = photoKey(a);
      const slod = `${photoDir(a)}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
      const up = await sb.storage.from('myndir').upload(slod, blob, { contentType: 'image/jpeg', upsert: false });
      if (up.error) throw up.error;
      const ins = await sb.from('myndir').insert({ num: key, slod }).select('id,num,slod,tekin,skrad_af').single();
      if (ins.error) { await sb.storage.from('myndir').remove([slod]); throw ins.error; }
      if (!photos.has(key)) photos.set(key, []);
      if (!photos.get(key).some(p => p.id === ins.data.id)) photos.get(key).unshift({ id: ins.data.id, slod, tekin: ins.data.tekin, by: ins.data.skrad_af });
      renderPhotos(a, box, 0);
    } catch (e) { alert('Ekki tókst að vista myndina: ' + (e.message || e)); renderPhotos(a, box); }
  }
  async function deletePhoto(a, p, box) {
    if (!confirm('Eyða þessari mynd? Það er ekki hægt að afturkalla.')) return;
    const r = await sb.from('myndir').update({ eytt: true }).eq('id', p.id);
    if (r.error) { alert('Ekki tókst að eyða myndinni: ' + r.error.message); return; }
    await sb.storage.from('myndir').remove([p.slod]);
    photos.set(photoKey(a), (photos.get(photoKey(a)) || []).filter(x => x.id !== p.id));
    renderPhotos(a, box, 0);
  }

  // Nafn á kind – vistast í gripir.nafn og merkist handbreytt (uppfærsla úr Fjárvís skrifar ekki yfir það)
  async function editName(a) {
    const v = await dialog(`Nafn – ${a.num}`, `
      <label class="fl">Nafn<input name="v" type="text" maxlength="30" autocomplete="off" autocapitalize="words" value="${esc(a.name || '')}" placeholder="t.d. Gjöf"></label>
      <p class="lbl">Tómt nafn = nafnlaus. Breytingin helst þótt gögn séu uppfærð úr Fjárvís. Mundu að skrá nafnið líka í Fjárvís.</p>`);
    if (v == null) return;
    const name = v.replace(/\s+/g, ' ').trim();
    const dup = name && live.find(x => x !== a && x.name && x.name.toLowerCase() === name.toLowerCase());
    if (dup && !confirm(`${dup.num} heitir líka ${dup.name}. Vista samt?`)) return;
    ops.setName(a, name);
    show(a, { quiet: true });
  }

  // Örmerki – nýtt merki í stað týnds. Skönnun meðan glugginn er opinn fyllir reitinn.
  let eidFill = null;
  const fmtEid = s => { const d = normEid(s); return d.length === 15 ? `${d.slice(0, 3)} ${d.slice(3)}` : null; };
  async function editEid(a) {
    let msg = '', val = a.eid || '';
    for (;;) {
      for (let i = 0; i < 50 && $('#dlg').open; i++) await new Promise(r => setTimeout(r, 20));
      const p = dialog(`Örmerki – ${label(a)}`, `
        ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
        <label class="fl">Örmerki<input name="v" type="text" inputmode="numeric" autocomplete="off" value="${esc(val)}" placeholder="937 000004677742"></label>
        <p class="lbl">${btOn() ? 'Skannaðu nýja merkið með stafnum eða sláðu númerið inn.' : 'Sláðu inn 15 stafa númerið á gula merkinu.'} Breytingin helst þótt gögn séu uppfærð úr Fjárvís. Mundu að skrá merkið líka í Fjárvís.</p>`);
      eidFill = raw => { const i = $('#dlgBody [name=v]'); if (i) i.value = fmtEid(raw) || raw.trim(); };
      const v = await p;
      eidFill = null;
      if (v == null) return;
      val = v.trim();
      const eid = val ? fmtEid(val) : '';
      if (eid === null) { msg = 'Örmerki á að vera 15 tölustafir, t.d. 937 000004677742.'; continue; }
      const other = eid && DATA.animals.find(x => x !== a && normEid(x.eid) === normEid(eid));
      if (other && !confirm(other.status === 'Lifandi'
        ? `Merkið er skráð á lifandi grip: ${label(other)}.\n\nFæra það á ${label(a)}? Þá verður ${other.num} án örmerkis.`
        : `Merkið er skráð á ${label(other)} (${other.afdrif || other.status || 'ekki lifandi'}).\n\nFæra það á ${label(a)}?`)) return;
      if (other) ops.setEid(other, '');
      ops.setEid(a, eid);
      toast(eid ? `Örmerki ${a.num}: ${eid}` : `Örmerki tekið af ${a.num}`);
      return show(a, { quiet: true });
    }
  }

  // ---------- Breyta lykilorði (innskráður notandi velur sitt eigið) ----------
  async function changePassword() {
    if (!sb || mode !== 'cloud') return;
    let msg = '';
    for (;;) {
      // Bíða þar til fyrri gluggi er lokaður (niðurstaðan kemur við „Vista“, rétt áður en vafrinn lokar honum)
      for (let i = 0; i < 50 && $('#dlg').open; i++) await new Promise(r => setTimeout(r, 20));
      const p = dialog('Breyta lykilorði', `
        ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
        <label class="fl">Nýtt lykilorð<input name="v" type="password" autocomplete="new-password" minlength="8" required></label>
        <label class="fl">Endurtaka nýtt lykilorð<input name="pw2" type="password" autocomplete="new-password" minlength="8" required></label>
        <p class="lbl">Minnst 8 stafir. Lykilorðið gildir í öllum tækjum; þú helst innskráð(ur) í þessu.</p>`);
      const pw2 = $('#dlgBody [name=pw2]');
      const v = await p;
      if (v == null) return;
      const pw = $('#dlgBody [name=v]').value;   // ekki trim – bil geta verið hluti af lykilorði
      if (pw.length < 8) { msg = 'Lykilorðið þarf að vera minnst 8 stafir.'; continue; }
      if (pw !== pw2.value) { msg = 'Lykilorðin eru ekki eins.'; continue; }
      if (!navigator.onLine) { msg = 'Ekkert netsamband – reyndu aftur þegar síminn er nettengdur.'; continue; }
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) { msg = /same|different/i.test(error.message) ? 'Nýja lykilorðið má ekki vera það sama og það gamla.' : 'Ekki tókst að breyta lykilorði: ' + error.message; continue; }
      toast('Lykilorði breytt');
      return;
    }
  }

  // ---------- Fjárvís: opna grip og afrita breytingu ----------
  // Fjárvís leyfir ekki skráningu úr öðrum forritum, svo appið opnar rétta síðu og afritar gildið til að líma.
  function fjPending(a) {
    if (!a || !a.fid) return [];
    const ed = a.edited || [], out = [];
    const fjName = ((BL.byId.get(Number(a.fid)) || {}).gripur || '').split(' ').slice(1).join(' ');
    if (ed.includes('nafn') && (a.name || '') !== fjName) out.push(['Nafn', a.name || '(nafnlaus)']);
    if (ed.includes('litur') && a.color) out.push(['Litur', a.color]);
    if (ed.includes('horn') && a.horns) out.push(['Horn', a.horns]);
    if (ed.includes('eid') && a.eid) out.push(['Örmerki', a.eid]);
    return out;
  }
  function toast(msg) {
    let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
    t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500);
  }
  // ---------- Samstilling: hvað bíður og hvað komst ekki í grunninn ----------
  const OP_LABEL = { 'event.add': 'Atburður', 'event.del': 'Eyða atburði', 'alerts.set': 'Viðvaranir', 'birth.add': 'Burður', 'birth.del': 'Eyða burði', 'fang.add': 'Fang',
    'fang.del': 'Eyða fangi', 'session.new': 'Ný talning', 'scan.add': 'Skönnun í talningu', 'ai.upsert': 'Sæðingarhrútar úr skrá', 'gripir.patch': 'Breyting á grip', 'gripir.upsert': 'Gripir úr Fjárvís-skrá' };
  function opText(op) {
    const p = (op && op.p) || {}, k = op && op.k;
    const n = p.num || p.aer || p.modir || '';
    const who = n && !String(n).startsWith('aset:') ? (label(byNum.get(n)) || n) : '';
    const what = k === 'event.add' ? (p.tegund === 'aset' ? 'ásetningarval' : p.tegund === 'fjx' ? 'merking á Fjárvís-skrá' : `${typeLabel(p.tegund)}: ${p.gildi}`)
      : k === 'fang.add' ? `× ${ramLabel(p.hrutur) || '?'} ${fmtIsDate(p.dagsetning)}`
      : k === 'birth.add' ? `${fmtIsDate(p.faedingardagur)} · ${(p.lambs || []).length} lömb`
      : k === 'alerts.set' ? (p.list || []).join(', ') || '(engar)'
      : k === 'gripir.patch' ? ['nafn', 'litur', 'horn'].filter(f => f in p).map(f => `${f} ${p[f] || '–'}`).join(', ')
      : p.n ? `${p.n} línur` : '';
    return [OP_LABEL[k] || k, who, what].filter(Boolean).join(' · ');
  }
  function syncDialog() {
    const dlg = $('#dlg'), bad = failedOps();
    $('#dlgTitle').textContent = 'Samstilling';
    $('#dlgOk').textContent = 'Loka';
    const canRetry = bad.some(x => !x.big);
    $('#dlgBody').innerHTML = `
      <p class="lbl">${outbox.length ? `${outbox.length} skráningar bíða sendingar – þær fara sjálfkrafa þegar samband næst við grunninn.` : 'Ekkert bíður sendingar.'}</p>
      ${bad.length ? `<div class="fl">Komust ekki í grunninn (${bad.length})</div>
        <ul class="list syncfail">${bad.map((x, i) => `<li><span>${esc(opText(x.op))}<div class="sub">${x.ts ? esc(fmtDT(x.ts)) + ' · ' : ''}${esc(x.err)}</div></span>
          <button type="button" class="secondary" data-drop="${i}">Henda</button></li>`).join('')}</ul>
        ${canRetry ? '<button type="button" id="syncRetry">Reyna aftur að senda</button>' : ''}
        <p class="lbl">„Reyna aftur“ setur skráningarnar aftur í biðröðina. „Henda“ fjarlægir skráningu sem á ekki að fara inn.${bad.some(x => x.big) ? ' Gripaskrá úr Fjárvís er ekki geymd hér – hladdu henni inn aftur.' : ''}</p>` : '<p class="lbl">Allar skráningar hafa skilað sér í grunninn.</p>'}`;
    const after = () => { syncStatus(); if (activeTab === 'home') safely('Forsíða', renderHome); };
    $('#dlgBody').querySelectorAll('[data-drop]').forEach(b => b.addEventListener('click', () => {
      if (!confirm('Henda þessari skráningu? Hún fer þá ekki í grunninn.')) return;
      const l = failedOps(); l.splice(Number(b.dataset.drop), 1); store.set('outbox_villur', l); after(); syncDialog();
    }));
    const rt = $('#dlgBody').querySelector('#syncRetry');
    if (rt) rt.addEventListener('click', () => {
      const l = failedOps(); store.set('outbox_villur', l.filter(x => x.big));
      for (const x of l) if (!x.big) outbox.push(x.op);
      store.set('outbox', outbox); dlg.close(); after(); flush();
    });
    dlg.onclose = null; dlg.returnValue = '';
    if (!dlg.open) dlg.showModal();
  }

  // ---------- Afrit: allar skráningar í eina skrá ----------
  // Skráningarnar (atburðir, fang, burður, talningar …) eru hvergi til nema í grunninum. Afritið er ein JSON-skrá með töflum appsins
  // eins og þær eru í grunninum (allar raðir, líka þær sem hefur verið eytt), svo hægt sé að endurheimta ef eitthvað fer úrskeiðis.
  // Fjárvís-gögnin (kynbótamat, slátrun …) eru ekki með – þau má alltaf sækja aftur úr Fjárvís – og ekki myndirnar sjálfar.
  const BACKUP = { gripir: ['num'], atburdir: ['id'], vidvaranir: ['id'], burdur: ['id'], lomb: ['id'], fang: ['id'], talningar: ['id'], talning_skannar: ['talning_id', 'num'],
    myndir: ['id'], saedingarhrutar: ['num'], vallistar: ['id'], litir: ['heiti'], hornalag: ['heiti'] };
  async function makeBackup() {
    if (mode !== 'cloud' || !sb) return;
    if (!navigator.onLine) { toast('Ekkert netsamband – afritið er tekið úr grunninum og þarf net'); return; }
    toast('Tek afrit…');
    const tables = {};
    try {
      await Promise.all(Object.entries(BACKUP).map(async ([t, keys]) => {
        try { tables[t] = await all(() => keys.reduce((b, k) => b.order(k), sb.from(t).select('*'))); }
        catch (e) { if (errKind(e) !== 'data') throw e; }   // tafla sem er ekki til í grunninum: sleppt
      }));
    } catch (err) { console.warn('Afrit', err); toast('Afrit tókst ekki – náði ekki í grunninn. Reyndu aftur.'); return; }
    const n = t => (tables[t] || []).length, del = t => (tables[t] || []).filter(r => r.eytt).length;
    const blob = new Blob([JSON.stringify({ app: 'Forysta', utgafa: APP_VERSION, tekid: new Date().toISOString(), tekid_af: userEmail,
      skyring: 'Afrit af töflum appsins í Supabase: allar raðir, líka eyddar (eytt = true). Fjárvís-gögn (kynbótamat, slátrun o.fl.) og myndirnar sjálfar eru ekki með.',
      bidrod_i_thessu_taeki: outbox, komst_ekki_i_grunninn_ur_thessu_taeki: failedOps(), toflur: tables })], { type: 'application/json' });
    const name = `forysta-afrit_${isoToday()}.json`;
    // Skráin er vistuð með sérstakri ýtingu: deiligluggi símans opnast aðeins ef ýtt er rétt áður.
    const dlg = $('#dlg');
    $('#dlgTitle').textContent = 'Afrit tilbúið';
    $('#dlgOk').textContent = 'Loka';
    $('#dlgBody').innerHTML = `
      <ul class="list">
        <li><span>Gripir<div class="sub">${live.length} lifandi, auk dauðra og forfeðra</div></span><span>${n('gripir')}</span></li>
        <li><span>Atburðir<div class="sub">þyngd, lyf, athugasemdir, fósturtalning, förgun, ásetningarval${del('atburdir') ? ` · ${del('atburdir')} eyddir fylgja með` : ''}</div></span><span>${n('atburdir')}</span></li>
        <li><span>Fangskráningar</span><span>${n('fang')}</span></li>
        <li><span>Burðir<div class="sub">${n('lomb')} lömb</div></span><span>${n('burdur')}</span></li>
        <li><span>Viðvaranir</span><span>${n('vidvaranir')}</span></li>
        <li><span>Talningar<div class="sub">${n('talning_skannar')} skannanir</div></span><span>${n('talningar')}</span></li>
        <li><span>Annað<div class="sub">sæðingarhrútar, vallistar, litir og horn, skrá yfir myndir</div></span><span>${n('saedingarhrutar') + n('vallistar') + n('litir') + n('hornalag') + n('myndir')}</span></li>
      </ul>
      <button type="button" id="backupSave">Vista skrána (${Math.max(1, Math.round(blob.size / 1024))} KB)</button>
      <p class="lbl">Skráin heitir ${esc(name)}. Geymdu hana utan símans, t.d. í OneDrive eða sendu þér hana í tölvupósti. Hún inniheldur gögn um hjörðina, svo ekki setja hana á opinn stað. Myndirnar sjálfar og Fjárvís-gögnin eru ekki í henni.</p>`;
    $('#dlgBody').querySelector('#backupSave').addEventListener('click', async () => {
      if (!(await saveFile(name, blob))) return;
      store.set('lastBackup', Date.now()); dlg.close(); toast('Afrit vistað: ' + name); refreshUi(true);
    });
    dlg.onclose = null; dlg.returnValue = '';
    if (!dlg.open) dlg.showModal();
  }

  // ---------- Fjárvís-skrár: skráningar á því sniði sem Fjárvís les inn ----------
  // Fjárvís tekur ekki við skráningum beint frá öðrum forritum, en hver skráningarsíða þar les inn CSV-skrá („Lesa inn csv skrá“).
  // Hér eru skrárnar búnar til á því sniði: semíkomma á milli reita, dagsetning DD/MM/ÁÁÁÁ og gripur sem valnúmer.
  // Hver sótt skrá er merkt með földum atburði (tegund „fjx“, gildi = auðkenni línanna í henni) svo sama skráning fari ekki
  // tvisvar í Fjárvís. Merkingin samstillist milli síma eins og aðrir atburðir og hana má afturkalla.
  const dmy = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  const isoOf = ts => { const d = new Date(ts); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
  const isVal = n => /^\d\d-\d\d\d$/.test(n || '');
  const fjxText = s => String(s || '').replace(/\s*[;\r\n]+\s*/g, ', ').trim();
  // Gripur eins og Fjárvís þekkir hann: valnúmer, lambanúmer (1–9999) eða örmerki („937 000004676692“)
  function fjxGripur(num, eid) {
    if (isVal(num)) return num;
    const a = byNum.get(num);
    if (a && a.isLamb && /^\d{1,4}$/.test(num) && Number(num) >= 1) return String(Number(num));
    const k = normEid(eid || (a && a.eid));
    return k.length === 15 ? `${k.slice(0, 3)} ${k.slice(3)}` : '';
  }
  // Hver tegund: síðan í Fjárvís, haus skrárinnar (ef síðan krefst hans) og línurnar. rows() skilar { out: [{ id, d, line }], skip: { ástæða: fjöldi } }.
  const FJX = {
    fang: { title: 'Fang', page: 'Skrá fang', header: '', rows() {
      const out = [], skip = {}, no = r => { skip[r] = (skip[r] || 0) + 1; };
      // Nýjasta fang hverrar ær á yfirstandandi tímabili (ær sem gekk aftur: síðasta skráningin gildir)
      const season = curSeason(), last = new Map();
      for (const m of matings) {
        if (seasonOf(m.date) !== season) continue;
        const p = last.get(m.ewe);
        if (!p || m.date > p.date || (m.date === p.date && m.ts > p.ts)) last.set(m.ewe, m);
      }
      for (const m of last.values()) {
        const ram = numOf(m.ram);
        if (m.method === 'saeding') no('sæðing (fer á síðuna Skrá sæðingu)');
        else if (!isVal(m.ewe)) no('ær án Fjárvís-númers');
        else if (!isVal(ram)) no('hrútur án Fjárvís-númers');
        else out.push({ id: m.id, d: m.date, line: `${m.ewe};${ram};${dmy(m.date)}`, blank: `${m.ewe};${ram};` });
      }
      return { out, skip };
    } },
    atburdir: { title: 'Atburðir', page: 'Skrá atburð', header: 'gripur;atburdur;dagsetning;athugasemd', rows() {
      const out = [], skip = {}, no = r => { skip[r] = (skip[r] || 0) + 1; };
      for (const e of events) {
        if (e.type !== 'fjev') continue;
        // Gildið er „33 Slæmar klaufir“ eða „33 Slæmar klaufir – athugasemd“
        const m = String(e.value).match(/^(\d+)\s+(.*)$/), g = fjxGripur(e.num, e.eid), d = isoOf(e.ts);
        if (!m) no('atburður án númers');
        else if (!g) no('gripur án númers');
        else { const i = m[2].indexOf(' – '); out.push({ id: e.id, d, line: `${g};${m[1]};${dmy(d)};${fjxText(i < 0 ? '' : m[2].slice(i + 3))}` }); }
      }
      return { out, skip };
    } },
    thungi: { title: 'Þyngd', page: 'Skrá þunga', header: '', rows() {
      const out = [], skip = {}, no = r => { skip[r] = (skip[r] || 0) + 1; };
      for (const e of events) {
        if (e.type !== 'weight') continue;
        const kg = Number(String(e.value).replace(',', '.')), g = fjxGripur(e.num, e.eid), d = isoOf(e.ts);
        if (!(kg > 0)) no('þyngd er ekki tala');
        else if (!g) no('gripur án númers');
        else out.push({ id: e.id, d, line: `${g};${String(Math.round(kg * 10) / 10).replace('.', ',')};${dmy(d)}` });
      }
      return { out, skip };
    } },
    ormerki: { title: 'Örmerki lamba', page: 'Innlestur örmerkja (veldu Lömb)', header: '', rows() {
      const out = [], skip = {}, no = r => { skip[r] = (skip[r] || 0) + 1; };
      const y = String(new Date().getFullYear());   // lömb ársins; eldri lömb eru orðin gripir með valnúmer
      for (const b of births) {
        if (!b.date || b.date.slice(0, 4) !== y) continue;
        b.lambs.forEach((l, i) => {
          const k = normEid(l.eid), n = String(l.num || '').trim();
          if (!k) return;   // lamb án örmerkis: ekkert að lesa inn
          if (!/^\d{1,4}$/.test(n) || Number(n) < 1) no('lamb án lambanúmers');
          else if (k.length !== 15) no('örmerki er ekki 15 tölustafir');
          else out.push({ id: `${b.id}#${i + 1}#${k}`, d: b.date, line: `${Number(n)};${y};${k}` });
        });
      }
      return { out, skip };
    } },
  };
  const fjxParse = e => { try { return JSON.parse(e.value) || {}; } catch { return {}; } };
  function fjxState(kind) {
    const { out, skip } = FJX[kind].rows();
    const marks = events.filter(e => e.type === 'fjx' && e.num === 'fjx:' + kind).sort((a, b) => b.ts - a.ts);
    const done = new Set();
    for (const e of marks) for (const id of fjxParse(e).ids || []) done.add(id);
    const fresh = out.filter(r => !done.has(r.id)).sort((a, b) => a.d.localeCompare(b.d) || a.line.localeCompare(b.line));
    return { fresh, skip, marks, done: out.length - fresh.length };
  }
  const fjxPending = () => Object.keys(FJX).reduce((n, k) => n + fjxState(k).fresh.length, 0);
  // Fangdagar sem fara án dagsetningar í Fjárvís (t.d. dagurinn sem hrútar fóru í ærnar – fangdagurinn er þá óþekktur).
  // Geymt sem falinn atburður (fjx:fang-nodate) svo valið gildi í öllum tækjum; nýjasta valið gildir.
  const FJX_NODATE = 'fjx:fang-nodate', FJX_HEAD_FANG = 'ærnumer;hruturnumer;dagsetning';
  const fjxNoDate = () => { const e = events.reduce((p, x) => x.type === 'fjx' && x.num === FJX_NODATE && (!p || x.ts >= p.ts) ? x : p, null);   // jafn tími: sú síðari gildir
    return new Set(e ? fjxParse(e).dates || [] : []); };
  function fjarvisDialog() {
    const dlg = $('#dlg');
    $('#dlgTitle').textContent = 'Fjárvís-skrár';
    $('#dlgOk').textContent = 'Loka';
    const st = Object.fromEntries(Object.keys(FJX).map(k => [k, fjxState(k)]));
    const range = l => l[0].d === l[l.length - 1].d ? fmtIsDate(l[0].d) : `${fmtIsDate(l[0].d)} – ${fmtIsDate(l[l.length - 1].d)}`;
    const nLin = n => `${n} ${n === 1 ? 'lína' : 'línur'}`;
    $('#dlgBody').innerHTML = `
      <p class="lbl">Skrár á því sniði sem Fjárvís les inn. Sæktu skrána og hladdu henni upp í Fjárvís: <b>Skráning</b> → síðan sem er nefnd → <b>Lesa inn csv skrá</b>. Fjárvís yfirfer skrána og sýnir villur áður en nokkuð er skráð.</p>
      ${Object.entries(FJX).map(([k, def]) => {
        const s = st[k], n = s.fresh.length, last = s.marks[0], lp = last ? fjxParse(last) : null;
        const sk = Object.entries(s.skip).map(([r, c]) => `${c} × ${r}`).join(' · ');
        return `<div class="fjx" data-kind="${k}">
          <div class="hrow"><h3>${def.title}</h3><span class="cnt ${n ? 'warn' : 'none'}">${n ? `${n} ${n === 1 ? 'ný' : 'nýjar'}` : 'ekkert nýtt'}</span></div>
          <div class="lbl">Í Fjárvís: ${esc(def.page)}${n ? ' · ' + esc(range(s.fresh)) : ''}${s.done ? ` · ${s.done} þegar ${s.done === 1 ? 'farin' : 'farnar'}` : ''}</div>
          ${sk ? `<div class="lbl">Ekki með: ${esc(sk)}</div>` : ''}
          ${k === 'fang' && n ? (nd => `<div class="fjxnd"><div class="lbl">Dagsetning tóm í skránni (fangdagur óþekktur):</div>${[...new Set(s.fresh.map(r => r.d))].map(d =>
            `<label><input type="checkbox" data-nd="${esc(d)}"${nd.has(d) ? ' checked' : ''}> ${esc(fmtIsDate(d))} <span class="lbl">(${s.fresh.filter(r => r.d === d).length})</span></label>`).join('')}</div>`)(fjxNoDate()) : ''}
          ${n ? `<div class="fjxbtns"><button type="button" data-fjx="save">Sækja skrá</button><button type="button" class="secondary" data-fjx="mark">Þegar í Fjárvís</button></div>` : ''}
          ${last ? `<div class="lbl">Síðast ${lp.file ? 'sótt' : 'merkt'} ${esc(fmtDT(last.ts))} · ${lp.file ? nLin(Number(lp.n) || 0) : `${Number(lp.n) || 0} ${Number(lp.n) === 1 ? 'skráning' : 'skráningar'}`} <button type="button" class="linkbtn" data-fjx="undo">Afturkalla</button></div>` : ''}
        </div>`; }).join('')}`;
    const mark = (k, rows, file) => ops.addEvent({ num: 'fjx:' + k, eid: '' }, 'fjx', JSON.stringify({ n: rows.length, file, ids: rows.map(r => r.id) }));
    $('#dlgBody').querySelectorAll('[data-nd]').forEach(c => c.addEventListener('change', () => {
      const nd = fjxNoDate(); if (c.checked) nd.add(c.dataset.nd); else nd.delete(c.dataset.nd);
      ops.addEvent({ num: FJX_NODATE, eid: '' }, 'fjx', JSON.stringify({ dates: [...nd].sort() }));
    }));
    $('#dlgBody').querySelectorAll('[data-fjx]').forEach(b => b.addEventListener('click', async () => {
      const k = b.closest('.fjx').dataset.kind, def = FJX[k], s = st[k], n = s.fresh.length;
      if (b.dataset.fjx === 'save') {
        const name = `fjarvis_${k}_${isoToday()}.csv`;
        const nd = k === 'fang' ? fjxNoDate() : new Set();
        const body = s.fresh.map(r => r.blank && nd.has(r.d) ? r.blank : r.line);
        // Fjárvís: „Sé ekki skráð dagsetning þarf skráin að hafa haus“ (hausinn er eins og í „Sækja skrá með haus“)
        const header = def.header || (body.some((l, i) => l !== s.fresh[i].line) ? FJX_HEAD_FANG : '');
        const lines = (header ? [header] : []).concat(body);
        // Án BOM og án auðrar línu í lokin: Fjárvís les fyrstu línuna sem haus eða fyrsta grip og hafnar allri skránni við eina villu.
        if (!(await saveFile(name, new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })))) return;
        mark(k, s.fresh, name); toast(`Skrá vistuð: ${name} (${nLin(n)})`);
      } else if (b.dataset.fjx === 'mark') {
        if (!confirm(`Merkja ${n} ${n === 1 ? 'skráningu' : 'skráningar'} sem þegar ${n === 1 ? 'skráða' : 'skráðar'} í Fjárvís?\n\n${n === 1 ? 'Hún kemur' : 'Þær koma'} þá ekki í næstu skrá.`)) return;
        mark(k, s.fresh, '');
      } else {
        if (!confirm('Afturkalla síðustu merkingu?\n\nSkráningarnar í henni koma þá aftur í næstu skrá.')) return;
        ops.delEvent(s.marks[0].id);
      }
      refreshUi(true); fjarvisDialog();
    }));
    dlg.onclose = null; dlg.returnValue = '';
    if (!dlg.open) dlg.showModal();
  }

  async function openInFjarvis(a) {
    if (!a.fid) return;
    const p = fjPending(a);
    const txt = p.length ? (p.find(x => x[0] === 'Nafn') || p[0])[1] : '';
    const url = `https://fjarvis.is/theanimal/${encodeURIComponent(a.fid)}`;
    // Afritun fyrst (á meðan ýtingin er „virk“), svo opnun
    const cp = txt && txt !== '(nafnlaus)' && navigator.clipboard ? navigator.clipboard.writeText(txt).then(() => true, () => false) : Promise.resolve(false);
    // iPhone/iPad: opna í Safari (x-safari-https://) svo Forysta haldist óhreyfð í Bluefy – „◀ Bluefy“ efst í horninu fer til baka.
    // Opnað strax við ýtinguna (iOS krefst þess). Ef iOS styður það ekki og síðan helst sýnileg → venjulegur nýr flipi.
    const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    let w = null;
    if (iOS) {
      let left = false; const onHide = () => { if (document.hidden) left = true; };
      document.addEventListener('visibilitychange', onHide);
      location.href = 'x-safari-' + url;
      setTimeout(() => {
        document.removeEventListener('visibilitychange', onHide);
        if (!left) { const w2 = window.open(url, '_blank'); if (!w2) location.href = url; }
      }, 1500);
    } else {
      w = window.open(url, '_blank');
      if (w) { try { w.opener = null; } catch { /* */ } }
    }
    const copied = await cp;
    const msg = copied ? `„${txt}“ afritað – límdu það í Fjárvís. ` : txt && txt !== '(nafnlaus)' ? `Skráðu í Fjárvís: ${txt}. ` : '';
    if (iOS) toast(msg + 'Fjárvís opnast í Safari – ýttu á „◀ Bluefy“ efst til vinstri til að koma aftur.');
    else toast(w ? msg + 'Fjárvís opnaðist í nýjum flipa – lokaðu honum til að koma aftur.' : 'Vafrinn lokaði á nýjan flipa – leyfðu sprettiglugga fyrir síðuna');
  }

  async function action(act, aopt = {}) {
    const a = current; if (!a) return;
    if (act === 'fjopen') return openInFjarvis(a);
    if (act === 'fjdone') {
      const p = fjPending(a); if (!p.length) return;
      const F = { Nafn: 'nafn', Litur: 'litur', Horn: 'horn', Örmerki: 'eid' };
      ops.confirmFj(a, p.map(([k]) => F[k]));
      toast(`Staðfest: ${p.map(([k, v]) => `${k.toLowerCase()} ${v}`).join(', ')} er skráð í Fjárvís`);
      return show(a, { quiet: true });
    }
    if (act === 'name') return editName(a);
    if (act === 'eid') return editEid(a);
    if (act === 'alert') return editAlerts(a);
    if (act === 'tree') return openPedigree(a);
    if (act === 'traits') return editTraits(a);
    if (act === 'birth') return lambDlg.open(a);
    if (act === 'fang') return registerMating(a);
    if (act === 'fangfix') { const lm = lastMating(a.num); return lm ? registerMating(a, lm) : undefined; }
    if (act === 'groupadd') { if (group && !inGroup(a.num)) groupLast = { num: a.num, id: groupAdd(a) }; return show(a, { quiet: true }); }
    if (act === 'groupundo') { if (groupLast && groupLast.num === a.num && groupLast.id) { ops.delMating(groupLast.id); groupLast = null; toast('Tekin úr hópnum'); } return show(a, { quiet: true }); }
    if (act === 'fjev') return registerFjEvent(a);
    if (act === 'fetus') {
      const lf = lastFetus(a.num);
      const v = await dialog(`Fósturtalning – ${label(a)}`, `<div class="chips fetuschips">${[0, 1, 2, 3, 4].map(n => `<button type="button" data-v="${n}" class="${lf && lf.value === String(n) ? 'on' : ''}">${n === 0 ? 'Geld' : n}</button>`).join('')}</div><input name="v" type="hidden" value="${lf ? esc(lf.value) : ''}">`, true);
      if (v == null || v === '') return;
      ops.addEvent(a, 'fetus', v);
      show(a, { quiet: true });
      return;
    }
    if (act === 'cull') {
      const lc = lastCull(a.num);
      const cur = lc ? cullReason(lc.value) : (aopt.suggest || '');
      const p = dialog(`Förgun – ${label(a)}`, `<div class="lbl">Ástæða förgunar (sami listi og í Fjárvís)</div>
        <div class="chips cullchips">${CULL_REASONS.map(r => `<button type="button" data-v="${esc(r)}" class="${cur === r ? 'on' : ''}">${esc(r)}</button>`).join('')}</div>
        <input name="v" type="hidden" value="${esc(cur)}">
        <label class="fl">Nánar (valfrjálst)<input name="note" placeholder="t.d. tannlaus, júgurgalli" value="${esc(lc ? cullNote(lc.value) : '')}"></label>
        ${lc ? '<button type="button" class="secondary" id="cullUndo">Hætta við förgun</button>' : ''}`, true);
      on('#cullUndo', 'click', () => { $('#dlgBody [name=v]').value = '__undo'; $('#dlg').close('ok'); });
      const v = await p;
      const note = ($('#dlgBody [name=note]') || {}).value || '';
      if (v === '__undo') { if (lc) ops.delEvent(lc.id); show(a, { quiet: true }); return; }
      if (v == null || v === '') return;
      if (lc) ops.delEvent(lc.id); // ein ástæða í gildi á hverjum grip
      ops.addEvent(a, 'cull', note.trim() ? `${v} – ${note.trim()}` : v);
      show(a, { quiet: true });
      return;
    }
    let body = '';
    if (act === 'weight') body = `<input name="v" type="number" inputmode="decimal" step="0.1" min="0" placeholder="kg" required>`;
    if (act === 'score') body = `<div class="chips">${['1', '1,5', '2', '2,5', '3', '3,5', '4', '4,5', '5'].map(s => `<button type="button" data-v="${s}">${s}</button>`).join('')}</div><input name="v" type="hidden">`;
    if (act === 'med') body = `<input name="v" placeholder="Lyf og skammtur" required>`;
    if (act === 'note') body = `<textarea name="v" rows="3" placeholder="Athugasemd" required></textarea>`;
    const v = await dialog(`${typeLabel(act)} – ${label(a)}`, body, act === 'score');
    if (v == null || v === '') return;
    ops.addEvent(a, act, v);
    show(a, { quiet: true });
  }

  async function editAlerts(a) {
    const presets = ALERT_PRESETS;
    const cur = new Set(alerts[a.num] || []);
    const custom = [...cur].filter(t => !presets.includes(t));
    const body = `<div class="chips">${presets.map(p => `<button type="button" class="${cur.has(p) ? 'on' : ''}" data-t="${esc(p)}">${esc(p)}</button>`).join('')}</div>
      <input name="custom" placeholder="Annað (skildu að með kommu)" value="${esc(custom.join(', '))}">`;
    const res = await dialog(`Viðvaranir – ${label(a)}`, body, 'toggle');
    if (res == null) return;
    ops.setAlerts(a.num, [...res.on, ...res.custom.split(',').map(s => s.trim()).filter(Boolean)]);
    show(a, { quiet: true });
  }

  function dialog(title, bodyHtml, mode) {
    return new Promise(resolve => {
      const dlg = $('#dlg');
      $('#dlgTitle').textContent = title;
      $('#dlgOk').textContent = mode === 'login' ? 'Skrá inn' : 'Vista';
      $('#dlgBody').innerHTML = bodyHtml;
      const body = $('#dlgBody');
      if (mode === true) { // holdastig: velja einn hnapp
        body.querySelectorAll('[data-v]').forEach(b => b.addEventListener('click', () => {
          body.querySelectorAll('[data-v]').forEach(x => x.classList.toggle('on', x === b));
          body.querySelector('[name=v]').value = b.dataset.v;
        }));
      }
      if (mode === 'toggle') body.querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => b.classList.toggle('on')));
      // Niðurstaðan er lesin um leið og ýtt er á Vista/Hætta við (submit) – ekki bara þegar vafrinn sendir „close“,
      // sem sumir vafrar senda seint eða alls ekki ef síðan er í bakgrunni. onclose grípur Esc og lokun úr kóða.
      let done = false;
      const finish = rv => {
        if (done) return; done = true;
        if (rv !== 'ok') return resolve(null);
        if (mode === 'toggle') return resolve({ on: [...body.querySelectorAll('[data-t].on')].map(b => b.dataset.t), custom: body.querySelector('[name=custom]').value });
        if (mode === 'login') return resolve({ email: body.querySelector('[name=email]').value.trim(), pw: body.querySelector('[name=pw]').value });
        resolve(body.querySelector('[name=v]').value.trim());
      };
      $('#dlgForm').onsubmit = e => finish(e.submitter ? e.submitter.value : dlg.returnValue);
      dlg.onclose = () => { if (!dlg.open) finish(dlg.returnValue); };   // síðbúið „close“ frá fyrri glugga er hunsað ef glugginn er opinn aftur
      dlg.returnValue = '';
      dlg.showModal();
      const f = body.querySelector('input:not([type=hidden]), textarea'); if (f) f.focus();
    });
  }

  // ---------- Fengitími: erfðir, skyldleiki, fang ----------
  const GESTATION = 143; // meðalmeðganga í dögum
  const addDays = (iso, d) => { const t = new Date(iso + 'T12:00'); t.setDate(t.getDate() + d); return `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}`; };
  const daysSince = iso => Math.round((Date.now() - new Date(iso + 'T12:00')) / 864e5);
  const numOf = s => String(s || '').trim().split(' ')[0];
  const ALLELE_ORDER = 'RTNCH-?';
  const sortGeno = (a, b) => [a, b].sort((x, y) => ALLELE_ORDER.indexOf(x) - ALLELE_ORDER.indexOf(y)).join('');

  // Líkleg arfgerð lamba: hvort foreldri gefur aðra samsætuna sína með 50% líkum.
  function offspring(eweGeno, ramGeno) {
    const e = (eweGeno || '??').padEnd(2, '?').slice(0, 2).split(''), r = (ramGeno || '??').padEnd(2, '?').slice(0, 2).split('');
    const out = {};
    for (const x of e) for (const y of r) { const g = sortGeno(x, y); out[g] = (out[g] || 0) + 25; }
    const list = Object.entries(out).sort((a, b) => b[1] - a[1]);
    const pR = list.filter(([g]) => g.includes('R')).reduce((s, [, p]) => s + p, 0);
    const pRR = out.RR || 0;
    const pT = list.filter(([g]) => !g.includes('R') && g.includes('T')).reduce((s, [, p]) => s + p, 0);
    const unknown = list.filter(([g]) => g.includes('?')).reduce((s, [, p]) => s + p, 0);
    return { list, pR, pRR, pT, unknown, score: pR + pRR * 0.5 + pT * 0.3 };
  }
  const offspringText = o => o.list.map(([g, p]) => `${g} ${p}%`).join(' · ');

  // Skyldleiki út frá föður/móður í Fjárvís.
  function kinship(ewe, ramNum) {
    const ram = byNum.get(ramNum); if (!ram) return [];
    const w = [];
    const eS = numOf(ewe.sire), eD = numOf(ewe.dam), rS = numOf(ram.sire), rD = numOf(ram.dam);
    if (eS && eS === ram.num) w.push('Hrúturinn er faðir ærinnar');
    if (rD && rD === ewe.num) w.push('Ærin er móðir hrútsins');
    if (eS && rS && eS === rS && eD && rD && eD === rD) w.push('Alsystkin');
    else {
      if (eS && rS && eS === rS) w.push(`Hálfsystkin – sami faðir (${ewe.sire})`);
      if (eD && rD && eD === rD) w.push(`Hálfsystkin – sama móðir (${ewe.dam})`);
    }
    const eSire = byNum.get(eS), rSire = byNum.get(rS);
    if (eSire && eSire.num !== ram.num && rS && numOf(eSire.sire) === rS) w.push('Hrúturinn er hálfbróðir föður ærinnar');
    if (rSire && eS && eS !== rS && numOf(rSire.sire) === eS) w.push('Faðir ærinnar er afi hrútsins');
    return w;
  }

  // Skyldleikarækt (Wright): F lambs = skyldleiki (coancestry) ærinnar og hrútsins, reiknað endurkvæmt yfir allt ættartréð.
  // Ættir úr gripum appsins (Fjárvís-ættartré) og, þar sem foreldra vantar, úr kynbótamatsskrá hrúta (fadir/modir).
  // Valnúmer endurtaka sig milli búa: foreldri úr hrútaskránni sem passar ekki við nafn gripar hjá okkur fær sérstakan lykil.
  const refKey = ref => { const n = numOf(ref); if (!n) return null; const nm = String(ref).trim().split(' ').slice(1).join(' ');
    const a = byNum.get(n); if (!a) return 'x:' + String(ref).trim();
    // Nafn getur verið breytt í appinu – berum líka saman við nafnið í Fjárvís (kynbótamatsfærsla gripsins)
    const fj = (((a.fid && BL.byId.get(Number(a.fid))) || {}).gripur || '').split(' ').slice(1).join(' ');
    return !nm || !a.name || a.name === nm || fj === nm ? n : 'x:' + String(ref).trim(); };
  function pedParents(key) {
    if (key.startsWith('x:')) {
      const ref = key.slice(2), l = BL.rams.get(numOf(ref)) || [];
      const r = l.find(x => x.gripur === ref); return r ? [refKey(r.fadir), refKey(r.modir)] : [null, null];
    }
    const a = byNum.get(key); if (!a) return [null, null];
    let s = numOf(a.sire) || null, d = numOf(a.dam) || null;
    if (!s || !d) { const b = blupOf(a); if (b) { if (!s && b.fadir) s = refKey(b.fadir); if (!d && b.modir) d = refKey(b.modir); } }
    return [s, d];
  }
  function makeKin() {
    const P = new Map(), G = new Map(), C = new Map();
    const par = k => { if (!P.has(k)) P.set(k, pedParents(k)); return P.get(k); };
    const onPath = new Set();
    const gen = k => { if (!k) return 0; if (G.has(k)) return G.get(k); if (onPath.has(k)) return 0; onPath.add(k);
      const [s, d] = par(k); const g = 1 + Math.max(gen(s), gen(d)); onPath.delete(k); G.set(k, g); return g; };
    const F = k => { const [s, d] = par(k); return s && d ? f(s, d, 0) : 0; };
    function f(x, y, depth) {
      if (!x || !y || depth > 40) return 0;
      if (x === y) return (1 + F(x)) / 2;
      const key = x < y ? x + '|' + y : y + '|' + x;
      if (C.has(key)) return C.get(key);
      if (gen(x) < gen(y)) [x, y] = [y, x];       // brjóta upp yngri gripinn (forfaðir hefur alltaf lægri kynslóðatölu)
      const [s, d] = par(x);
      const v = (f(s, y, depth + 1) + f(d, y, depth + 1)) / 2;
      C.set(key, v); return v;
    }
    return { lambF: (ewe, ram) => f(ewe.num, ram.num, 0), F: a => F(a.num) };
  }
  const fCls = F => F >= 0.0625 ? 'bad' : F >= 0.03125 ? 'warn' : F >= 0.01 ? 'mid' : 'ok';
  const fTxt = F => F <= 0 ? '0%' : F < 0.0005 ? '<0,1%' : (F * 100).toFixed(F < 0.1 ? 1 : 0).replace('.', ',') + '%';

  const METHODS = { natturulegt: 'Náttúrulegt', saeding: 'Sæðing', hopur: 'Hópfang' };

  // Dagsetning með einu ýti: Í dag / Í gær / Fyrradag / Annar dagur (dagatal aðeins ef þarf).
  const isoMinus = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
  const MON = ['jan', 'feb', 'mar', 'apr', 'maí', 'jún', 'júl', 'ágú', 'sep', 'okt', 'nóv', 'des'];
  const shortDate = iso => { const [y, m, d] = String(iso).split('-'); return d ? `${+d}. ${MON[+m - 1]}` : iso; };
  const CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
  function dateChipsHtml(value) {
    const quick = [[0, 'Í dag'], [1, 'Í gær'], [2, 'Fyrradag']];
    const isQuick = quick.some(([n]) => isoMinus(n) === value);
    return `<div class="field"><div class="fl">Dagsetning</div>
      <div class="segctl datechips">${quick.map(([n, t]) => `<button type="button" data-d="${isoMinus(n)}" class="${isoMinus(n) === value ? 'on' : ''}">${t}</button>`).join('')}
        <label class="otherdate${isQuick ? '' : ' on'}">${CAL}<span>${isQuick ? 'Annað' : esc(shortDate(value))}</span><input type="date" name="dateother" max="${isoToday()}" value="${esc(value)}" aria-label="Velja annan dag"></label></div>
      <input type="hidden" name="date" value="${esc(value)}"></div>`;
  }
  function wireDateChips(root, onChange) {
    const hidden = root.querySelector('[name=date]'), other = root.querySelector('[name=dateother]');
    const set = (v, src) => {
      hidden.value = v;
      root.querySelectorAll('.datechips [data-d]').forEach(b => b.classList.toggle('on', b.dataset.d === v && src !== 'other'));
      const lab = root.querySelector('.otherdate'); lab.classList.toggle('on', src === 'other');
      lab.querySelector('span').textContent = src === 'other' ? shortDate(v) : 'Annað';
      if (onChange) onChange(v);
    };
    root.querySelectorAll('.datechips [data-d]').forEach(b => b.addEventListener('click', () => set(b.dataset.d, 'quick')));
    other.addEventListener('change', () => { if (other.value) set(other.value, 'other'); });
  }
  // Nýjasta fang ærinnar á tímabilinu (sjálfgefið: yfirstandandi tímabil – fang síðasta árs telst ekki)
  const lastMating = (num, season = curSeason()) => matings.filter(m => m.ewe === num && seasonOf(m.date) === season).sort((a, b) => (b.date + b.ts).localeCompare(a.date + a.ts))[0];
  const ramLabel = r => { const a = byNum.get(numOf(r)); return a ? label(a) : r; };

  // Hornalag hrúts á búinu ("4 Hyrnd", "1 Kollótt" …) í sama flokk og síurnar á sæðingarhrútum nota
  const hornGrp = h => /hyrn/i.test(h || '') ? 'Hyrndur' : /koll|hnýfl/i.test(h || '') ? 'Kollóttur' : 'Óskráð';
  const filterLabel = g => ({ Allir: 'Allir', Hyrndur: 'Hyrndir', Kollóttur: 'Kollóttir', Feldhrútur: 'Feld', Forystuhrútur: 'Forystu', Óskráð: 'Horn óskráð' })[g] || g;
  const filterChips = groups => `<div class="chips aifilter">${['Allir', ...groups].map((g, i) => `<button type="button" data-f="${g}" class="${i ? '' : 'on'}">${filterLabel(g)}</button>`).join('')}</div>`;

  const fangDlg = (() => {
    let scanFn = null;   // sett meðan glugginn er opinn: hrútur sem er skannaður með stafnum er valinn í listanum
    // Hver hrútur er þétt lína (nafn, arfgerð og lykiltölur); nánari upplýsingar og mynd (.ramx) sjást aðeins á þeim sem er valinn.
    const ramBtn = ({ r, o, k, F, rb, ex, sc, match }) => `
          <button type="button" class="ramopt${k.length || F >= 0.0625 ? ' kin' : ''}${match ? ' match' : ''}" data-ram="${esc(r.num)}" data-grp="${esc(r.status === 'Sæðingarhrútur' ? r.horns || '' : hornGrp(r.horns))}"
            data-s-best="${sc}" data-s-rida="${o.score * 1000 + (ex ?? 0)}" data-s-blup="${ex ?? -1}" data-s-f="${-F}">
            <span class="ramhead"><strong>${match ? '<span class="heart" title="KindEr: besta val fyrir þessa á" aria-label="Besta val">♥</span>' : ''}${esc(label(r))}</strong><span class="ramtags">
              ${ex != null ? `<span class="kpi ${blCls(ex)}" title="Vænt kynbótamat lambs = meðaltal ærinnar og hrútsins"><small>Lamb</small><b>${fmtB(ex)}</b></span>` : ''}
              <span class="gchip ${genoInfo(r.geno).cls}">${esc(r.geno || '–')}</span></span></span>
            <span class="ramkpi">
              ${rb && rb.heild != null ? `<span class="kpi ${blCls(rb.heild)}" title="Kynbótamat hrútsins (heildareinkunn)"><small>Hrútur</small><b>${fmtB(rb.heild)}</b></span>` : '<span class="kpi"><small>Hrútur</small><b>–</b></span>'}
              <span class="kpi f-${fCls(F)}" title="Skyldleikarækt lambsins (Wright)"><small>Skyldl.</small><b>${fTxt(F)}</b></span>
              ${o.pR ? `<span class="kpi ${o.pR >= 100 ? 'b3' : o.pR >= 50 ? 'b2' : 'b1'}" title="Hlutfall lamba sem fá ARR"><small>ARR</small><b>${o.pR}%</b></span>` : ''}
            </span>
            ${k.map(t => `<span class="kinwarn">⚠ ${esc(t)}</span>`).join('')}
            ${r.flagErr ? `<span class="kinwarn flagwarn">⚠ Fjárvís: ${esc(r.flagErr)} – arfgerð hrútsins er óviss</span>` : ''}
            <span class="ramx">
              <span class="ramimg" data-ph="${esc(photoKey(r))}" hidden></span>
              ${r.status === 'Sæðingarhrútur' ? `<span class="sub">${esc(r.horns || '')} · ${esc(r.note || '')}</span>` : ''}
              ${rb && (rb.frjosemi != null || rb.gerd != null) ? `<span class="sub">Hrútur: frjósemi ${fmtB(rb.frjosemi)} · mjólk ${fmtB(rb.mjolk)} · gerð ${fmtB(rb.gerd)} · ómvöðvi ${fmtB(rb.omvodvi)} · fita ${fmtB(rb.fita)}</span>` : ''}
              <span class="sub">Lömb: ${esc(offspringText(o))}</span>
              ${(os => os.tot ? `<span class="sub offs">Afkvæmi á búinu: ${os.tot} lömb · dauði ${pct1(os.deadPct)}${os.kg != null ? ` · ${kgTxt(os.kg)} kg · ${gerdTxt(os.gerd)}` : ''}</span>` : '')(offspringStats(r.num, 'fadir'))}
              <span class="sub">${o.pR ? `<b>${o.pR}%</b> fá ARR${o.pRR ? ` · ${o.pRR}% RR` : ''}` : 'Ekkert lamb fær ARR'}${o.unknown ? ` · ${o.unknown}% óvíst` : ''}</span>
            </span>
          </button>`;
    // Besta val = vænt kynbótamat lambs + riðuvernd − skyldleikarækt. Mjög skyldir hrútar (F ≥ 12,5% eða bein skyldleikatengsl) neðst.
    const rank = (list, ewe, kin) => { const eb = blupOf(ewe); const eH = eb && eb.heild != null ? eb.heild : null;
      return list.map(r => { const o = offspring(ewe.geno, r.geno), k = kinship(ewe, r.num), F = kin.lambF(ewe, r);
        const rb = blupOf(r) || ramBlup(r.num, r); const rH = rb && rb.heild != null ? rb.heild : null;
        const ex = rH != null ? (eH != null ? (eH + rH) / 2 : rH) : null;
        const sc = Math.round(((ex ?? 95) + o.pR / 10 + o.pRR / 20 + o.pT / 30 - F * 100 - (k.length || F >= 0.125 ? 1000 : 0)) * 10) / 10;
        return { r, o, k, F, rb, ex: eH != null ? ex : null, sc }; })
      .sort((a, b) => b.sc - a.sc)
      // KindEr: hjarta við besta valið í listanum – þó ekki ef jafnvel sá efsti er of skyldur ánni
      // HRUTUR_FLAG_VILLA: hrútur sem Fjárvís merkir með villu í arfgerðargreiningu fær ekki hjartað (riðumatið byggir á arfgerðinni)
      .map((x, i, arr) => ({ ...x, match: i === arr.findIndex(y => !y.r.flagErr) && !x.k.length && x.F < 0.125 })); };
    // edit = fangskráning sem á að leiðrétta (þá kemur vistun í stað hennar og hægt er að eyða henni); annars ný skráning
    async function open(ewe, edit = null) {
      const kin = makeKin();
      const rams = rank(live.filter(a => a.sex === 'Hrútur'), ewe, kin);
      const ai = rank(aiAnimals, ewe, kin);
      const eb = blupOf(ewe), eweF = kin.F(ewe);
      const prev = edit ? null : lastMating(ewe.num);
      // Afurðir ærinnar: sláturlömb, líflömb og dauð lömb – borið saman við meðalfallþunga hjarðar sömu ár
      const es = offspringStats(ewe.num, 'modir');
      const esYears = [...new Set(es.sl.map(s => s.ar))].sort((x, y) => y - x);
      const herdKg = esYears.length ? avgOf(slaughter.filter(s => s.tegund === 'lamb' && s.kg != null && esYears.includes(s.ar)), 'kg') : null;
      const lastSl = esYears.length ? es.sl.filter(s => s.ar === esYears[0] && s.kg != null) : [];
      const eweProd = es.tot ? `<div class="eweprod">
          <div class="hrow"><strong>Afurðir hennar</strong>${es.kg != null && herdKg != null ? `<span class="cnt ${es.kg >= herdKg ? 'ok' : 'warn'}">${es.kg >= herdKg ? '+' : ''}${kgTxt(es.kg - herdKg)} kg miðað við hjörð</span>` : ''}</div>
          <div class="sub">${es.sl.length} sláturlömb${es.kg != null ? ` · ${kgTxt(es.kg)} kg meðalfallþ. · gerð ${gerdTxt(es.gerd)}` : ''} · ${es.kept.length} líflömb · ${es.dead.length} dauð</div>
          ${lastSl.length ? `<div class="sub">Haustið ${esYears[0]}: ${lastSl.length} ${lastSl.length === 1 ? 'lamb' : 'lömb'}, samtals ${kgTxt(lastSl.reduce((t, s) => t + s.kg, 0))} kg · gerð ${gerdTxt(avgOf(lastSl, 'gerd'))}</div>` : ''}
        </div>` : '';
      const body = `
        ${ewe.flagErr ? `<div class="notice warn"><strong>⚠ Viðvörun í Fjárvís:</strong> ${esc(ewe.flagErr)}<div class="sub">Arfgerð ærinnar er óviss, svo riðuspá lambanna (ARR) getur verið röng.</div></div>` : ''}
        ${eweProd}
        ${edit ? `<div class="notice">Leiðrétting á fangi ${esc(fmtIsDate(edit.date))}${edit.ram ? ' – ' + esc(ramLabel(edit.ram)) : ''}. Það sem þú vistar kemur í stað þeirrar skráningar.</div>` : ''}
        ${prev ? `<div class="notice">Síðasta fang: ${esc(fmtIsDate(prev.date))} – ${esc(ramLabel(prev.ram))}. Ný skráning merkir að hún hafi gengið aftur.</div>` : ''}
        ${dateChipsHtml(edit ? edit.date : isoToday())}
        <div class="field"><div class="fl">Aðferð</div>
        <div class="segctl methodchips">${Object.entries(METHODS).map(([k, v]) => `<button type="button" data-m="${k}">${v}</button>`).join('')}</div>
        <input type="hidden" name="method" value="natturulegt"></div>
        <div class="field"><div class="fl ramhdr"><span id="ramSrcName">Hrútar á búinu</span><small>${eb && eb.heild != null ? `Ærin: kynbótamat ${fmtB(eb.heild)}` : 'Ærin: ekkert kynbótamat'}${eweF ? ` · skyldleikarækt ${fTxt(eweF)}` : ''}</small></div>
        <div class="segctl ramsort">${[['best', 'KindEr <span class="heart">♥</span>'], ['blup', 'Kynbótamat'], ['rida', 'Riða'], ['f', 'Minnst skyld']].map(([k, t], i) => `<button type="button" data-sort="${k}" class="${i ? '' : 'on'}">${t}</button>`).join('')}</div>
        <p class="scanmsg" id="fangScan" aria-live="polite">${btOn() ? 'Stafurinn er tengdur – skannaðu hrútinn til að velja hann.' : ''}</p>
        <div class="ramlist" data-list="own">${(g => g.length > 1 ? filterChips(g) : '')(['Hyrndur', 'Kollóttur', 'Óskráð'].filter(g => rams.some(x => hornGrp(x.r.horns) === g)))}${rams.map(ramBtn).join('') || '<p class="hint">Engir hrútar á lífi í gögnunum.</p>'}</div>
        ${ai.length ? `<div class="ramlist" data-list="ai" hidden>
          ${filterChips(['Hyrndur', 'Kollóttur', 'Feldhrútur', 'Forystuhrútur'])}
          ${ai.map(ramBtn).join('')}</div>` : ''}</div>
        <label class="fl">Annar hrútur (ekki á lista)<input name="ramfree" placeholder="Nafn eða númer"></label>
        <label class="fl">Athugasemd<input name="note" placeholder="Valfrjálst" value="${esc(edit ? edit.note || '' : '')}"></label>
        ${edit ? '<button type="button" class="secondary dangerbtn" id="fangDel">Eyða þessari fangskráningu</button>' : ''}
        <p class="err" id="fangErr"></p>`;
      const dlg = $('#dlg');
      $('#dlgTitle').textContent = `${edit ? 'Leiðrétta fang' : 'Fang'} – ${label(ewe)}`;
      $('#dlgOk').textContent = edit ? 'Vista' : 'Vista fang';
      $('#dlgBody').innerHTML = body;
      fillThumbs($('#dlgBody'));
      let chosen = '';
      const choose = b => {   // velja hrút: línan opnast með nánari upplýsingum og er höfð í sjónmáli
        chosen = b.dataset.ram; dlg.querySelector('[name=ramfree]').value = '';
        dlg.querySelectorAll('.ramopt').forEach(x => x.classList.toggle('on', x === b));
        setTimeout(() => b.scrollIntoView({ block: 'nearest' }), 0);
      };
      dlg.querySelectorAll('.ramopt').forEach(b => b.addEventListener('click', () => choose(b)));
      dlg.querySelector('[name=ramfree]').addEventListener('input', () => { chosen = ''; dlg.querySelectorAll('.ramopt').forEach(x => x.classList.remove('on')); });
      const showSrc = src => {
        dlg.querySelector('#ramSrcName').textContent = src === 'ai' ? `Sæðingarhrútar (${ai.length})` : `Hrútar á búinu (${rams.length})`;
        dlg.querySelectorAll('.ramlist').forEach(x => { x.hidden = x.dataset.list !== src; });
      };
      // Síurnar virka á hvorn lista fyrir sig (hrútar á búinu / sæðingarhrútar)
      dlg.querySelectorAll('.aifilter [data-f]').forEach(b => b.addEventListener('click', () => {
        const listEl = b.closest('.ramlist');
        listEl.querySelectorAll('.aifilter [data-f]').forEach(x => x.classList.toggle('on', x === b));
        listEl.querySelectorAll('.ramopt').forEach(x => { x.hidden = b.dataset.f !== 'Allir' && x.dataset.grp !== b.dataset.f; });
      }));
      dlg.querySelectorAll('.ramsort [data-sort]').forEach(b => b.addEventListener('click', () => {
        dlg.querySelectorAll('.ramsort [data-sort]').forEach(x => x.classList.toggle('on', x === b));
        const key = 's' + b.dataset.sort.charAt(0).toUpperCase() + b.dataset.sort.slice(1);
        dlg.querySelectorAll('.ramlist').forEach(listEl => [...listEl.querySelectorAll('.ramopt')]
          .sort((p, q) => Number(q.dataset[key]) - Number(p.dataset[key])).forEach(x => listEl.appendChild(x)));
      }));
      wireDateChips(dlg);
      const methodIn = dlg.querySelector('[name=method]');
      const setMethod = k => {
        methodIn.value = k;
        dlg.querySelectorAll('.methodchips [data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === k));
        if (k === 'saeding' && ai.length) showSrc('ai'); else showSrc('own');
      };
      dlg.querySelectorAll('.methodchips [data-m]').forEach(b => b.addEventListener('click', () => setMethod(b.dataset.m)));
      setMethod(edit ? edit.method || 'natturulegt' : prev && prev.method ? prev.method : 'natturulegt');
      // Skönnun meðan glugginn er opinn velur hrútinn (í stað þess að skipta um spjald á bak við gluggann)
      const scanMsg = (txt, ok) => { const el = dlg.querySelector('#fangScan'); el.textContent = txt; el.className = 'scanmsg ' + (ok ? 'ok' : 'bad'); el.scrollIntoView({ block: 'nearest' }); };
      scanFn = raw => {
        const a = byEid.get(normEid(raw));
        if (!a) { warnSignal(); return scanMsg(`Skannað merki er ekki í gögnunum (${raw.trim()}).`); }
        if (a.num === ewe.num) return scanMsg('Þetta er ærin sjálf – skannaðu hrútinn til að velja hann.');
        const b = [...dlg.querySelectorAll('[data-list=own] .ramopt')].find(x => x.dataset.ram === a.num);
        if (!b) { warnSignal(); return scanMsg(`Skannað: ${label(a)} – ekki hrútur á listanum. Lokaðu glugganum til að skoða annan grip.`); }
        if (methodIn.value === 'saeding') setMethod('natturulegt');   // skannaður hrútur á búinu = ekki sæðing
        if (b.hidden) { const all = dlg.querySelector('[data-list=own] .aifilter [data-f=Allir]'); if (all) all.click(); }   // sía faldi hann
        choose(b); b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse');
        scanMsg(`✓ ${label(a)} valinn með skönnun`, true);
      };
      if (edit && edit.ram) {   // leiðrétting: hrúturinn sem var skráður er valinn fyrir fram
        const btn = [...dlg.querySelectorAll('.ramlist:not([hidden]) .ramopt'), ...dlg.querySelectorAll('.ramopt')].find(x => x.dataset.ram === edit.ram);
        if (btn) { chosen = edit.ram; showSrc(btn.closest('.ramlist').dataset.list); btn.classList.add('on'); setTimeout(() => btn.scrollIntoView({ block: 'nearest' }), 0); }
        else dlg.querySelector('[name=ramfree]').value = edit.ram;
      }
      return new Promise(resolve => {
        // Niðurstaðan er lesin við Vista/Hætta við (submit) eins og í dialog(); onclose grípur Esc og lokun úr kóða.
        let done = false;
        const finish = rv => {
          if (done) return; done = true; scanFn = null;
          if (rv === 'del') return resolve({ del: true });
          if (rv !== 'ok') return resolve(null);
          resolve({ date: dlg.querySelector('[name=date]').value, method: dlg.querySelector('[name=method]').value,
            ram: chosen || dlg.querySelector('[name=ramfree]').value.trim(), note: dlg.querySelector('[name=note]').value.trim() });
        };
        $('#dlgForm').onsubmit = e => finish(e.submitter ? e.submitter.value : dlg.returnValue);
        dlg.onclose = () => { if (!dlg.open) finish(dlg.returnValue); };
        const del = dlg.querySelector('#fangDel');
        if (del) del.addEventListener('click', () => { if (!confirm('Eyða þessari fangskráningu?')) return; finish('del'); dlg.close('cancel'); });
        dlg.returnValue = ''; dlg.showModal();
      });
    }
    return { open, get active() { return !!scanFn && $('#dlg').open && !!$('#fangScan'); }, scan: raw => { if (scanFn) scanFn(raw); } };
  })();

  async function registerMating(ewe, edit = null) {
    const r = await fangDlg.open(ewe, edit);
    if (!r) return;
    if (r.del) { ops.delMating(edit.id); toast('Fangskráningu eytt'); show(ewe, { quiet: true }); return; }
    if (!r.date) { alert('Vantar dagsetningu.'); return; }
    if (!r.ram && !confirm('Enginn hrútur valinn. Skrá fang samt?')) return;
    const k = r.ram && byNum.has(r.ram) ? kinship(ewe, r.ram) : [];
    const lf = r.ram && byNum.has(r.ram) ? makeKin().lambF(ewe, byNum.get(r.ram)) : 0;
    if ((k.length || lf >= 0.0625) && !confirm(`Skyldleiki:\n• ${[...k, ...(lf >= 0.0625 ? [`Skyldleikarækt lambsins yrði ${fTxt(lf)}`] : [])].join('\n• ')}\n\nSkrá fang samt?`)) return;
    if (edit) ops.delMating(edit.id);   // leiðrétting: gamla skráningin víkur fyrir þeirri nýju
    ops.addMating({ id: uid(), ts: Date.now(), ewe: ewe.num, ram: r.ram, date: r.date, method: r.method, note: r.note, by: userEmail });
    if (edit) toast('Fangskráning leiðrétt');
    show(ewe, { quiet: true });
  }

  function renderFang() {
    const ewes = live.filter(a => a.sex === 'Ær');
    const latest = new Map(ewes.map(e => [e.num, lastMating(e.num)]));
    const mated = ewes.filter(e => latest.get(e.num));
    const unmated = ewes.filter(e => !latest.get(e.num));
    $('#fangMated').textContent = mated.length;
    $('#fangOpen').textContent = unmated.length;
    $('#fangTotal').textContent = ewes.length;
    const ul = $('#fangList');
    const li = (e, sub, right = '') => `<li data-num="${esc(e.num)}"><span>${esc(label(e))} <span class="gchip ${genoInfo(e.geno).cls}">${esc(e.geno || '–')}</span><div class="sub">${sub}</div></span><span class="sub">${right}</span></li>`;
    let html = '';
    const tg = $('#fetusToggle');
    if (tg) { tg.classList.toggle('on', fetusMode); tg.textContent = fetusMode ? 'Fósturtalningarhamur: KVEIKT' : 'Fósturtalningarhamur: slökkt'; }
    const gb = $('#groupBtn');
    if (gb) { gb.classList.toggle('on', !!group);
      gb.textContent = group ? `Hópfang í gangi: ${ramLabel(group.ram)} frá ${shortDate(group.date)} · ${groupCount()} ær – ljúka` : 'Hópfang: setja hrút í hóp'; }
    renderGroupPanel();
    if (fangMode === 'fetus') {
      const counted = ewes.map(e => [e, lastFetus(e.num)]).filter(([, f]) => f);
      const by = { 0: [], 1: [], 2: [], 3: [], 4: [] };
      for (const [e, f] of counted) (by[Math.min(4, Number(f.value))] || by[4]).push([e, f]);
      const expected = counted.reduce((s, [, f]) => s + Number(f.value), 0);
      const pregnant = counted.length - by[0].length;
      const notCounted = mated.filter(e => !lastFetus(e.num));
      html = `<li class="fetussum"><div><strong>${counted.length}</strong> taldar · <strong>${expected}</strong> lömb væntanleg${pregnant ? ` · ${(expected / pregnant).toFixed(2).replace('.', ',')} lömb á fengna á` : ''}</div>
          <div class="sub">Geldar ${by[0].length} · Einlembdar ${by[1].length} · Tvílembdar ${by[2].length} · Þrílembdar ${by[3].length}${by[4].length ? ` · Fjór+ ${by[4].length}` : ''}</div></li>`
        + [[0, 'Geldar'], [3, 'Þrílembdar'], [4, 'Fjórlembdar eða fleiri'], [2, 'Tvílembdar'], [1, 'Einlembdar']].filter(([n]) => by[n].length).map(([n, t]) => `
          <li class="grouphead"><strong>${t}</strong><span class="badge">${by[n].length}</span></li>
          ${by[n].map(([e, f]) => li(e, `talið ${esc(fmtDate(f.ts))}`, lastMating(e.num) ? `burður ~${esc(fmtIsDate(addDays(lastMating(e.num).date, GESTATION)).slice(0, 5))}` : '')).join('')}`).join('')
        + (notCounted.length ? `<li class="grouphead"><strong>Fengnar en ótaldar</strong><span class="badge">${notCounted.length}</span></li>${notCounted.map(e => li(e, 'ekki talin')).join('')}` : '');
    } else if (fangMode === 'open') {
      html = unmated.map(e => li(e, esc(age(e)))).join('') || '<li class="empty">Allar ær fengnar!</li>';
    } else if (fangMode === 'ram') {
      const groups = new Map();
      for (const e of mated) { const m = latest.get(e.num); const key = m.ram ? ramLabel(m.ram) : '(hrútur ekki skráður)'; (groups.get(key) || groups.set(key, []).get(key)).push([e, m]); }
      html = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).map(([ram, list]) => `
        <li class="grouphead"><strong>${esc(ram)}</strong><span class="badge">${list.length}</span></li>
        ${list.map(([e, m]) => li(e, `${esc(fmtIsDate(m.date))} · ${esc(METHODS[m.method] || m.method || '')}`, `burður ~${esc(fmtIsDate(addDays(m.date, GESTATION)).slice(0, 5))}`)).join('')}`).join('')
        || '<li class="empty">Ekkert fang skráð enn</li>';
    } else {
      const weeks = new Map();
      for (const e of mated) {
        const due = addDays(latest.get(e.num).date, GESTATION);
        const d = new Date(due + 'T12:00'); const mon = new Date(d); mon.setDate(d.getDate() - ((d.getDay() + 6) % 7));
        const key = `${mon.getFullYear()}-${p2(mon.getMonth() + 1)}-${p2(mon.getDate())}`;
        (weeks.get(key) || weeks.set(key, []).get(key)).push([e, due]);
      }
      html = [...weeks.entries()].sort().map(([wk, list]) => `
        <li class="grouphead"><strong>Vika frá ${esc(fmtIsDate(wk).slice(0, 5))}</strong><span class="badge">${list.length}</span></li>
        ${list.sort((a, b) => a[1].localeCompare(b[1])).map(([e, due]) => li(e, `áætlaður burður ${esc(fmtIsDate(due))}`)).join('')}`).join('')
        || '<li class="empty">Ekkert fang skráð enn</li>';
    }
    ul.innerHTML = html;
    ul.querySelectorAll('li[data-num]').forEach(x => x.addEventListener('click', () => { const a = byNum.get(x.dataset.num); if (a) { show(a, { quiet: true }); showTab('scan'); } }));
  }
  // Hópfang án skanna: leita að á eftir númeri, merki eða nafni og bæta henni í hópinn með einu ýti
  function renderGroupPanel() {
    const box = $('#groupPanel'); if (!box) return;
    if (!group) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    if (!box.querySelector('#groupFind')) {
      box.innerHTML = `<div class="label">Velja ær í hópinn (án skanna)</div>
        <input id="groupFind" type="search" placeholder="Númer, merki (t.d. 1363) eða nafn" autocomplete="off">
        <ul id="groupList" class="list"></ul>`;
      on('#groupFind', 'input', renderGroupList);
      on('#groupList', 'click', groupListClick);
    }
    renderGroupList();
  }
  function renderGroupList() {
    const ul = $('#groupList'); if (!ul || !group) return;
    const q = $('#groupFind').value.trim(), ql = q.toLowerCase(), isVid = /^\d{4}$/.test(q);
    const ewes = live.filter(a => a.sex === 'Ær');
    const hits = q ? ewes.filter(a => a.num.includes(q) || (isVid && vidOf(a.num) === q) || (a.name && a.name.toLowerCase().includes(ql)))
      : ewes.filter(a => inGroup(a.num));
    const shown = hits.sort((a, b) => a.num.localeCompare(b.num)).slice(0, 40);
    ul.innerHTML = shown.map(a => {
      const inG = inGroup(a.num), kin = inG ? [] : groupKin(a);
      return `<li data-num="${esc(a.num)}"><span>${esc(label(a))} <span class="gchip ${genoInfo(a.geno).cls}">${esc(a.geno || '–')}</span>
          <div class="sub">${kin.length ? `<span class="gwarn">⚠ ${esc(kin.join(' · '))}</span>` : esc(age(a))}</div></span>
        ${inG ? `<button type="button" class="secondary gin" data-g="del">✓ Í hópnum</button>` : `<button type="button" class="gadd" data-g="add">+ Í hóp</button>`}</li>`;
    }).join('') || `<li class="empty">${q ? 'Engin lifandi ær fannst' : 'Engin ær komin í hópinn – leitaðu hér að ofan eða skannaðu'}</li>`;
    if (hits.length > shown.length) ul.insertAdjacentHTML('beforeend', `<li class="empty">… og ${hits.length - shown.length} í viðbót – þrengdu leitina</li>`);
  }
  function groupListClick(e) {
    const btn = e.target.closest('button[data-g]'); if (!btn || !group) return;
    const a = byNum.get(btn.closest('li').dataset.num); if (!a) return;
    if (btn.dataset.g === 'add') {
      const kin = groupKin(a);
      if (kin.length && !confirm(`${label(a)} er skyld hrútnum:\n${kin.join('\n')}\n\nSkrá hana samt í hópinn?`)) return;
      groupLast = { num: a.num, id: groupAdd(a) };
      toast(`${label(a)} skráð í hópinn`);
      const f = $('#groupFind'); f.value = ''; f.focus();   // tilbúið fyrir næstu á
    } else {
      if (!confirm(`Taka ${label(a)} úr hópnum? Fangskráningunni með ${ramLabel(group.ram)} verður eytt.`)) return;
      matings.filter(m => m.ewe === a.num && isGroupM(m)).forEach(m => ops.delMating(m.id));
      toast('Tekin úr hópnum');
    }
    renderFang();
  }
  let fangMode = 'open';
  on('#fetusToggle', 'click', () => {
    fetusMode = !fetusMode; store.set('fetusMode', fetusMode); renderFang();
    if (fetusMode) alert('Talningarhamur er kveiktur. Þegar ær er skönnuð birtast stórir hnappar 0–4 efst á spjaldinu – eitt ýt skráir fjöldann.');
  });
  on('#groupBtn', 'click', () => group ? groupEnd() : groupStart());
  document.querySelectorAll('.fangseg').forEach(b => b.addEventListener('click', () => {
    fangMode = b.dataset.fang;
    document.querySelectorAll('.fangseg').forEach(x => x.classList.toggle('active', x === b));
    renderFang();
  }));
  on('#exportFang', 'click', () => {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['Ær;Nafn;Arfgerð ær;Hrútur;Arfgerð hrúts;Dagsetning;Aðferð;Áætlaður burður;Fósturtalning;Fóstur;Athugasemd;Skráð af'];
    for (const m of matings.slice().sort((a, b) => a.date.localeCompare(b.date))) {
      const e = byNum.get(m.ewe) || {}, r = byNum.get(numOf(m.ram)) || {}, f = lastFetus(m.ewe, seasonOf(m.date));   // fósturtalning sama tímabils og fangið
      lines.push([m.ewe, e.name, e.geno, ramLabel(m.ram), r.geno, fmtIsDate(m.date), METHODS[m.method] || m.method, fmtIsDate(addDays(m.date, GESTATION)),
        f ? fmtDate(f.ts) : '', f ? f.value : '', m.note, m.by || ''].map(q).join(';'));
    }
    downloadCsv(lines, `fang_${isoToday()}.csv`);
  });

  // ---------- Burðarskráning ----------
  const lambDlg = (() => {
    const dlg = $('#lambDlg');
    let state = null;
    const blank = () => ({ sex: '', num: '', eid: '', note: '' });
    const rams = () => [...DATA.animals.filter(a => a.sex === 'Hrútur' && a.status === 'Lifandi'), ...aiAnimals].map(label);

    function readDom() {
      if (!state) return;
      state.date = dlg.querySelector('[name=date]').value;
      state.sire = dlg.querySelector('[name=sire]').value.trim();
      state.note = dlg.querySelector('[name=bnote]').value.trim();
      dlg.querySelectorAll('.lamb').forEach((row, i) => {
        const l = state.lambs[i];
        l.num = row.querySelector('[name=num]').value.trim();
        l.eid = row.querySelector('[name=eid]').value.trim();
        l.note = row.querySelector('[name=note]').value.trim();
      });
    }
    function render() {
      const n = state.lambs.length;
      dlg.querySelector('#lambBody').innerHTML = `
        ${dateChipsHtml(state.date).replace('>Dagsetning<', '>Fæðingardagur<')}
        <label>Faðir (hrútur)<input name="sire" list="ramList" placeholder="Valfrjálst" value="${esc(state.sire)}"></label>
        <datalist id="ramList">${rams().map(r => `<option value="${esc(r)}">`).join('')}</datalist>
        <div class="burdur">${['Einlembingur', 'Tvílembingur', 'Þrílembingur', 'Fjórlembingur'][n - 1] || n + ' lömb'}</div>
        ${state.lambs.map((l, i) => `
          <fieldset class="lamb" data-i="${i}">
            <legend>Lamb ${i + 1}${n > 1 ? ` <button type="button" class="link" data-rm="${i}">Fjarlægja</button>` : ''}</legend>
            <div class="chips sexchips">
              <button type="button" data-sex="H" class="${l.sex === 'H' ? 'on' : ''}">Hrútur</button>
              <button type="button" data-sex="G" class="${l.sex === 'G' ? 'on' : ''}">Gimbur</button>
            </div>
            <div class="frow eidrow">
              <label>Lambanúmer<input name="num" inputmode="numeric" placeholder="t.d. 1234" value="${esc(l.num)}"></label>
              <label>Örmerki<input name="eid" inputmode="numeric" placeholder="Skannaðu merkið" value="${esc(l.eid)}"></label>
            </div>
            <label>Athugasemd<input name="note" placeholder="t.d. veikburða, vanið undir" value="${esc(l.note)}"></label>
          </fieldset>`).join('')}
        ${n < 4 ? '<button type="button" class="secondary" id="addLamb">+ Bæta við lambi</button>' : ''}
        <label>Athugasemd um burðinn<input name="bnote" placeholder="t.d. hjálpað við burð" value="${esc(state.note)}"></label>
        <p class="hint small">Skannaðu gula hnappinn með stafnum – númerið fer sjálfkrafa í næsta tóma örmerkjareit.</p>
        <p class="err" id="lambErr"></p>`;
      wireDateChips(dlg.querySelector('#lambBody'), v => { state.date = v; });
      dlg.querySelectorAll('[data-sex]').forEach(b => b.addEventListener('click', () => {
        readDom(); state.lambs[Number(b.closest('.lamb').dataset.i)].sex = b.dataset.sex; render();
      }));
      dlg.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => { readDom(); state.lambs.splice(Number(b.dataset.rm), 1); render(); }));
      const add = dlg.querySelector('#addLamb');
      if (add) add.addEventListener('click', () => { readDom(); state.lambs.push(blank()); render(); });
    }
    function open(ewe) {
      // Fjöldi lamba forfylltur úr fósturtalningu, og faðir úr síðasta fangi.
      const lf = lastFetus(ewe.num), lm = lastMating(ewe.num);
      const n = lf && Number(lf.value) > 0 ? Math.min(4, Number(lf.value)) : 1;
      state = { dam: label(ewe), damNum: ewe.num, date: isoToday(), sire: lm && lm.ram ? ramLabel(lm.ram) : '', note: '', lambs: Array.from({ length: n }, blank) };
      dlg.querySelector('#lambTitle').textContent = `Burður – ${label(ewe)}`;
      render();
      api.active = true;
      dlg.showModal();
    }
    function fill(raw) {
      const inputs = [...dlg.querySelectorAll('[name=eid]')];
      const target = inputs.find(x => x === document.activeElement) || inputs.find(x => !x.value.trim());
      if (!target) { dlg.querySelector('#lambErr').textContent = `Skannað: ${raw} – allir örmerkjareitir eru fullir.`; return; }
      target.value = raw; target.classList.remove('pulse'); void target.offsetWidth; target.classList.add('pulse');
      const next = inputs[inputs.indexOf(target) + 1]; if (next && !next.value) next.focus();
    }
    function validate() {
      readDom();
      if (!state.date) return 'Vantar fæðingardag.';
      const seen = new Set();
      for (const [i, l] of state.lambs.entries()) {
        if (!l.sex) return `Veldu kyn á lambi ${i + 1}.`;
        const e = normEid(l.eid);
        if (l.eid && e.length !== 15) return `Örmerki lambs ${i + 1} á að vera 15 tölustafir.`;
        if (e) {
          if (seen.has(e)) return `Sama örmerki er á tveimur lömbum.`;
          seen.add(e);
          const owner = byEid.get(e);
          if (owner) return `Örmerki lambs ${i + 1} er þegar á ${label(owner)}.`;
        }
        if (l.num && byNum.has(l.num) && !byNum.get(l.num).isLamb) return `Lambanúmer ${l.num} er þegar til.`;
      }
      return '';
    }
    const fmtEid = e => { const d = normEid(e); return d.length === 15 ? `${d.slice(0, 3)} ${d.slice(3)}` : e; };
    dlg.querySelector('#lambSave').addEventListener('click', e => {
      e.preventDefault();
      const err = validate();
      if (err) { dlg.querySelector('#lambErr').textContent = err; return; }
      ops.addBirth({ id: uid(), ts: Date.now(), dam: state.dam, damNum: state.damNum, sire: state.sire, date: state.date, note: state.note, by: userEmail,
        lambs: state.lambs.map(l => ({ sex: l.sex, num: l.num, eid: l.eid ? fmtEid(l.eid) : '', note: l.note })) });
      api.active = false; dlg.close();
    });
    dlg.querySelector('#lambCancel').addEventListener('click', e => { e.preventDefault(); api.active = false; dlg.close(); });
    dlg.querySelector('#lambForm').addEventListener('submit', e => e.preventDefault()); // Enter í reit á ekki að endurhlaða síðuna
    dlg.addEventListener('close', () => { api.active = false; if (current) show(byNum.get(current.num) || current, { quiet: true }); });
    const api = { active: false, open, fill };
    return api;
  })();

  function renderBirths() {
    const list = births.slice().sort((a, b) => (b.date + b.ts).localeCompare(a.date + a.ts));
    const lambsN = births.reduce((s, b) => s + b.lambs.length, 0);
    $('#birthStats').textContent = births.length ? `${births.length} ${births.length === 1 ? 'burður' : 'burðir'} · ${lambsN} ${lambsN === 1 ? 'lamb' : 'lömb'}` : '';
    $('#birthList').innerHTML = list.length
      ? list.map(b => `<li><span><strong>${esc(b.dam)}</strong> · ${esc(fmtIsDate(b.date))}${b.sire ? `<div class="sub">Faðir: ${esc(b.sire)}</div>` : ''}
          <div class="sub">${b.lambs.map(l => esc(`${l.sex === 'H' ? 'Hrútur' : 'Gimbur'} ${l.num || '(ónúmerað)'}${l.eid ? ' · ' + l.eid : ''}${l.note ? ' · ' + l.note : ''}`)).join('<br>')}</div>
          ${b.note ? `<div class="sub">${esc(b.note)}</div>` : ''}${b.by && b.by !== userEmail ? `<div class="sub">Skráð af ${esc(b.by.split('@')[0])}</div>` : ''}</span>
          <button type="button" class="secondary" data-delb="${esc(b.id)}">Eyða</button></li>`).join('')
      : '<li class="empty">Engir burðir skráðir. Skannaðu á og veldu „Skrá burð“.</li>';
    $('#birthList').querySelectorAll('[data-delb]').forEach(btn => btn.addEventListener('click', () => {
      if (!confirm('Eyða þessari burðarskráningu og lömbunum í henni?')) return;
      ops.delBirth(btn.dataset.delb); renderBirths();
    }));
  }
  on('#exportBirths', 'click', () => {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['Fæðingardagur;Móðir;Faðir;Lamb nr.;Burður;Kyn;Lambanúmer;Örmerki;Athugasemd lambs;Athugasemd burðar;Skráð'];
    for (const b of births) b.lambs.forEach((l, i) => lines.push([fmtIsDate(b.date), b.dam, b.sire, i + 1, b.lambs.length,
      l.sex === 'H' ? 'Hrútur' : 'Gimbur', l.num, l.eid, l.note, b.note, `${fmtDate(b.ts)} ${fmtTime(b.ts)}`].map(q).join(';')));
    downloadCsv(lines, `burdur_${isoToday()}.csv`);
  });
  function downloadCsv(lines, name) {
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    saveFile(name, blob);
  }
  // Vista skrá úr appinu. Á iPhone/iPad er deiligluggi símans notaður („Vista í Skrár“, AirDrop, póstur) því venjulegt niðurhal
  // virkar illa í vöfrum eins og Bluefy; annars staðar venjulegt niðurhal. Skilar false ef hætt var við.
  async function saveFile(name, blob) {
    const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (iOS && navigator.canShare && navigator.share) {
      try {
        for (const type of [blob.type.split(';')[0], 'text/plain']) {
          const f = new File([blob], name, { type });
          if (navigator.canShare({ files: [f] })) { await navigator.share({ files: [f] }); return true; }
        }
      } catch (err) { if (err && err.name === 'AbortError') return false; /* annars: reyna venjulegt niðurhal */ }
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob); link.download = name; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 4000);
    return true;
  }

  // ---------- Talning ----------
  let listMode = 'scanned';
  // Aðeins hnapparnir í Talningu (Fang-flipinn notar sama útlit, .segbtn, og má ekki ruglast saman við þá)
  document.querySelectorAll('#tab-count .segbtn').forEach(b => b.addEventListener('click', () => {
    listMode = b.dataset.list;
    document.querySelectorAll('#tab-count .segbtn').forEach(x => x.classList.toggle('active', x === b));
    renderCount();
  }));
  on('#newSession', 'click', () => {
    if (Object.keys(session.scanned).length && !confirm(mode === 'cloud' ? 'Byrja nýja talningu? Hún gildir fyrir alla síma.' : 'Byrja nýja talningu? Núverandi talning hreinsast.')) return;
    ops.newSession(); updateBadge(); renderCount();
  });
  function renderCount() {
    $('#sessionName').textContent = session.name + (mode === 'cloud' ? ' · sameiginleg' : '');
    const scanned = Object.entries(session.scanned).sort((a, b) => b[1] - a[1]);
    const missing = live.filter(a => !session.scanned[a.num]);
    $('#statScanned').textContent = scanned.length;
    $('#statMissing').textContent = missing.length;
    $('#statTotal').textContent = live.length;
    const ul = $('#countList');
    const rows = listMode === 'scanned'
      ? scanned.map(([num, ts]) => { const a = byNum.get(num); return `<li data-num="${esc(num)}"><span>${esc(label(a) || num)} <span class="sub">${esc(a?.geno || '')}</span></span><span class="sub">${fmtTime(ts)}</span></li>`; })
      : missing.map(a => `<li data-num="${esc(a.num)}"><span>${esc(label(a))}</span><span class="sub">${esc(a.eid ? '' : 'ekkert örmerki')}</span></li>`);
    ul.innerHTML = rows.join('') || `<li class="empty">${listMode === 'scanned' ? 'Engin kind skönnuð enn' : 'Allar komnar!'}</li>`;
    ul.querySelectorAll('li[data-num]').forEach(li => li.addEventListener('click', () => { const a = byNum.get(li.dataset.num); if (a) { show(a, { quiet: true }); showTab('scan'); } }));
  }
  function updateBadge() { $('#countBadge').textContent = Object.keys(session.scanned).length; }

  // ---------- Listar ----------
  function renderAlerts() {
    const entries = Object.entries(alerts);
    $('#alertList').innerHTML = entries.length
      ? entries.map(([num, list]) => `<li data-num="${esc(num)}"><span>${esc(label(byNum.get(num)) || num)}<div class="sub">${list.map(esc).join(' · ')}</div></span><span>›</span></li>`).join('')
      : '<li class="empty">Engar viðvaranir</li>';
    $('#alertList').querySelectorAll('li[data-num]').forEach(li => li.addEventListener('click', () => { const a = byNum.get(li.dataset.num); if (a) { show(a, { quiet: true }); showTab('scan'); } }));
  }
  function renderEvents() {
    const list = events.filter(e => !HIDDEN_EVENTS.has(e.type)).sort((a, b) => b.ts - a.ts);
    $('#eventList').innerHTML = list.length
      ? list.map(e => `<li><span>${esc(label(byNum.get(e.num)) || e.num)}<div class="sub">${esc(typeLabel(e.type))}: ${esc(e.value)}${e.by && e.by !== userEmail ? ' · ' + esc(e.by.split('@')[0]) : ''}</div></span>
          <span class="sub">${fmtDT(e.ts)} <button type="button" class="secondary" data-del="${esc(e.id)}">Eyða</button></span></li>`).join('')
      : '<li class="empty">Engir atburðir skráðir</li>';
    $('#eventList').querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
      if (!confirm('Eyða þessum atburði?')) return;
      ops.delEvent(b.dataset.del); renderEvents();
    }));
  }
  on('#exportEvents', 'click', () => {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['Tími;Fjárvísnúmer;Nafn;EID;Tegund;Gildi;Skráð af'];
    for (const e of events.filter(e => e.type !== 'fjx').sort((a, b) => a.ts - b.ts)) {
      const a = byNum.get(e.num) || {};
      lines.push([`${fmtDate(e.ts)} ${fmtTime(e.ts)}`, e.num, a.name, e.eid, typeLabel(e.type), e.value, e.by || ''].map(q).join(';'));
    }
    downloadCsv(lines, `atburdir_${isoToday()}.csv`);
  });

  // ---------- Bluetooth (Nordic UART) ----------
  const NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
  let device = null, rxBuf = '';
  const decoder = new TextDecoder();
  // btWanted = notandinn tengdi stafinn og hefur ekki aftengt hann sjálfur. Rofni sambandið þá (stafurinn sofnar, fer úr drægi,
  // síminn læsist) reynir appið sjálft að tengjast aftur: eftir 0,5 s, svo 2, 4, 8 og 15 s fresti í allt að 10 mínútur.
  const BT_GIVEUP = 10 * 60e3, BT_ATTEMPT = 12e3;
  let btWanted = false, btTimer = null, btTries = 0, btSince = 0, btBusy = false;
  const btOn = () => !!(device && device.gatt && device.gatt.connected);

  function setBt(state, text) {
    $('#btDot').className = 'dot' + (state === 'on' ? ' on' : state === 'busy' ? ' busy' : '');
    $('#btLabel').textContent = text;
  }
  function btStop() {   // notandinn aftengir sjálfur (eða hættir við endurtengingu): ekki reyna aftur
    btWanted = false; clearTimeout(btTimer); btTimer = null;
    try { if (device) device.gatt.disconnect(); } catch { /* */ }   // rýfur líka tengingu sem er í miðri tilraun
    setBt('off', 'Tengja staf'); wakeSync();
  }
  function btLost() {
    if (!btWanted) { setBt('off', 'Tengja staf'); wakeSync(); return; }
    if (btBusy) return;   // rofnaði í miðri tilraun: tilraunin sjálf ákveður næstu
    btTries = 0; btSince = Date.now(); btRetry(500);
  }
  function btRetry(ms) { clearTimeout(btTimer); setBt('busy', 'Tengist aftur…'); btTimer = setTimeout(btAttempt, ms); wakeSync(); }
  async function btAttempt() {
    btTimer = null;
    if (!btWanted || !device || btOn() || btBusy) return;
    if (document.hidden) return;   // síðan í bakgrunni: reynt aftur um leið og hún sést (visibilitychange)
    if (Date.now() - btSince > BT_GIVEUP) { btWanted = false; setBt('off', 'Tengja staf'); wakeSync(); toast('Náði ekki sambandi við stafinn aftur – ýttu á „Tengja staf“'); return; }
    btBusy = true; btTries++;
    const guard = setTimeout(() => { try { device.gatt.disconnect(); } catch { /* */ } }, BT_ATTEMPT);   // tilraun sem hangir er rofin
    try { await connect(); toast('Stafurinn er tengdur aftur'); }
    catch { if (btWanted) btRetry(Math.min(15e3, 1e3 * 2 ** Math.min(btTries, 4))); }
    finally { clearTimeout(guard); btBusy = false; }
    if (btWanted && !btOn() && !btTimer) btLost();   // rofnaði aftur rétt í lok tilraunar
  }
  on('#btConnect', 'click', async () => {
    if (btOn() || btWanted) { btStop(); return; }   // tengdur eða að reyna að tengjast aftur: ýtt = aftengja
    if (!navigator.bluetooth) {
      alert('Þessi vafri styður ekki Bluetooth.\n\nÁ iPhone: opnaðu appið í vafranum „Bluefy“ (ókeypis í App Store).\nÁ tölvu: notaðu Chrome eða Edge.');
      return;
    }
    try {
      setBt('busy', 'Leita…');
      device = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'SRS2' }, { namePrefix: 'XRS2' }, { services: [NUS] }], optionalServices: [NUS] });
      device.addEventListener('gattserverdisconnected', btLost);   // sama fallið: bætist ekki við tvisvar þótt sami stafur sé valinn aftur
      await connect();
      btWanted = true; wakeSync();
    } catch (err) {
      btWanted = false; setBt('off', 'Tengja staf'); wakeSync();
      if (err && err.name !== 'NotFoundError') alert('Tókst ekki að tengjast: ' + err.message);
    }
  });
  // Skjárinn helst vakandi meðan stafurinn er tengdur (eða verið er að tengjast aftur), ef vafrinn styður það (Wake Lock).
  // Vafrinn sleppir læsingunni sjálfur þegar síðan fer í bakgrunn; hún er sótt aftur þegar síðan sést á ný.
  let wakeLock = null, wakeQ = Promise.resolve();
  const wakeInfo = () => { const el = $('#wakeInfo'); if (el) el.textContent = wakeLock ? ' · skjárinn helst vakandi ✓' : (btOn() || btWanted) ? ' · vafrinn heldur skjánum ekki vakandi' : ''; };
  function wakeSync() {
    wakeQ = wakeQ.then(async () => {
      const want = (btOn() || btWanted) && !document.hidden;
      try {
        if (want && !wakeLock && navigator.wakeLock) {
          const wl = await navigator.wakeLock.request('screen');
          wl.addEventListener('release', () => { if (wakeLock === wl) wakeLock = null; wakeInfo(); });
          wakeLock = wl;
        } else if (!want && wakeLock) { const wl = wakeLock; wakeLock = null; await wl.release(); }
      } catch { /* ekki leyft eða ekki stutt */ }
      wakeInfo();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    wakeSync();
    if (btWanted && !btOn() && !btBusy) { btTries = 0; btSince = Date.now(); btRetry(300); }   // komið aftur í appið: tengjast strax
  });
  async function connect() {
    setBt('busy', btWanted ? 'Tengist aftur…' : 'Tengist…');
    rxBuf = '';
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
    wakeSync();
  }

  // ---------- Innlestur gagna úr Fjárvís (JSON) ----------
  const fileInput = document.createElement('input');
  fileInput.type = 'file'; fileInput.accept = '.json,application/json';
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files[0]; if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      if (!Array.isArray(obj.animals) || !obj.animals.length) throw new Error('Engir gripir í skránni');
      obj.animals = obj.animals.filter(a => a.status !== 'Sæðingarhrútur'); // eldri skrár höfðu sæðingarhrúta með gripum
      const nAi = (obj.ai || []).length;
      const nOwn = obj.animals.length;
      if (mode === 'cloud') {
        const badBefore = store.get('outbox_villur', []).length;
        uploadAnimals(obj);
        if (nAi) enqueue({ k: 'ai.upsert', p: { rows: obj.ai.map(r => ({ num: r.num, nafn: r.name, hornalag: r.group || null, stod: r.region || null,
          arfgerd: r.geno || null, prp: r.prp || null, nyr: !!r.isNew, virkur: true, uppfaert: new Date().toISOString() })) } });
        setSync('busy', 'Sendi gripi…');
        // Bíða þar til sendingu er lokið, sækja svo gögnin aftur og staðfesta.
        const t0 = Date.now();
        const pending = () => outbox.some(o => o.k === 'gripir.upsert' || o.k === 'ai.upsert');
        while (pending() && Date.now() - t0 < 60000) await new Promise(r => setTimeout(r, 500));
        const badAfter = store.get('outbox_villur', []);
        if (badAfter.length > badBefore) { alert('Villa við að senda í gagnagrunninn:\n' + badAfter[badAfter.length - 1].err + (/saedingarhrutar/.test(badAfter[badAfter.length - 1].err) ? '\n\nHefur SQL-skráin fyrir sæðingarhrúta verið keyrð?' : '')); return; }
        if (pending()) { alert('Ekkert netsamband – gögnin sendast þegar samband kemst á.'); return; }
        await loadLive(); refreshUi(true);
        const aiNow = aiRams.length;
        const nDeadFile = obj.animals.filter(a => a.status && a.status !== 'Lifandi').length;
        const nDeadDb = DATA.animals.filter(a => a.status && a.status !== 'Lifandi').length;
        alert(`Komið í sameiginlega gagnagrunninn:\n• ${nOwn} gripir úr Fjárvís (${nOwn - nDeadFile} lifandi, ${nDeadFile} dauðir)\n• Í grunninum núna: ${live.length} lifandi og ${nDeadDb} dauðir\n• ${nAi} sæðingarhrútar í skránni (${aiNow} í grunninum)\n\nSkrá: ${obj.source} (${obj.updated})${nAi ? '' : '\n\nATH: Engir sæðingarhrútar í þessari skrá – er þetta nýjasta útgáfan af fjarapp-gogn.json?'}`);
      } else {
        if (!store.set('data', obj)) throw new Error('Tókst ekki að vista í tækinu');
        alert(`Hlóð inn ${obj.animals.length} gripum (${obj.source}, ${obj.updated}).`);
        location.reload();
      }
    } catch (err) { alert('Gat ekki lesið skrána: ' + err.message); }
    fileInput.value = '';
  });

  // ---------- Innskráning ----------
  async function login() {
    if (!sb) { alert('Næ ekki í Supabase-safnið. Athugaðu netsamband og endurhladdu síðuna.'); return; }
    const res = await dialog('Innskráning', `
      <p class="hint small">Skráðu þig inn til að vinna í sameiginlegum gögnum með öðrum símum.</p>
      <label class="fl">Netfang<input name="email" type="email" autocomplete="username" required></label>
      <label class="fl">Lykilorð<input name="pw" type="password" autocomplete="current-password" required></label>`, 'login');
    if (!res || !res.email || !res.pw) return;
    const { data, error } = await sb.auth.signInWithPassword({ email: res.email, password: res.pw });
    if (error) { alert('Innskráning mistókst: ' + (/Invalid login/i.test(error.message) ? 'rangt netfang eða lykilorð.' : error.message)); return; }
    await enterCloud(data.user.email);
  }
  async function logout() {
    if (outbox.length && !confirm(`${outbox.length} skráningar bíða enn eftir að sendast. Skrá út samt? Þær sendast næst þegar þú skráir þig inn.`)) return;
    // Án nets nær útskráningin ekki til þjónsins – þá er innskráningin fjarlægð úr þessu tæki svo appið skrái sig ekki sjálft inn aftur.
    try { const r = await sb.auth.signOut(); if (r && r.error) await sb.auth.signOut({ scope: 'local' }); } catch { /* */ }
    leaveCloud();
  }
  // Sækja allt aftur úr grunninum (líka Fjárvís-gögnin sem annars eru geymd í tækinu)
  async function resyncAll() {
    if (mode !== 'cloud') return;
    if (!navigator.onLine) { toast('Ekkert netsamband – reyndu aftur þegar síminn er nettengdur'); return; }
    toast('Sæki öll gögn aftur…');
    const ok = await syncAll();
    if (ok) { await refreshStatic(true); refreshUi(true); toast('Öll gögn sótt aftur'); } else toast('Náði ekki í grunninn – reyndu aftur');
  }

  // ---------- Skjár ----------
  function refreshUi(quiet) {
    const foot = $('#foot');
    const who = mode === 'cloud'
      ? `<button type="button" id="syncStatus" class="sync ok" title="Staða samstillingar – ýttu til að sjá nánar">Samstillt</button> Innskráð(ur): <strong>${esc(userEmail)}</strong> · <button type="button" class="link2" id="btnPw">Breyta lykilorði</button> · <button type="button" class="link2" id="btnLogout">Skrá út</button>`
      : `<span class="sync off">Aðeins í þessu tæki</span> <button type="button" class="secondary" id="btnLogin">Skrá inn í sameiginleg gögn</button>`;
    foot.innerHTML = `<div>${who}</div><div>${DATA.animals.length ? `Gögn: ${esc(DATA.source)} (${esc(DATA.updated)}) · ${live.length} lifandi gripir` : ''}
      ${(mode === 'cloud' || !window.FJAR_DATA) ? ' · <button type="button" class="link2" id="loadData">Uppfæra gögn úr Fjárvís</button>' : ''}${mode === 'cloud' ? ' · <button type="button" class="link2" id="btnResync">Sækja allt aftur</button> · <button type="button" class="link2" id="btnBackup">Taka afrit</button>' : ''}</div>
      <div class="ver">Útgáfa ${APP_VERSION}${navigator.serviceWorker && navigator.serviceWorker.controller ? ' · opnast án nets ✓' : ''}${mode === 'cloud' && store.get('lastBackup', 0) ? ` · afrit tekið ${fmtDate(store.get('lastBackup', 0))}` : ''}<span id="wakeInfo"></span>${document.body.dataset.version !== APP_VERSION ? ' · <strong>síðan er úrelt – endurhladdu</strong>' : ''}</div>`;
    wakeInfo();
    const rs = $('#btnResync'); if (rs) rs.addEventListener('click', resyncAll);
    const bk = $('#btnBackup'); if (bk) bk.addEventListener('click', makeBackup);
    const bl = $('#btnLogin'); if (bl) bl.addEventListener('click', login);
    const bo = $('#btnLogout'); if (bo) bo.addEventListener('click', logout);
    const bp = $('#btnPw'); if (bp) bp.addEventListener('click', changePassword);
    const ld = $('#loadData'); if (ld) ld.addEventListener('click', () => fileInput.click());
    const ss = $('#syncStatus'); if (ss) ss.addEventListener('click', syncDialog);
    if (mode === 'cloud') { syncStatus(); flush(); }

    if (!DATA.animals.length) {
      $('#card').className = 'card empty';
      $('#card').innerHTML = mode === 'cloud'
        ? `<p><strong>Engir gripir í sameiginlega gagnagrunninum enn.</strong></p><p class="hint">Hladdu inn <code>fjarapp-gogn.json</code> einu sinni – þá fá allir símar gögnin.</p><button type="button" id="loadData2">Hlaða inn gögnum</button>`
        : `<p><strong>Engin gögn um hjörðina í þessu tæki.</strong></p><p class="hint">Skráðu þig inn í sameiginleg gögn, eða hladdu inn skránni <code>fjarapp-gogn.json</code>.</p><button type="button" id="loadData2">Hlaða inn gögnum</button>`;
      const l2 = $('#loadData2'); if (l2) l2.addEventListener('click', () => fileInput.click());
    } else if (current) {
      const a = byNum.get(current.num); if (a) show(a, { quiet: true });
    } else if ($('#card').classList.contains('empty')) {
      $('#card').innerHTML = '<p class="hint">Tengdu stafinn og skannaðu kind, eða leitaðu hér að ofan.</p>';
    }
    updateBadge();
    if (activeTab !== 'scan') showTab(activeTab);
  }

  // ---------- Ræsing ----------
  applyVallistar(store.get('vallistar', []));   // síðustu vallistar úr SQL (virka líka án nets)
  loadLocal();
  refreshUi(true);
  if (sb) {
    // Innskráning sem er til í tækinu en náði ekki að endurnýjast (oftast netleysi, meira en klst. frá síðustu notkun) skilar engri lotu.
    // Þá er samt haldið áfram í sameiginlegu gögnunum með það sem er geymt í tækinu; skráningar fara í biðröð og sendast þegar samband næst.
    const AUTH_KEY = 'sb-' + new URL(SB_URL).hostname.split('.')[0] + '-auth-token';
    const hasStoredLogin = () => { try { return !!localStorage.getItem(AUTH_KEY); } catch { return false; } };
    sb.auth.getSession().then(({ data }) => {
      if (mode === 'cloud') return;
      if (data && data.session) return enterCloud(data.session.user.email);
      const u = store.get('cloudUser', '');
      if (u && hasStoredLogin()) enterCloud(u);
    }).catch(err => console.warn('getSession', err));
    sb.auth.onAuthStateChange((ev, s) => {
      // Ekki má kalla á Supabase beint úr þessu falli (læsing í safninu) – því setTimeout.
      if (ev === 'SIGNED_OUT') { setTimeout(() => { if (mode === 'cloud') leaveCloud(); else store.del('cloudUser'); }, 0); return; }
      if ((ev === 'SIGNED_IN' || ev === 'TOKEN_REFRESHED') && s && s.user) setTimeout(() => {
        if (mode !== 'cloud') enterCloud(s.user.email);
        else if (loadErr || outbox.length) { flushDelay = 0; flush(); if (loadErr) reloadCloud(); }   // innskráning komin í lag: senda og sækja
      }, 0);
    });
  }
  // Þjónustuforrit (service worker): skel appsins er geymd í tækinu svo það opnist án nets, ef vafrinn styður það.
  // Ekki á þróunarvél (localhost) nema slóðin endi á ?sw=1.
  if ('serviceWorker' in navigator && (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname) || /[?&]sw=1/.test(location.search))) {
    navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(reg => {
      const urls = [location.href.split('#')[0].split('?')[0], ...[...document.querySelectorAll('script[src], link[rel=stylesheet], link[rel~=icon], link[rel=apple-touch-icon], link[rel=manifest], .brand img')].map(e => e.src || e.href)]
        .filter(u => u.startsWith(location.origin) && !/\/data\.js/.test(u));
      if (reg.active) reg.active.postMessage({ type: 'cache', urls });   // skrárnar sem síðan notar núna, svo hún opnist án nets strax næst
    }).catch(err => console.warn('service worker', err));
    navigator.serviceWorker.addEventListener('controllerchange', () => refreshUi(true));
  }
  window.fjarapp = { handleEid, get mode() { return mode; }, get outbox() { return outbox; } }; // til prófunar
})();
