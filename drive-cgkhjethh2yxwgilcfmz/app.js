'use strict';
const TZ = 'America/Detroit';
const $ = s => document.querySelector(s);
const S = {
  view: localStorage.getItem('ht_view') || 'month',
  mode: (['energy','automation','report','control','customization','daily'].includes(localStorage.getItem('ht_mode')) ? localStorage.getItem('ht_mode') : 'saving'),
  cur: new Date(), meta: null, months: {}, key: null
};
const money = v => (v == null ? '–' : (v < 0 ? '-$' : '$') + Math.abs(v).toFixed(2));
const num = (v, d = 1) => (v == null ? '–' : (+v).toFixed(d));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtCom = (v, d = 1) => Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtKwh = (v, d = 2) => (+v).toFixed(d);
const fmtW = w => (w == null ? '–' : Math.round(w).toLocaleString('en-US'));
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DOW = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const pad = n => String(n).padStart(2, '0');
const keyOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtParts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKeyTs = ts => fmtParts.format(new Date(ts * 1000));
const timeTs = ts => new Date(ts * 1000).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const todayD = () => { const [y, m, d] = fmtParts.format(new Date()).split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const weekStart = d => addDays(d, -d.getDay());
const socI = v => v == null || v === '' || isNaN(+v) ? '–' : Math.round(+v);
const TRIPS = {};
const OPEN = new Set();
const energyMode = () => S.mode === 'energy';
/* v165: which element scrolls the page. Framed desktop card (html.ht-desktop): #app. Everywhere else (phones, Duo, Home Screen app): the window,
   exactly as before. Use these instead of window.scrollY / window.scrollTo so the same code works in both shells. */
window.htScroller = () => (document.documentElement.classList.contains('ht-desktop') ? document.getElementById('app') : null);
window.htScrollY = () => { const s = window.htScroller(); return s ? s.scrollTop : window.scrollY; };
window.htScrollTo = (x, y) => { const s = window.htScroller(); if (s) s.scrollTo(x, y); else window.scrollTo(x, y); };

function fmtSpan(s, e) {
  const m = Math.max(0, Math.round((e - s) / 60));
  const h = Math.floor(m / 60), mm = m % 60;
  if (h && mm) return h + ' hr ' + mm + ' min';
  if (h) return h + ' hr';
  return m + ' min';
}
function fmtMd(key) {
  if (!key) return '';
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ---------- crypto ----------
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const hex = s => new Uint8Array(s.match(/../g).map(h => parseInt(h, 16)));
async function deriveKey(pass, saltHex, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: hex(saltHex), iterations: iter }, base, 256);
  return new Uint8Array(bits);
}
async function decrypt(blob, raw) {
  const k = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(blob.iv) }, k, b64(blob.ct));
  const ds = new Blob([pt]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(ds).text());
}
async function getBlob(path) {
  const r = await fetch(path + '?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('fetch ' + path + ' ' + r.status);
  return r.json();
}
async function unlock(pass) {
  const blob = await getBlob('d/meta.json');
  const raw = await deriveKey(pass, blob.salt, blob.iter);
  const meta = await decrypt(blob, raw);
  localStorage.setItem('ht_key', btoa(String.fromCharCode(...raw)));
  localStorage.setItem('ht_salt', blob.salt);
  S.key = raw; S.meta = meta;
  if (typeof afterTrackerUnlock === 'function') {
    try { await afterTrackerUnlock(pass); } catch (e) {}
  }
}
async function loadMeta() {
  const blob = await getBlob('d/meta.json');
  if (blob.salt !== localStorage.getItem('ht_salt')) throw new Error('salt changed');
  S.meta = await decrypt(blob, S.key);
}
async function month(ym) {
  if (S.months[ym]) return S.months[ym];
  if (!S.meta.months.includes(ym)) return (S.months[ym] = { trips: [], charges: [], parked: [], charge_slices: [] });
  S.months[ym] = await decrypt(await getBlob(`d/${ym}.json`), S.key);
  const m = S.months[ym];
  if (!m.parked) m.parked = [];
  if (!m.charge_slices) m.charge_slices = [];
  return m;
}

// ---------- aggregates ----------
function sumDays(keys) {
  const t = { mi: 0, kwh: 0, elec: 0, gas: 0, save: 0, n: 0, chg: 0, min: 0 };
  for (const k of keys) { const d = S.meta.days[k]; if (d) for (const f in t) t[f] += d[f] || 0; }
  return t;
}
function energySum(keys) {
  let driving = 0, parked = 0, known = false, charge = 0, parkedWkh = 0, parkedH = 0;
  for (const k of keys) {
    const d = S.meta.days[k]; if (!d) continue;
    driving += d.kwh || 0;
    charge += d.charge_added || 0;
    if (d.parked_known) {
      known = true;
      parked += d.parked || 0;
      if (d.parked_w && d.parked) {
        const hours = d.parked * 1000 / d.parked_w;
        if (hours > 0) { parkedWkh += d.parked; parkedH += hours; }
      }
    }
  }
  const total = known ? driving + parked : driving;
  return {
    driving, parked: known ? parked : null, known, total, charge_added: charge,
    parked_w: parkedH ? Math.round(parkedWkh * 1000 / parkedH) : null,
    whmi: sumDays(keys).mi ? Math.round(driving * 1000 / sumDays(keys).mi) : null
  };
}
function rangeKeys(a, b) { const out = []; for (let d = new Date(a); d <= b; d = addDays(d, 1)) out.push(keyOf(d)); return out; }
function periodRange() {
  const c = S.cur;
  if (S.view === 'day') return [c, c];
  if (S.view === 'week') { const s = weekStart(c); return [s, addDays(s, 6)]; }
  if (S.view === 'month') return [new Date(c.getFullYear(), c.getMonth(), 1), new Date(c.getFullYear(), c.getMonth() + 1, 0)];
  return [new Date(c.getFullYear(), 0, 1), new Date(c.getFullYear(), 11, 31)];
}

const SAVED_ICO = '<svg class="si" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11"/><text x="12" y="17.2" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,Roboto,Arial,sans-serif" font-size="15.5" font-weight="800" fill="#0b2a14">$</text></svg>';
const DBADGE = '<span class="dbadge" aria-hidden="true">$</span>';
const WHEEL = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="#3e8bff" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25"/><circle cx="12" cy="12" r="2.15"/><path d="M12 9.85V3.75M3.75 13h6.1M14.15 13h6.1"/></svg>';
const BOLT_ICO = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="#f5d031" d="M13.2 2.5 5.8 13.2h5.3l-.8 8.3 8.2-12.2h-5.4z"/></svg>';
const ELEC_ICO = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="#34c759" stroke-width="1.8"/><g transform="translate(12 12) scale(0.46) translate(-12 -12)"><path fill="#34c759" d="M13.2 2.5 5.8 13.2h5.3l-.8 8.3 8.2-12.2h-5.4z"/></g></svg>';
/* v93: one shared definition for the event-type icons. The All/Charger/Trip filter buttons, the Trip/Charging tags,
   the charging chips and the timeline nodes all render from EV_PATHS, so they can't drift apart. */
const EV_PATHS = {
  all: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  charge: '<path d="M9 3v5M15 3v5M6.5 8h11v3a5.5 5.5 0 0 1-11 0z"/><path d="M12 16.5V21"/>',
  fast: '<path d="M5.5 3.5v4M10.5 3.5v4M3 7.5h10v2.8a5 5 0 0 1-10 0z"/><path d="M8 15.3V21"/><path d="M20 2.5 15.6 11h4.8L16.6 20"/>',   // v99: DC fast charging (plug + bolt)
  trip: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h7.5a3.5 3.5 0 0 0 0-7h-7a3.5 3.5 0 0 1 0-7H16"/>'
};
const evIco = (k, cls = 'ico', w = 20) => `<svg class="${cls}" viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${EV_PATHS[k]}</svg>`;
const PLUG_ICO = evIco('charge');
const TRIP_ICO = evIco('trip');
const PUMP_ICO = '<svg class="ico gasico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.8" y="3.5" width="9.2" height="16.5" rx="1.4"/><path d="M7 8h3.2M13 8.2h2.4c1.15 0 2.2.95 2.2 2.15V15"/><circle cx="17.6" cy="16.4" r="1.55" fill="currentColor" stroke="none"/></svg>';
const PARK_ICO = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.2" y="3.2" width="17.6" height="17.6" rx="4.2" fill="#f0b040"/><path fill="#1a1408" d="M8.55 6.55h4.7c2.35 0 3.85 1.35 3.85 3.5 0 2.15-1.55 3.55-3.85 3.55h-2.1V17.45H8.55V6.55zm2.55 2.15v2.7h1.9c1.05 0 1.7-.55 1.7-1.35s-.65-1.35-1.7-1.35h-1.9z"/></svg>';
const GAUGE_ICO = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="#f0b040" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.6 17.4a8.6 8.6 0 1 1 14.8 0"/><path d="M12 17.4 16.1 9.7"/><circle cx="12" cy="17.4" r="1.55" fill="#f0b040" stroke="none"/></svg>';
const MAP_ICO = '<svg class="mico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M9 4 3 6.5v13L9 17l6 2.5 6-2.5V4l-6 2.5z"/><path d="M9 4v13M15 6.5v13"/></g></svg>';
const FEAT_ICO = '<svg class="feico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 20V11M12 20V5M19 20v-6"/></g></svg>';
const BAT_STAT_ICO = '<svg class="batico" viewBox="0 0 16 24" aria-hidden="true"><rect x="5.1" y="1.1" width="5.8" height="2.4" rx=".8" fill="currentColor"/><rect x="2.2" y="3.4" width="11.6" height="19.3" rx="2.3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
const CHEV = '<svg class="chev" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const ICO = {
  driving: '<path d="M5 16.5 6.8 11h8.4L18 16.5M5 16.5h13.5M7.2 16.5a1.6 1.6 0 1 0 0 0.01M16.2 16.5a1.6 1.6 0 1 0 0 0.01M8 11l.8-2.4h5.2L15 11"/>',
  climate: '<path d="M10 4.8h4v8.2a3.4 3.4 0 1 1-4 0z"/><path d="M10.2 7.2h2.3M10.2 9.4h2.3"/>',
  batt: '<rect x="4" y="8" width="14" height="10" rx="1.8"/><path d="M18 11.2V14.8h1.6c.6 0 .9-.3.9-.8v-2c0-.5-.3-.8-.9-.8zM9.2 11.2v3.6M12 11.2v3.6M14.8 11.2v3.6"/>',
  elevation: '<path d="m4 16 5.2-8 3.4 5.2L16.2 9 20 16z"/>',
  other: '<circle cx="7" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="17" cy="12" r="1.3"/>',
  sentry: '<path d="M4.8 9.2 12 5.5l7.2 3.7v4.4c0 3.6-2.8 5.7-7.2 7-4.4-1.3-7.2-3.4-7.2-7z"/><circle cx="12" cy="12.2" r="2.2"/>',
  cop: '<circle cx="12" cy="12" r="3.2"/><path d="M12 5.2v1.6M12 17.2v1.6M5.2 12h1.6M17.2 12h1.6M7.2 7.2l1.1 1.1M15.7 15.7l1.1 1.1M16.8 7.2l-1.1 1.1M8.3 15.7l-1.1 1.1"/>',
  precond: '<path d="M16.4 8A6 6 0 1 0 18 12.2"/><path d="M16.4 5.4v2.8h2.8"/>',
  outlets: '<path d="M8 8.5V4.8M16 8.5V4.8M6.5 8.5h11v4.2A5.5 5.5 0 0 1 12 18.2 5.5 5.5 0 0 1 6.5 12.7zM12 18.2V21"/>',
  screen: '<rect x="3.5" y="5.5" width="17" height="12" rx="2"/><path d="M8 20h8"/>',
  app: '<rect x="7" y="3.5" width="10" height="17" rx="2"/><path d="M11 18h2"/>',
  standby: '<path d="M12 3.5v8"/><path d="M7.3 5.8a7 7 0 1 0 9.4 0"/>',
};
const FEAT_LABEL = {
  driving: 'Driving', climate: 'Climate', batt: 'Battery Conditioning',
  elevation: 'Elevation', other: 'Everything Else',
  sentry: 'Sentry Mode', cop: 'Cabin Overheat Protection', precond: 'Preconditioning',
  outlets: 'Outlets', screen: 'Screen Time', app: 'Mobile App', standby: 'Vehicle Standby',
};
const TRIP_FEATS = [['driving', 80], ['climate', 8], ['batt', 12], ['elevation', -2], ['other', 2]];
const PARK_FEATS = [['sentry', 55], ['cop', 0], ['precond', 15], ['outlets', 0], ['screen', 2], ['app', 1], ['standby', 27]];
const PERIOD_TRIP_FEATS = [['driving', 78], ['climate', 9], ['batt', 11], ['elevation', 0], ['other', 2]];

function ico(id) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[id] || ICO.other}</svg>`;
}
function exampleSplit(total, specs) {
  if (total == null) return [];
  const out = [];
  let used = 0;
  specs.forEach(([id, pct], i) => {
    let kwh;
    if (i === specs.length - 1) kwh = Math.round((total - used) * 100) / 100;
    else { kwh = Math.round(total * pct / 100 * 100) / 100; used += kwh; }
    out.push({ id, kwh, pct });
  });
  return out;
}

/* v85: four bottom tabs. Saving = Savings|Energy, Control = Control|Automation|Customization (v148), News = Grok|ChatGPT, Report = Summary|Team Daily Reports.
   Each tab remembers its last view (ht_tab_<tab>); ht_mode still stores the exact view, so old stored states land on the merged page. */
const TAB_OF = { saving: 'saving', energy: 'saving', control: 'control', automation: 'control', customization: 'control', trips: 'trips', tripsplan: 'trips', report: 'report', daily: 'daily' };
const TOPSEG = {
  saving: [['saving', 'Savings'], ['energy', 'Energy']],
  control: [['control', 'Control'], ['automation', 'Automation'], ['customization', 'Customization']],
  trips: [['trips', 'Explore'], ['tripsplan', 'Trip']]   // v106 Trips tab
};
function tabLastMode(tab) {
  const m = localStorage.getItem('ht_tab_' + tab);
  return (m && TAB_OF[m] === tab) ? m : tab;
}
function goMode(mode) {
  if (!mode || mode === S.mode) return;
  S.mode = mode;
  localStorage.setItem('ht_mode', S.mode);
  if (TAB_OF[mode]) localStorage.setItem('ht_tab_' + TAB_OF[mode], mode);
  if (mode !== 'automation') { AUTO.editing = null; AUTO.view = 'list'; }
  if (mode !== 'report' && window.REPORT) { REPORT.archive = false; if (window.stopReportAudio) stopReportAudio(); }
  if (mode !== 'daily' && window.stopDailyAudio) { stopDailyAudio(); if (window.DAILY) DAILY.archive = false; }
  if (mode !== 'customization' && window.LS && typeof window.LS.stopPlay === 'function') window.LS.stopPlay();
  OPEN.clear();
  render();
  htScrollTo(0, 0);
}
function syncTopSeg() {
  const el = $('#topseg');
  if (!el) return;
  const tab = TAB_OF[S.mode];
  let opts = TOPSEG[tab], cur = S.mode;
  if (tab === 'report') { opts = [['cio', 'Grok'], ['chatgpt', 'ChatGPT']]; cur = (window.REPORT && REPORT.side) || 'cio'; }
  const show = !!opts;
  el.classList.toggle('hidden', !show);
  if (!show) return;
  const key = tab + ':' + opts.map(o => o[0]).join(',');
  if (el.dataset.key !== key) {
    el.dataset.key = key; el.dataset.tab = tab;
    el.innerHTML = opts.map(o => `<button type="button" role="tab" data-v="${o[0]}">${esc(o[1])}</button>`).join('');
  }
  el.querySelectorAll('button').forEach(b => { const on = b.dataset.v === cur; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
  if (!el.dataset.bound) {
    el.dataset.bound = '1';
    el.querySelectorAll('button[data-ef]').forEach(b => { b.innerHTML = evIco(b.dataset.ef === 'station' ? 'fast' : b.dataset.ef, 'efi', 20); });   // v93: shared icon definition
    el.addEventListener('click', ev => {
      const b = ev.target.closest('button[data-v]'); if (!b) return;
      if (el.dataset.tab === 'report') { if (window.setNewsSide) setNewsSide(b.dataset.v); return; }
      goMode(b.dataset.v);
    });
  }
}
/* Archive pills sit on the date row (v85): News and Team Daily Reports. */
function placeArchive() {
  const row = document.querySelector('header .toprow');
  const rpt = $('#rptarchive'), dly = $('#dailyarchive');
  const dailyReports = S.mode === 'daily' && window.DAILY && DAILY.view !== 'summary';
  if (rpt) { const home = $('#reporthead'); const want = S.mode === 'report' ? row : home; if (want && rpt.parentElement !== want) want.appendChild(rpt); }
  if (dly) { const home = $('#dailyhead'); const want = dailyReports ? row : home; if (want && dly.parentElement !== want) want.appendChild(dly); }
  if (row) row.classList.toggle('has-arch', S.mode === 'report' || dailyReports);
}

function setModeClass() {
  const auto = S.mode === 'automation';
  const report = S.mode === 'report';
  const control = S.mode === 'control';
  const customization = S.mode === 'customization';
  const app = $('#app');
  if (app) {
    app.classList.toggle('mode-auto', auto);
    app.classList.toggle('mode-report', report);
    app.classList.toggle('mode-control', control);
    app.classList.toggle('mode-customization', customization);
    app.classList.toggle('rpt-arch', !!(report && window.REPORT && REPORT.archive));
  }
  const rhead = $('#reporthead');
  if (rhead) rhead.classList.toggle('hidden', !report);
  const srcrow = $('#rptsrcrow');
  if (srcrow && !report) {
    srcrow.hidden = true;
    srcrow.classList.add('hidden');
  }
  const head = $('#autohead');
  if (head) {
    head.classList.toggle('hidden', !auto);
    const editing = auto && (AUTO.editing != null || AUTO.view !== 'list');
    head.classList.toggle('is-edit', !!editing);
    const back = $('#autoback');
    if (back) back.classList.toggle('hidden', !editing);
    const title = $('#autotitle');
    if (title) title.textContent = auto ? autoTitle() : 'Automations';
  }
  if (typeof setControlChrome === 'function') setControlChrome();
  if (typeof setDailyChrome === 'function') setDailyChrome();
  if (typeof setTripsChrome === 'function') setTripsChrome();
  if (TAB_OF[S.mode]) localStorage.setItem('ht_tab_' + TAB_OF[S.mode], S.mode);
  syncTopSeg();
  placeArchive();
  if (app) {
    app.classList.toggle('tab-saving', TAB_OF[S.mode] === 'saving');
    app.classList.toggle('tab-control', TAB_OF[S.mode] === 'control');
  }
  syncPCard();   // v123: card tint, --hh and the date-title fit follow every title/chrome change
  document.querySelectorAll('#tabbar button').forEach(b => {
    const on = b.dataset.mode === TAB_OF[S.mode];
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
}

function val(n, unit) {
  if (n == null || n === '–') return '–';
  const u = unit ? `<small>${esc(unit)}</small>` : '';
  return `${n}${u}`;
}
function kwhVal(v) {
  if (v == null) return '–';
  return val(fmtCom(v, v >= 1000 ? 0 : 1), 'kWh');
}


const EPA_WHMI = 430;

function daysWhmi(keys) {
  let kwh = 0, mi = 0;
  for (const k of keys) {
    const d = S.meta.days[k]; if (!d) continue;
    kwh += d.kwh || 0;
    mi += d.mi || 0;
  }
  return mi ? Math.round(kwh * 1000 / mi) : null;
}
function priorKeysBefore(startKey, nDays) {
  const [y, m, d] = startKey.split('-').map(Number);
  const start = new Date(y, m - 1, d);
  const keys = [];
  for (let i = nDays; i >= 1; i--) keys.push(keyOf(addDays(start, -i)));
  return keys;
}
/* v153: the Efficiency chip uses the same 30-day median as the "Below your normal" row.
   Prefer the server-computed figures in meta.eff_insight.rates / .before so the percentage and baseline cannot drift.
   Rule (same as eff_insights.RULE): median of per-day Wh/mi over the prior 30 calendar days, day itself excluded,
   only days with >= 5 mi; need >= 4 such days. */
function effRule() {
  const r = S.meta && S.meta.eff_insight && S.meta.eff_insight.rule;
  return { window: (r && r.window) || 30, min_mi: (r && r.min_mi) || 5, min_base_days: (r && r.min_base_days) || 4 };
}
function median(vals) {
  const v = vals.filter(x => x != null).slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
function fallbackBefore(day) {
  const rule = effRule();
  const keys = priorKeysBefore(day, rule.window);
  const vals = [];
  for (const k of keys) {
    const d = S.meta.days[k];
    if (!d || !(d.mi >= rule.min_mi)) continue;
    const w = d.mi ? Math.round((d.kwh || 0) * 1000 / d.mi) : null;
    if (w != null) vals.push(w);
  }
  if (vals.length < rule.min_base_days) return null;
  return { base: Math.round(median(vals)), base_n: vals.length };
}
function serverBefore(day) {
  const b = S.meta && S.meta.eff_insight && S.meta.eff_insight.before && S.meta.eff_insight.before[day];
  return (b && b.base != null) ? b : fallbackBefore(day);
}
function serverRate(day) {
  const r = S.meta && S.meta.eff_insight && S.meta.eff_insight.rates && S.meta.eff_insight.rates[day];
  return (r && r.base != null) ? r : null;
}
function rateFromRec(whmi, rec) {
  if (whmi == null || !rec || rec.base == null) return null;
  // Prefer the server's worse-positive pct when it was computed for this exact Wh/mi (the Day tile and row).
  const worse = (rec.pct != null && rec.whmi === whmi) ? rec.pct : Math.round((whmi - rec.base) * 100 / rec.base);
  const kind = worse === 0 ? 'typ' : (worse < 0 ? 'good' : 'high');
  const dir = worse <= 0 ? 'better' : 'worse';
  const short = worse === 0 ? '– 0%' : (worse < 0 ? `↑ ${-worse}%` : `↓ ${worse}%`);
  const vs = `${Math.abs(worse)}% ${dir} than your 30-day median (${rec.base})`;
  return { kind, pct: -worse, short, vs, baseline: rec.base };
}
function rateEff(whmi, baseline) {
  if (whmi == null || !baseline) return null;
  return rateFromRec(whmi, { base: baseline });
}
function rateVsEpa(whmi) {
  if (whmi == null) return null;
  const pct = Math.round((EPA_WHMI - whmi) * 100 / EPA_WHMI);
  const kind = pct === 0 ? 'typ' : (pct > 0 ? 'good' : 'high');
  const dir = pct >= 0 ? 'better' : 'worse';
  const short = pct === 0 ? '– 0%' : (pct > 0 ? `↑ ${pct}%` : `↓ ${Math.abs(pct)}%`);
  return { kind, pct, short, vs: `${Math.abs(pct)}% ${dir} than EPA`, baseline: EPA_WHMI, vsEpa: true };
}
function currentEffRate(whmi, keys) {
  if (whmi == null) return null;
  if (S.view === 'day' && keys && keys.length === 1) {
    const r = serverRate(keys[0]);
    if (r) return rateFromRec(whmi, r);
    const mi = ((S.meta.days[keys[0]] || {}).mi) || 0;
    if (mi < effRule().min_mi) return rateVsEpa(whmi);   // tiny days: don't judge against the median
    const b = serverBefore(keys[0]);
    if (b) return rateFromRec(whmi, b);
    return rateVsEpa(whmi);   // fewer than 4 baseline days
  }
  const b = keys && keys[0] ? serverBefore(keys[0]) : null;
  return b ? rateFromRec(whmi, b) : rateVsEpa(whmi);
}
function rateForDayKey(k) {
  const x = S.meta.days[k] || {};
  const mi = x.mi || 0;
  const whmi = mi ? Math.round((x.kwh || 0) * 1000 / mi) : null;
  if (whmi == null) return null;
  const r = serverRate(k);
  if (r) return rateFromRec(whmi, r);
  if (mi < effRule().min_mi) return null;   // tiny days: show Wh/mi, no judgment chip
  const b = serverBefore(k);
  return b ? rateFromRec(whmi, b) : null;
}
function periodBaseline(keys) {
  if (!keys || !keys.length) return null;
  const b = serverBefore(keys[0]);
  return b ? b.base : null;
}
function effChipHtml(rate) {
  if (!rate) return '';
  return `<div class="eff-gap"><span class="eff-chip ${rate.kind}" title="${esc((rate.vs || rate.short) + ' · EPA ' + EPA_WHMI + ' Wh/mi')}">${esc(rate.short)}</span></div>`;
}
/* v155: tile tint follows the same rate the chip uses, so they cannot disagree.
   worse (kind=high, orange ↓) → .eff-worse yellow; better or equal (good/typ) → .eff-better green.
   No comparison at all (no Wh/mi) → .hi-eff only, same mint as neighboring tiles. */
function effTileClass(rate) {
  if (!rate) return 'hi-eff';
  return 'hi-eff ' + (rate.kind === 'high' ? 'eff-worse' : 'eff-better');
}
function effNoteText(whmi, keys, kind) {
  const parts = [];
  const rate = currentEffRate(whmi, keys);
  if (rate) {
    if (rate.vsEpa) parts.push(`${rate.short} vs EPA ${EPA_WHMI} Wh/mi`);
    else parts.push(`${rate.short} vs your 30-day median (${rate.baseline}) · EPA ${EPA_WHMI} Wh/mi`);
  } else if (whmi != null) {
    parts.push(`EPA ${EPA_WHMI} Wh/mi`);
  }

  const from = S.meta.energy_from;
  if (from) parts.push(`Parked drain starts ${fmtMd(from)}${kind === 'week' ? ', when telemetry began' : ''}`);
  return parts.join(' · ');
}

/* v164: Energy-page footnote explaining how the Efficiency tile and "below normal" card are judged.
   Wording matches eff_insights.RULE and currentEffRate / effTileClass (verified 2026-12-02). */
function setEffDef() {
  const main = document.getElementById('main');
  if (!main) return;
  const old = main.querySelector('.effdef');
  if (!energyMode()) { if (old) old.remove(); return; }
  if (old) return;
  main.insertAdjacentHTML('beforeend', `<section class="effdef" aria-labelledby="effdef-t">
    <h3 id="effdef-t">How efficiency is judged</h3>
    <p>Efficiency is Wh/mi (watt-hours per mile). Lower is better.</p>
    <p>Each day is compared with your own normal: the median of the prior 30 days, not counting that day. Only days with at least 5 miles driven count, and the baseline needs at least 4 of them (4 to 6 is labelled “limited baseline”).</p>
    <p>The Efficiency tile is yellow, with an orange down chip, when Wh/mi is above that median. It’s green when you’re better or equal (the chip is grey at 0%). A day is called “below normal” — and shows likely reasons — when it’s at least 15% above the median.</p>
    <p>If the day has under 5 miles, or there aren’t 4 baseline days, the tile is compared with the EPA rating of 430 Wh/mi. With no miles at all, it stays neutral (no chip). Week, Month and Year use the 30-day median from before the period’s first day, or EPA if that baseline is too thin.</p>
    <p>On a below-normal day, likely reasons are listed with any measured impact first: heating or A/C, climbing, colder-than-usual temperature, highway speed, and short trips. Wind, rain, tire pressure and load aren’t measured.</p>
  </section>`);
}

function setEffNote(text) {
  let el = document.getElementById('effnote');
  if (!el) {
    el = document.createElement('div');
    el.id = 'effnote';
    el.className = 'cap effnote';
    const sum = document.getElementById('summary');
    sum.insertAdjacentElement('afterend', el);
  }
  if (text) { el.hidden = false; el.classList.remove('reserve'); el.textContent = text; }
  else { el.hidden = true; el.textContent = ''; el.classList.toggle('reserve', S.view === 'month'); }
}

/* v152: Energy > Day, low days only. The server (eff_insights.py) decides which days are below normal and why, from stored data,
   and ships it in the encrypted meta as meta.eff_insight.days[YYYY-MM-DD]; this only renders it. Collapsed by default. */
const EFL_CHEV = '<svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
function effInsightFor(keys) {
  if (S.view !== 'day' || !energyMode() || !keys || keys.length !== 1) return null;
  const ei = S.meta && S.meta.eff_insight;
  return (ei && ei.days && ei.days[keys[0]]) || null;
}
function effInsightHtml(r, open) {
  const li = (x, i) => `<li class="efl-r"><span class="efl-n">${i + 1}</span><div class="efl-rb"><div class="efl-rt">${esc(x.title)}${x.est ? ' <span class="efl-est">est.</span>' : ''}${x.impact ? `<span class="efl-imp">+${x.impact} Wh/mi</span>` : ''}</div><p>${esc(x.detail)}</p></div></li>`;
  const reasons = r.none
    ? `<div class="efl-none"><b>${esc(r.none_text)}</b>${r.none_detail ? `<p>${esc(r.none_detail)}</p>` : ''}</div>`
    : `<ol class="efl-list">${r.reasons.map(li).join('')}</ol>` +
      (r.explained ? `<p class="efl-exp">The measured causes add up to about ${r.explained.whmi} of the +${r.excess} Wh/mi gap (est.).</p>` : '');
  const note = r.note ? `<p class="efl-note">${esc(r.note.text)}</p>` : '';
  const rule = `Below normal = at least 15% above the median of your daily Wh/mi over the prior 30 days (days under 5 mi are ignored)${r.limited ? `; only ${r.base_n} days of history, so this baseline is limited` : ''}.`;
  return `<button type="button" class="efl-head" id="efl-head" aria-expanded="${open}" aria-controls="efl-body">
    <span class="efl-ico">${GAUGE_ICO}</span>
    <span class="efl-ht"><span class="efl-h1">Below your normal</span><span class="efl-h2">${r.pct}% above your 30-day median (${r.base} Wh/mi)${r.limited ? ' · limited baseline' : ''}</span></span>
    <span class="efl-cta">${open ? 'Hide' : 'Why &amp; tips'}</span>${EFL_CHEV}
  </button>
  <div class="efl-body" id="efl-body"${open ? '' : ' hidden'}>
    <div class="efl-sec">Likely reasons</div>${reasons}${note}
    <div class="efl-sec">How to improve</div>
    <ul class="efl-tips">${r.tips.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
    <p class="efl-foot">${esc(r.not_measured)} Reasons come from stored truck data and the attribution marked est. is an estimate. ${esc(rule)}</p>
  </div>`;
}
function setEffInsight(keys) {
  let el = document.getElementById('efflow');
  const r = effInsightFor(keys);
  if (!r) { if (el) { el.hidden = true; el.innerHTML = ''; } return; }
  if (!el) {
    el = document.createElement('section');
    el.id = 'efflow';
    el.className = 'efflow';
    const sc = document.getElementById('statcard');
    sc.insertAdjacentElement('afterend', el);
    el.addEventListener('click', ev => {
      if (!ev.target.closest('#efl-head')) return;
      S.effOpen = !S.effOpen;
      const rr = effInsightFor(keysForCur());
      if (rr) { el.innerHTML = effInsightHtml(rr, !!S.effOpen); }
    });
  }
  el.hidden = false;
  el.innerHTML = effInsightHtml(r, !!S.effOpen);
}
function keysForCur() { const [a, b] = periodRange(); return rangeKeys(a, b); }

function renderSummary() {
  const [a, b] = periodRange();
  const keys = rangeKeys(a, b);
  const t = sumDays(keys);
  const en = energySum(keys);
  const whmi = t.mi ? Math.round(t.kwh * 1000 / t.mi) : null;
  let tiles;
  if (!energyMode()) {
    const mi = t.mi >= 1000 ? fmtCom(t.mi, 0) : fmtCom(t.mi, 1);
    tiles = [
      { k: `${WHEEL} Miles`, v: val(mi, 'mi'), cls: '' },
      { k: `${ELEC_ICO} Electric Cost`, v: val(money(t.elec)), cls: '' },
      { k: `${PUMP_ICO} Gas Cost`, v: val(money(t.gas)), cls: '' },
      { k: `${DBADGE} Saved`, v: val(money(t.save)), cls: 'hi-save' },   // v121: tinted inner tile on the indigo card
    ];
  } else {
    const effRate = currentEffRate(whmi, keys);
    tiles = [
      { k: `${BOLT_ICO} Energy`, v: kwhVal(en.total), cls: '' },
      { k: `${WHEEL} Driving`, v: kwhVal(en.driving), cls: '' },
      { k: `${PARK_ICO} Parked`, v: en.known ? kwhVal(en.parked) : 'n/a', cls: '' },
      { k: `${GAUGE_ICO} Efficiency`, v: whmi != null ? val(whmi, 'Wh/mi') : '–', cls: effTileClass(effRate), mid: effChipHtml(effRate) },
    ];
  }
  $('#summary').innerHTML = tiles.map(x =>
    `<div class="stat ${x.cls}"><div class="k">${x.k}</div><div class="v">${x.v}</div><div class="stat-foot">${x.mid || ''}</div></div>`
  ).join('');
  const sc = document.getElementById('statcard');   // v121: one big glow card around the stat row (+ Energy note)
  syncPCard();   // v122: tabs + date row are the top of the same glow card
  fitStats();
  const kind = S.view;
  setEffNote(energyMode() && whmi != null ? effNoteText(whmi, keys, kind) : '');
  setEffInsight(keys);   // v152
}

/* v121: auto-shrink stat tile labels/values that would clip (long Year totals like $1283.18, "Electric Cost" at 360).
   Steps the font down 0.5px at a time until the text fits its tile; never below 14px (value) / 10.5px (label). */
/* v122: #pcard (period tabs + date row, inside the sticky header) and #statcard (tiles + note) render as ONE glow card.
   The glow is drawn in page px from the top of #pcard; #statcard offsets it by --hh so the gradient is continuous.
   The header stays sticky as before; once scrolled, the pinned top part gets rounded bottom corners (.stuck). */
function syncPCard() {
  const pc = document.getElementById('pcard'), sc = document.getElementById('statcard'), app = document.getElementById('app');
  if (!pc || !app) return;
  // v123: tint per page — Savings indigo, Energy teal, News umber, Team Daily Reports slate
  const tint = S.mode === 'report' ? 'glow-umber' : S.mode === 'daily' ? (window.DAILY && DAILY.view === 'summary' ? 'glow-slate' : 'glow-indigo') :   /* v125: Daily day card indigo */ energyMode() ? 'glow-teal' : 'glow-steel';   // v124: Savings steel (was indigo)
  [pc, sc].forEach(n => { if (!n) return; ['glow-indigo', 'glow-steel', 'glow-teal', 'glow-umber', 'glow-slate'].forEach(c => n.classList.toggle(c, c === tint)); });
  // v123: long week titles (e.g. "Oct 27 – Nov 2, 2026") shrink so the › arrow never runs under the Archive pill
  const row = pc.querySelector('.toprow'), dr = row && row.querySelector('.daterow'), t = document.getElementById('title');
  if (t) { t.style.fontSize = ''; if (row.classList.contains('has-arch') && dr) {
    const arch = row.querySelector('.rpt-archive:not(.hidden)');
    let fs = parseFloat(getComputedStyle(t).fontSize), n = 0;
    const over = () => arch && arch.offsetParent && dr.lastElementChild.getBoundingClientRect().right > arch.getBoundingClientRect().left - 2;
    while (over() && fs > 15 && n++ < 20) { fs -= 0.5; t.style.fontSize = fs + 'px'; }
  } }
  const h = pc.getBoundingClientRect().height;
  if (h) app.style.setProperty('--hh', Math.round(h) + 'px');
  pc.classList.toggle('stuck', htScrollY() > 4);
}
window.syncPCard = syncPCard;
/* v165: capture phase so it also sees the framed desktop card (#app) scrolling, not just the window */
document.addEventListener('scroll', () => { const pc = document.getElementById('pcard'); if (pc) pc.classList.toggle('stuck', htScrollY() > 4); }, { passive: true, capture: true });
window.addEventListener('resize', () => syncPCard());

function fitStats() {
  const root = document.getElementById('summary');
  if (!root) return;
  const fit = (el, min) => {
    el.style.fontSize = ''; el.style.letterSpacing = '';
    let fs = parseFloat(getComputedStyle(el).fontSize), n = 0;
    while (el.scrollWidth > el.clientWidth + 0.5 && fs > min && n++ < 40) { fs -= 0.5; el.style.fontSize = fs + 'px'; }
  };
  const vs = [];
  root.querySelectorAll('.stat').forEach(t => {
    const k = t.querySelector('.k'), v = t.querySelector('.v');
    if (k) fit(k, 10.5);
    if (v) { fit(v, 14); vs.push(v); }
  });
  // v121: one value size per row (the smallest needed), so a long total doesn't leave mismatched numbers
  const shrunk = vs.filter(v => v.style.fontSize);
  if (shrunk.length) { const m = Math.min(...shrunk.map(v => parseFloat(v.style.fontSize))); vs.forEach(v => { v.style.fontSize = m + 'px'; }); }
}
let fitStatsT = 0;
window.addEventListener('resize', () => { clearTimeout(fitStatsT); fitStatsT = setTimeout(fitStats, 120); });
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitStats());

function featureRows(feats, tone) {
  return (feats || []).filter(f => f.id !== 'elevation').map(f => {
    const name = FEAT_LABEL[f.id] || f.id;
    const zero = !f.kwh;
    const neg = f.kwh < 0;
    const width = Math.min(100, Math.abs(f.pct));
    const kwh = `${neg ? '−' : ''}${fmtKwh(Math.abs(f.kwh))}<small>kWh</small>`;
    const share = zero ? '' : `<span class="fdot">·</span><small class="fshare">${neg ? '−' : ''}${Math.abs(f.pct)}% of total</small>`;
    const tag = (!zero && f.src === 'estimated') ? '<small class="ftag">est</small>' : (!zero && f.src === 'measured') ? '<small class="ftag meas">meas</small>' : '';
    return `<div class="feat ${tone}${zero ? ' zero' : ''}${neg ? ' neg' : ''}">
      <span class="fico">${ico(f.id)}</span>
      <div class="fn">${esc(name)}${tag}</div>
      <div class="fk">${kwh}${share}</div>
      <div class="fbar" aria-hidden="true"><i class="${neg ? 'neg' : ''}" style="width:${width}%"></i></div>
    </div>`;
  }).join('');
}
function featStartsLabel() {
  const d = S.meta && S.meta.feature_from;
  if (!d) return 'Feature data is not available yet';
  const [y, m, da] = d.split('-').map(Number);
  const pretty = new Date(y, m - 1, da).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return 'Feature data starts ' + pretty;
}
function featureNotes(real, feats) {
  if (!real) return `<div class="exnote">${esc(featStartsLabel())}</div>`;
  const hasEst = (feats || []).some(f => f.src === 'estimated');
  return `<div class="exsub">Share of this period's feature energy${hasEst ? ' · est = estimated from feature status and pack power' : ''}</div>`;
}
function featureBox(id, feats, tone) {
  const real = !!(feats && feats.length);
  const open = OPEN.has(id);
  return `<div class="fbox${open ? ' open' : ''}${energyMode() ? ' glow-teal' : ''}" data-id="${esc(id)}">
    <button type="button" class="fhd" aria-expanded="${open ? 'true' : 'false'}">
      ${FEAT_ICO}<span class="fl">Feature energy usage</span>${CHEV}
    </button>
    <div class="fbody">
      ${featureNotes(real, feats)}
      ${real ? featureRows(feats, tone) : ''}
    </div>
  </div>`;
}
function sumFeats(items) {
  const acc = {};
  for (const it of items || []) {
    for (const f of (it.feats || []).filter(x => x.id !== 'elevation')) {
      const a = acc[f.id] || { id: f.id, kwh: 0, n: 0, measured: 0 };
      a.kwh += f.kwh || 0;
      a.n += 1;
      if (f.src === 'measured') a.measured += 1;
      acc[f.id] = a;
    }
  }
  const list = Object.values(acc);
  const tot = list.reduce((s, f) => s + Math.max(0, f.kwh), 0);
  const out = list.filter(f => Math.abs(f.kwh) >= 0.005).map(f => ({
    id: f.id,
    kwh: Math.round(f.kwh * 1000) / 1000,
    pct: tot ? Math.round(100 * Math.abs(f.kwh) / tot) : 0,
    src: f.measured === f.n ? 'measured' : 'estimated',
  }));
  const s = out.filter(f => f.id !== 'elevation').reduce((n, f) => n + f.pct, 0);
  if (out.length && s !== 100) {
    let i = 0;
    for (let j = 1; j < out.length; j++) if (out[j].id !== 'elevation' && Math.abs(out[j].kwh) > Math.abs(out[i].kwh)) i = j;
    if (out[i] && out[i].id !== 'elevation') out[i].pct += (100 - s);
  }
  return out;
}
function itemsInKeys(keys) {
  const set = new Set(keys);
  const trips = [], parked = [];
  const yms = new Set(keys.map(k => k.slice(0, 7)));
  for (const ym of yms) {
    const m = S.months[ym]; if (!m) continue;
    for (const t of (m.trips || [])) if (set.has(dayKeyTs(t.s))) trips.push(t);
    for (const p of (m.parked || [])) {
      if (set.has(dayKeyTs(p.s)) || set.has(dayKeyTs((p.e || p.s) - 1))) parked.push(p);
    }
  }
  return { trips, parked };
}
function periodFeatureBox(id, keys, parkedNote) {
  const { trips, parked } = itemsInKeys(keys || []);
  const dFeats = sumFeats(trips);
  const pFeats = sumFeats(parked);
  const real = dFeats.length + pFeats.length > 0;
  const open = OPEN.has(id);
  const body = real
    ? `${featureNotes(true, dFeats.concat(pFeats))}
      <div class="exsec">While driving</div>
      ${dFeats.length ? featureRows(dFeats, 'trip') : '<div class="exsub">No driving in this period</div>'}
      <div class="exsec">While parked${parkedNote ? ` · ${esc(parkedNote)}` : ''}</div>
      ${pFeats.length ? featureRows(pFeats, 'parked') : '<div class="exsub">No parked use in this period</div>'}`
    : featureNotes(false);
  return `<div class="fbox${open ? ' open' : ''}${energyMode() ? ' glow-teal' : ''}" data-id="${esc(id)}">
    <button type="button" class="fhd" aria-expanded="${open ? 'true' : 'false'}">
      ${FEAT_ICO}<span class="fl">Feature energy usage</span>${CHEV}
    </button>
    <div class="fbody">${body}</div>
  </div>`;
}

function fsdRow(t) {
  if (!t.fsd) return '';
  return `<div class="fsdbar"><span>FSD</span><div class="fb"><div style="width:${t.fsd.pct}%"></div></div><b>${t.fsd.pct}%</b><span class="of">${num(t.fsd.mi, 0)} of ${num(t.mi, 0)} mi</span></div>`;
}
function routeBox(t) {
  const hasMap = (t.route && t.route.length > 1) || (t.gps && t.gps.length > 1);
  if (!hasMap) return '';
  return `<div class="routebox"><button type="button" class="maptoggle" aria-expanded="false">${MAP_ICO}<span class="ml">Show route &amp; playback</span>${CHEV}</button><div class="rbody"><div class="rinner"><div class="map" id="map-${t.id}"></div></div></div></div>`;
}
function costRow(t) {
  return `<div class="cost">
    <div class="row">
      <span>${ELEC_ICO} ${money(t.elec)}${t.cest ? '<span class="tag"> est</span>' : ''}</span>
      <span class="pump">${PUMP_ICO} ${money(t.gas)}</span>
      <span class="g">${DBADGE} ${money(t.save)}<span class="sv">saved</span></span>
    </div>
    <div class="cap ratecap">${t.rate ? '$' + t.rate.toFixed(3) + '/kWh' : ''} · premium ${t.gp ? '$' + t.gp.toFixed(2) + '/gal' : ''} ${esc(t.garea || '')} · ${S.meta.mpg} mpg</div>
  </div>`;
}
function statBoxes(cells) {
  return `<div class="tg">${cells.map(c => `<div${c.cls ? ` class="${c.cls}"` : ''}><b>${c.v}</b><span>${esc(c.k)}</span></div>`).join('')}</div>`;
}
function batLabel(a, b) {
  const ok = v => v != null && v !== '' && !isNaN(+v);
  const ri = v => ok(v) ? String(Math.round(+v)) : '–';
  const txt = (!ok(a) && !ok(b)) ? '–' : `${ri(a)}% → ${ri(b)}%`;
  return `${BAT_STAT_ICO}<span class="batn">${txt}</span>`;
}

function tripCard(t, idx, total) {
  TRIPS[t.id] = t;
  const n = idx + 1;
  const dur = (t.min != null ? t.min + ' min' : fmtSpan(t.s, t.e));
  const right = energyMode()
    ? `<span>${esc(dur)}</span><span>${t.mi >= 10 ? num(t.mi, 1) : num(t.mi, 2)} mi</span>`
    : `<span>${esc(dur)}</span>`;
  const when = `${timeTs(t.s)}${t.est ? '<span class="tag"> ~start</span>' : ''} – ${timeTs(t.e)}`;
  const featId = 'trip-' + t.id;
  return `<div class="card trip" data-trip="${t.id}">
    <div class="hd">
      <span class="badge trip">${TRIP_ICO} Trip ${n}/${total}</span>
      <span class="when">${when}</span>
      <span class="right">${right}</span>
    </div>
    <div class="rt"><div>${esc(t.from)}</div><div>${esc(t.to)}</div></div>
    ${statBoxes([
      { v: num(t.mi, 2), k: 'mi' },
      { v: batLabel(t.soc0, t.soc1), k: 'battery', cls: 'batcell' },
      { v: num(t.kwh, 2), k: 'kWh' },
      { v: t.whmi ?? '–', k: 'Wh/mi' },
    ])}
    ${energyMode() ? '' : costRow(t)}
    ${energyMode() ? '' : fsdRow(t)}
    ${energyMode() ? featureBox(featId, t.feats, 'trip') : ''}
    ${energyMode() ? '' : routeBox(t)}
  </div>`;
}

function chargeInfoLine(it) {
  const bits = [];
  if (it.volts && it.amps != null) bits.push(`${Math.round(it.volts)} V · ${it.amps} A`);
  else if (it.volts) bits.push(`${Math.round(it.volts)} V`);
  else if (it.amps != null) bits.push(`${it.amps} A`);
  if (it.cost != null) bits.push(money(it.cost));
  if (it.mi != null && it.mi > 0) bits.push('+' + num(it.mi, it.mi >= 10 ? 0 : 1) + ' mi');
  return bits.join(' · ');
}
function stationBadgeClass(st) {
  if (!st) return 'pub';
  if (st.match === 'home' || /home/i.test(st.badge || '')) return 'home';
  if ((st.network || '').toLowerCase() === 'tesla' || /supercharger/i.test(st.badge || '')) return 'tesla';
  return 'pub';
}
function stationTitle(it) {
  const st = it.station;
  if (!st || !st.badge) return '';
  const chip = `<span class="stn-badge ${stationBadgeClass(st)}">${esc(st.badge)}</span>`;
  const name = st.site_name || '';
  const nameHtml = (st.match === 'home' || !name || name === st.badge) ? '' : `<span class="stn-name">${esc(name)}</span>`;
  return `<div class="stn-title">${chip}${nameHtml}</div>`;
}
function stationWhere(it, info) {
  const st = it.station;
  const label = (st && st.label) || it.label || it.where || 'Charger';
  let addr = (st && (st.address || st.official_address)) || it.where || '';
  if (st && st.match === 'home' && (!addr || addr === 'Home' || addr === label)) addr = '';
  if (st && addr && (addr === label || addr === st.badge)) addr = '';
  // If we have a station title, don't repeat the label as the address line.
  const showAddr = !!(addr && !(st && st.badge && addr === st.label));
  if (!st || !st.badge) {
    return `<div class="where">${esc(label)}${info ? `<span class="chinfo"> · ${esc(info)}</span>` : ''}</div>`;
  }
  if (!showAddr && !info) return '';
  return `<div class="where">${showAddr ? esc(addr) : ''}${info ? `${showAddr ? '<span class="chinfo"> · ' : '<span class="chinfo">'}${esc(info)}</span>` : ''}</div>`;
}
function stationMeta(it) {
  const st = it.station;
  if (!st) return '';
  const bits = [];
  if (st.stalls) bits.push(st.stalls + (st.gen ? ' ' + st.gen : '') + ' stall' + (st.stalls === 1 ? '' : 's'));
  else if (st.gen) bits.push(st.gen);
  if (st.max_kw) bits.push(st.max_kw + '\u00a0kW max');
  if (st.connector) bits.push(st.connector);
  if (st.peak_kw != null) bits.push('peak ' + num(st.peak_kw, st.peak_kw >= 10 ? 0 : 1) + '\u00a0kW');
  if (st.match_note) bits.push(st.match_note);
  if (!bits.length) return '';
  return `<div class="stn-meta">${esc(bits.join(' · '))}</div>`;
}
/* v99: the red Station category = high-power DC fast charging. Signals, best first:
   1) the session's DC flag (charges[].dc, attached to the slice as c.dc); 2) power (peak or average ≥ 50 kW);
   3) station network/name. Home and slow public Level 2 sessions stay under the green Charger filter. */
const FAST_NET = /supercharger|\btesla\b|evgo|electrify america|ionna|mercedes[- ]benz hpc|\bhpc\b|walmart|circle k|pilot|flying j|bp pulse|shell recharge|rivian adventure|\bdcfc\b|dc fast/i;
function isHomeCharge(c) { return c.station ? stationBadgeClass(c.station) === 'home' : c.kind === 'home'; }
function isFastCharge(c) {
  if (!c || isHomeCharge(c)) return false;
  if (c.dc === 1 || c.dc === true) return true;
  if (c.dc === 0 || c.dc === false) return false;
  const pk = Math.max((c.station && c.station.peak_kw) || 0, c.kw || 0);
  if (pk >= 50) return true;
  if (pk > 0) return false;   // measured, and below DC fast-charge power
  const st = c.station || {};
  return FAST_NET.test([st.network, st.badge, st.label, st.site_name, c.where, c.label].filter(Boolean).join(' '));
}
const isPublicCharge = isFastCharge;   // v98 name, kept for the call sites
/* v111: keep a reference to the filter: it now lives inside #main (Timeline row), which is re-rendered */
const efEl = () => (window._efEl = window._efEl || document.getElementById('efilter'));
/* the Timeline section label; in Energy (day/week/month) it carries the filter, right-aligned */
const tlSec = () => energyMode() ? `<div class="tl-sec tl-sechd"><span>Timeline</span><span class="efslot"></span></div>` : `<div class="tl-sec">Timeline</div>`;
function placeEFilter() {
  const el = efEl(); if (!el) return;
  const slot = document.querySelector('#main .efslot');
  if (slot && !el.classList.contains('hidden')) { if (el.parentElement !== slot) slot.appendChild(el); }
  else { const row = document.querySelector('header .toprow'); if (row && el.parentElement !== row) row.insertBefore(el, row.firstChild); }
}
function setStationFilter(has) {
  const el = efEl(), b = el && el.querySelector('button[data-ef="station"]');
  if (!b) return;
  b.classList.toggle('hidden', !has);
  el.classList.toggle('has-station', has);
  const row = document.querySelector('header .toprow'); if (row) row.classList.toggle('has-station', has);
}
function chargeCard(it) {
  const ongoing = !!it.open;
  const when = `${timeTs(it.s)} – ${ongoing ? 'now' : timeTs(it.e)}`;
  const dur = fmtSpan(it.s, it.e);
  const added = it.added != null ? it.added : it.kwh;
  const kw = it.kw != null ? num(it.kw, 1) : '–';
  const info = chargeInfoLine(it);
  const right = ongoing
    ? `<span>${esc(dur)}</span><span>Charging</span>`
    : `<span>${esc(dur)}</span>`;
  return `<div class="card charge${ongoing ? ' live' : ''}">
    <div class="hd">
      <span class="badge chg${isFastCharge(it) ? ' pub' : ''}">${isFastCharge(it) ? evIco('fast') : PLUG_ICO} Charging</span>
      <span class="when">${esc(when)}</span>
      <span class="right">${right}</span>
    </div>
    ${stationTitle(it)}
    ${stationWhere(it, info)}
    ${stationMeta(it)}
    ${statBoxes([
      { v: added != null ? '+' + num(added, added >= 10 ? 1 : 2) : '–', k: 'kWh' },
      { v: batLabel(it.soc0, it.soc1), k: 'battery', cls: 'batcell' },
      { v: kw, k: 'avg kW' },
      { v: esc(dur), k: 'duration' },
    ])}
  </div>`;
}

function parkedCard(it) {
  const when = `${timeTs(it.s)} – ${timeTs(it.e)}`;
  const dur = fmtSpan(it.s, it.e);
  const featId = 'parked-' + it.s;
  return `<div class="card parked">
    <div class="hd">
      <span class="badge park">Parked</span>
      <span class="when">${esc(when)}</span>
      <span class="right"><span>${esc(dur)}</span></span>
    </div>
    ${statBoxes([
      { v: num(it.kwh, 2), k: 'kWh' },
      { v: batLabel(it.soc0, it.soc1), k: 'battery', cls: 'batcell' },
      { v: it.w != null ? fmtW(it.w) : '–', k: 'W' },
      { v: it.kwh_day != null ? num(it.kwh_day, 1) : '–', k: 'kWh/day' },
    ])}
    ${energyMode() ? featureBox(featId, it.feats, 'parked') : ''}
  </div>`;
}

function setTitle() {
  const prev = $('#prev'), next = $('#next');
  if (S.mode === 'daily') { if (window.setDailyTitle) setDailyTitle(); setModeClass(); return; }
  if (S.mode === 'report') {
    const groups = (window.REPORT && REPORT.groups) || [];
    const w = (typeof weekOf === 'function' && weekOf()) || (groups[REPORT.gidx] && defaultWeek && defaultWeek(groups[REPORT.gidx])) || null;
    $('#title').textContent = ((w && w.window) || '').replace(/^([A-Z][a-z]{2}) (\d+) – \1 (\d+)/, '$1 $2 – $3');
    if (prev) prev.disabled = !groups.length || REPORT.archive || REPORT.gidx <= 0;
    if (next) next.disabled = !groups.length || REPORT.archive || REPORT.gidx >= groups.length - 1;
    if (typeof syncReportChrome === 'function') syncReportChrome();
    setModeClass();
    return;
  }
  if (prev) prev.disabled = false;
  if (next) next.disabled = false;
  const c = S.cur; let t;
  // v89: the Energy day row also holds the list filter, so the year is dropped there when it is the current year (fits at 360px).
  if (S.view === 'day') t = c.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });   // v100: same label on Savings and Energy
  else if (S.view === 'week') { const s = weekStart(c), e = addDays(s, 6); t = `${s.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${e.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`; }
  else if (S.view === 'month') t = `${MONTHS[c.getMonth()]} ${c.getFullYear()}`;
  else t = String(c.getFullYear());
  $('#title').textContent = t;
  document.querySelectorAll('#seg button').forEach(b => b.classList.toggle('on', b.dataset.v === S.view));
  syncEFilter();
  setModeClass();
}
/* v89: All / Charger / Trip toggles on the Energy day list (left edge of the date row). Default All, not persisted. */
function syncEFilter() {
  const el = efEl(), row = document.querySelector('header .toprow');
  if (!el) return;
  const show = S.mode === 'energy' && (S.view === 'day' || S.view === 'week' || S.view === 'month');   // v91: also filters the week/month timeline
  el.classList.toggle('hidden', !show);
  if (row) row.classList.remove('has-efilter');   // v111: the filter sits on the Timeline row, not above the date row
  placeEFilter();
  const cur = S.efilter || 'all';
  el.querySelectorAll('button[data-ef]').forEach(b => { const on = b.dataset.ef === cur; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  if (!el.dataset.bound) {
    el.dataset.bound = '1';
    el.querySelectorAll('button[data-ef]').forEach(b => { b.innerHTML = evIco(b.dataset.ef === 'station' ? 'fast' : b.dataset.ef, 'efi', 20); });   // v93: shared icon definition
    el.addEventListener('click', ev => {
      const b = ev.target.closest('button[data-ef]'); if (!b || b.dataset.ef === (S.efilter || 'all')) return;
      S.efilter = b.dataset.ef; render();
    });
  }
}

function viewMonthSaving() {
  const c = S.cur, first = new Date(c.getFullYear(), c.getMonth(), 1), last = new Date(c.getFullYear(), c.getMonth() + 1, 0);
  const start = weekStart(first), tk = keyOf(todayD());
  const monthKeys = rangeKeys(first, last);
  const tsum = sumDays(monthKeys);
  // One shared scale for the month: the highest gas $ is full bar height,
  // so a short-mileage day is visibly shorter than a long one.
  let barScale = 0;
  for (const mk of monthKeys) {
    const xd = S.meta.days[mk] || {};
    if ((xd.n || 0) > 0) barScale = Math.max(barScale, xd.gas || 0);
  }
  barScale = barScale || 0.01;
  let h = `<div class="dow">${DOW.map(d => `<div>${d[0]}</div>`).join('')}</div><div class="grid sgrid">`;
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i >= 35 && d.getMonth() !== c.getMonth()) break;
    const k = keyOf(d), inMon = d.getMonth() === c.getMonth();
    const x = S.meta.days[k] || {};
    const future = k > tk;
    const hasDrive = inMon && !future && (x.n || 0) > 0;
    h += `<div class="cell ${!inMon ? 'out' : ''} ${k === tk && inMon ? 'today' : ''}"${inMon ? ` data-day="${k}"` : ''}>`;
    h += `<div class="n">${d.getDate()}</div>`;
    if (hasDrive) {
      const elec = x.elec || 0, gas = x.gas || 0;
      const eH = Math.max(0, Math.min(100, Math.round(100 * elec / barScale)));
      const gH = Math.max(0, Math.min(100, Math.round(100 * gas / barScale)));
      h += `<div class="sbars" aria-hidden="true"><i class="sbar elec" style="height:${eH}%"></i><i class="sbar gas" style="height:${gH}%"></i></div>`;
      h += `<div class="s">${money(x.save || 0)}</div>`;
      if (x.mi) h += `<div class="m">${num(x.mi, 0)} mi</div>`;
    }
    h += '</div>';
  }
  h += '</div>';
  const avgs = [];
  const drivenDays = monthKeys.filter(k => (S.meta.days[k] || {}).n).length;
  if (drivenDays) {
    avgs.push(`<span>Avg <b>${money(tsum.save / drivenDays)}</b> saved/day driven</span>`);
    avgs.push(`<span><b>${money(tsum.elec / drivenDays)}</b> electric</span>`);
    avgs.push(`<span><b>${fmtCom(tsum.mi / drivenDays, 1)} mi</b>/day</span>`);
  }
  const cap = 'Bars = electric (green) vs gas (red) · green $ is what you saved · tap a day for trips';
  return `${h}
    ${avgs.length ? `<div class="avgs">${avgs.join('')}</div>` : ''}
    <p class="empty" style="padding:10px 0;font-size:12px">${esc(cap)}</p>`;
}

function viewWeekSaving() {
  const s = weekStart(S.cur); let h = '', mx = 0;
  for (let i = 0; i < 7; i++) mx = Math.max(mx, (S.meta.days[keyOf(addDays(s, i))] || {}).mi || 0);
  for (let i = 0; i < 7; i++) {
    const d = addDays(s, i), k = keyOf(d), x = S.meta.days[k] || {}, dc = `<div class="d"><span>${DOW[d.getDay()]}</span><b>${d.getDate()}</b></div>`;
    if (!x.n) { h += `<div class="row wrow nod" data-day="${k}">${dc}<div class="wm"><span class="none">No drives</span></div></div>`; continue; }
    const pct = x.fsdk ? Math.min(100, Math.round(100 * (x.fsd || 0) / x.fsdk)) : null, part = x.fsdk && x.fsdk < (x.mi || 0) - 0.05;
    const w = mx ? Math.max(0.15, (x.mi || 0) / mx) : 1;
    h += `<div class="row wrow" data-day="${k}">${dc}
    <div class="wm" style="--w:${w.toFixed(3)}"><span class="fl">FSD</span><div class="wtk"><div class="fb"><div style="width:${pct ?? 0}%"></div></div><b>${pct == null ? '–' : (part ? '~' : '') + pct + '%'}</b></div>
    <div class="wl"><span>${x.n} trip${x.n === 1 ? '' : 's'}</span><span>${num(x.mi || 0, 1)} mi</span></div></div>
    <div class="wc"><span>${ELEC_ICO} ${money(x.elec || 0)}</span><span class="pump">${PUMP_ICO} ${money(x.gas || 0)}</span><span class="g">${DBADGE} ${money(x.save || 0)}<span class="sv">saved</span></span></div></div>`;
  }
  return `<div class="wrows">${h}</div>`;   // v186: query container for the row layout (no mileage / cost overlap at any width)
}

// v188: Savings > Year starts at the first month with tracked data in that year (2026 -> Sep), so the empty
// pre-tracking months above it are left out. A year with no tracked data shows all 12 months as before.
function yearFirstTrackedMonth(y) {
  const p = `${y}-`; let first = 12;
  const note = m => { if (m >= 0 && m < 12 && m < first) first = m; };
  for (const ym of (S.meta.months || [])) if (typeof ym === 'string' && ym.startsWith(p)) note(+ym.slice(5, 7) - 1);
  for (const k in (S.meta.days || {})) {
    if (!k.startsWith(p)) continue;
    const d = S.meta.days[k] || {};
    if (d.n || d.mi || d.chg || d.elec || d.charge_added) note(+k.slice(5, 7) - 1);
  }
  return first === 12 ? 0 : first;
}

function viewYearSaving() {
  const y = S.cur.getFullYear(); let h = '<div class="year">';
  for (let m = yearFirstTrackedMonth(y); m < 12; m++) {
    const first = new Date(y, m, 1), last = new Date(y, m + 1, 0), t = sumDays(rangeKeys(first, last));
    let mini = DOW.map(d => `<i>${d[0]}</i>`).join('') + '<i></i>'.repeat(first.getDay());
    for (let d = 1; d <= last.getDate(); d++) { const x = S.meta.days[keyOf(new Date(y, m, d))]; mini += `<i class="${x && x.n ? 'has' : ''}">${d}</i>`; }
    h += `<div class="mon" data-month="${m}"><h3>${MONTHS[m].slice(0, 3)}</h3><div class="mini">${mini}</div>
      <div class="t"><span>${money(t.elec)} · ${num(t.mi, 0)} mi</span><span class="g">${money(t.save)}</span></div></div>`;
  }
  return h + '</div>';
}

function periodNote(kind, keys, en) {
  const from = S.meta.energy_from;
  const bits = [];
  // Parked-drain sentence is shown under the summary tiles with the efficiency rating.
  if (kind === 'week' || kind === 'month') {
    const na = keys.filter(k => {
      const d = S.meta.days[k];
      return d && d.n && !(d.parked_known);
    });
    if (na.length) {
      const names = na.map(k => {
        const [y, m, d] = k.split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: kind === 'week' ? 'short' : 'month', day: kind === 'month' ? 'numeric' : undefined });
      });
      bits.push(kind === 'week' ? `${names.join(' and ')} are driving only.` : `Earlier days show driving only.`);
    }
  }
  const today = keyOf(todayD());
  if (keys.includes(today)) {
    const d = S.meta.days[today] || {};
    const tot = (d.kwh || 0) + (d.parked_known ? (d.parked || 0) : 0);
    if (!d.n && d.parked_known && tot === 0 && (d.charge_added || 0) > 0) {
      const name = todayD().toLocaleDateString('en-US', { weekday: 'long' });
      bits.push(`${name} is today — charging, no use so far.`);
    }
  }
  if (kind === 'month') {
    const last = keys[keys.length - 1];
    const future = keys.filter(k => k > today);
    if (future.length) {
      const a = fmtMd(future[0]), b = fmtMd(future[future.length - 1]);
      bits.push(`${a}–${b.replace(/^[A-Za-z]+ /, '')} have no data yet.`);
    }
    void last;
  }
  if (kind === 'year') {
    const days = Object.keys(S.meta.days || {}).filter(k => k.startsWith(String(S.cur.getFullYear()))).sort();
    if (days.length) bits.unshift(`Trip data starts ${fmtMd(days[0])}.`);
    if (from && from.slice(0, 4) === String(S.cur.getFullYear())) {
      const before = [];
      for (let m = 0; m < 12; m++) {
        const ym = `${S.cur.getFullYear()}-${pad(m + 1)}`;
        const start = `${ym}-01`;
        if (start < from) {
          const has = days.some(k => k.startsWith(ym) && (S.meta.days[k] || {}).n);
          if (has) before.push(MONTHS[m]);
        }
      }
      if (before.length) bits.push(`So ${before.join(' and ')} ${before.length === 1 ? 'is' : 'are'} driving only.`);
    }
  }
  return bits.join(' ');
}


function dayStartTs(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).getTime() / 1000;
}
function monthRecsForTs(ts) {
  const recs = [];
  const seen = new Set();
  const d = new Date(ts * 1000);
  for (const off of [-1, 0, 1]) {
    const x = new Date(d); x.setDate(x.getDate() + off);
    const ym = `${x.getFullYear()}-${pad(x.getMonth() + 1)}`;
    if (seen.has(ym)) continue;
    seen.add(ym);
    if (S.months[ym]) recs.push(S.months[ym]);
  }
  return recs;
}
function socAtMidnight(ts) {
  const tol = 2;
  let found = null;
  for (const rec of monthRecsForTs(ts)) {
    for (const sl of rec.charge_slices || []) {
      if (Math.abs((sl.e || 0) - ts) <= tol && sl.soc1 != null) found = sl.soc1;
      if (Math.abs((sl.s || 0) - ts) <= tol && sl.soc0 != null) found = sl.soc0;
    }
    for (const p of rec.parked || []) {
      if (Math.abs((p.e || 0) - ts) <= tol && p.soc1 != null) found = p.soc1;
      if (Math.abs((p.s || 0) - ts) <= tol && p.soc0 != null) found = p.soc0;
    }
  }
  return found;
}
function socPctLabel(v) {
  return v == null || v === '' || isNaN(+v) ? 'n/a' : Math.round(+v) + '%';
}
async function ensureMonthsForKeys(keys) {
  const yms = new Set(keys.map(k => k.slice(0, 7)));
  for (const k of [keys[0], keys[keys.length - 1]]) {
    if (!k) continue;
    const [y, m, d] = k.split('-').map(Number);
    yms.add(keyOf(addDays(new Date(y, m - 1, d), -1)).slice(0, 7));
    yms.add(keyOf(addDays(new Date(y, m - 1, d), 1)).slice(0, 7));
  }
  for (const ym of yms) await month(ym);
}
function energyUseRow({ labelHtml, dataAttr, driving, parked, known, parked_w, charge, soc0, soc1, mx, mi, baseline }) {
  const tot = known ? driving + (parked || 0) : driving;
  // Longest consumption day fills 72% of the track, leaving room for charging on the same kWh scale.
  const FILL = 0.72;
  const scale = mx ? mx / FILL : 1;
  const used = tot + (charge || 0);
  const capped = used > scale + 0.05;
  const w = scale ? Math.min(1, used / scale) : 0;
  const denom = capped ? scale : (used || 1);
  const drvPct = denom ? (100 * driving / denom) : 0;
  const parkPct = known && denom ? (100 * (parked || 0) / denom) : 0;
  const chgPct = charge && denom ? (capped ? Math.max(0, 100 - drvPct - parkPct) : (100 * charge / denom)) : 0;
  const kwhDec = tot >= 100 ? 0 : 1;
  const label = known ? fmtCom(tot, kwhDec) : fmtCom(driving, kwhDec);
  const segs = `<i class="ed" style="width:${drvPct}%"></i>`
    + (known && parkPct ? `<i class="ep" style="width:${parkPct}%"></i>` : '')
    + (chgPct ? `<i class="ec${capped ? ' cap' : ''}" style="width:${chgPct}%"></i>` : '');
  const dDec = driving >= 100 ? 0 : 1;
  const pDec = (parked || 0) >= 100 ? 0 : 1;
  const cDec = charge >= 100 ? 0 : 1;
  const bits = [`<span class="ei drv">${WHEEL} ${fmtCom(driving, dDec)}</span>`];
  if (known) {
    const wBit = parked_w ? ` <span class="w">${fmtW(parked_w)} W</span>` : '';
    bits.push(`<span class="ei park">${PARK_ICO} ${fmtCom(parked || 0, pDec)}${wBit}</span>`);
  } else {
    bits.push(`<span class="ei park mute">${PARK_ICO} n/a</span>`);
  }
  if (charge) bits.push(`<span class="ei chg">${PLUG_ICO} +${fmtCom(charge, cDec)}</span>`);
  const whmi = mi ? Math.round(driving * 1000 / mi) : null;
  if (whmi != null) {
    const rate = baseline ? rateEff(whmi, baseline) : null;
    const cls = rate ? `ei eff ${rate.kind}` : 'ei eff';
    const chip = rate ? ` <span class="eff-chip ${rate.kind}">${esc(rate.short)}</span>` : '';
    bits.push(`<span class="${cls}"${rate ? ` title="${esc(rate.vs)}"` : ''}>${GAUGE_ICO} ${whmi} Wh/mi${chip}</span>`);
  }
  return `<div class="ewk" ${dataAttr || ''}>
    ${labelHtml}
    <div class="em" style="--w:${Math.max(0, w).toFixed(3)}">
      <div class="etk">
        <span class="ebat">${socPctLabel(soc0)}</span>
        <div class="ebars">
          <div class="etrack"><div class="estk${capped ? ' cap' : ''}"${capped ? ' title="Charging exceeds this scale"' : ''}>${segs}</div>${capped ? '<i class="earr"></i>' : ''}</div>
        </div>
        <span class="ebat end">${socPctLabel(soc1)}</span>
        <b class="et">${label}</b>
      </div>
      <div class="ecap">${bits.join('')}</div>
    </div>
  </div>`;
}

async function viewWeekEnergy() {
  const s = weekStart(S.cur);
  const keys = rangeKeys(s, addDays(s, 6));
  await ensureMonthsForKeys(keys);
  const en = energySum(keys);
  let mx = 0;
  const days = keys.map(k => {
    const dt = new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
    const x = S.meta.days[k] || {};
    const known = !!x.parked_known;
    const driving = x.kwh || 0;
    const parked = known ? (x.parked || 0) : null;
    const tot = known ? driving + (parked || 0) : driving;
    if (tot) mx = Math.max(mx, tot);
    const t0 = dayStartTs(k);
    const t1 = dayStartTs(keyOf(addDays(dt, 1)));
    return { k, dt, x, known, driving, parked, tot, charge: x.charge_added || 0, soc0: socAtMidnight(t0), soc1: socAtMidnight(t1) };
  });
  if (!mx) mx = 1;
  const rows = days.map(d => {
    const dc = `<div class="d"><span>${DOW[d.dt.getDay()]}</span><b>${d.dt.getDate()}</b></div>`;
    const emptyChg = !d.x.n && d.known && d.tot === 0 && d.charge > 0;
    if (emptyChg) {
      return `<div class="ewk nod" data-day="${d.k}">${dc}<div class="em"><span class="none chg-note">${PLUG_ICO} Charging · no use so far</span></div></div>`;
    }
    if (!d.x.n && d.tot === 0 && !d.charge) {
      return `<div class="ewk nod" data-day="${d.k}">${dc}<div class="em"><span class="none">No use</span></div></div>`;
    }
    return energyUseRow({
      labelHtml: dc,
      dataAttr: `data-day="${d.k}"`,
      driving: d.driving, parked: d.parked, known: d.known,
      parked_w: d.x.parked_w, charge: d.charge,
      soc0: d.soc0, soc1: d.soc1, mx, mi: d.x.mi || 0, baseline: (rateForDayKey(d.k) || {}).baseline,
    });
  }).join('');
  const from = fmtMd(S.meta.energy_from);
  const note = periodNote('week', keys, en);
  return `<div class="pcard">
    ${note ? `<div class="cap enote">${esc(note)}</div>` : ''}
    <div class="elist period">${rows}</div>
    ${periodFeatureBox('week-feat', keys, from ? 'from ' + from + ' only' : '')}
  </div>`;
}

function effGaugeSvg() {
  const r = 15, cx = 20, cy = 20, gap = 144;
  const a1 = (180 + gap / 2) * Math.PI / 180;
  const a2 = (180 - gap / 2) * Math.PI / 180;
  const x1 = cx + r * Math.sin(a1), y1 = cy - r * Math.cos(a1);
  const x2 = cx + r * Math.sin(a2), y2 = cy - r * Math.cos(a2);
  const d = `M ${x1.toFixed(3)} ${y1.toFixed(3)} A ${r} ${r} 0 1 1 ${x2.toFixed(3)} ${y2.toFixed(3)}`;
  return `<svg class="egsvg" viewBox="0 0 40 40" overflow="visible" aria-hidden="true"><path d="${d}" fill="none" stroke-width="3.1" stroke-linecap="round"/></svg>`;
}
function viewMonthEnergy() {
  const c = S.cur, first = new Date(c.getFullYear(), c.getMonth(), 1), last = new Date(c.getFullYear(), c.getMonth() + 1, 0);
  const start = weekStart(first), tk = keyOf(todayD());
  const monthKeys = rangeKeys(first, last);
  const en = energySum(monthKeys);
  let h = `<div class="dow">${DOW.map(d => `<div>${d[0]}</div>`).join('')}</div><div class="grid egrid">`;
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i >= 35 && d.getMonth() !== c.getMonth()) break;
    const k = keyOf(d), inMon = d.getMonth() === c.getMonth();
    const x = S.meta.days[k] || {};
    const future = k > tk;
    const mi = x.mi || 0;
    const driving = x.kwh || 0;
    const whmi = (inMon && !future && mi) ? Math.round(driving * 1000 / mi) : null;
    h += `<div class="cell ${!inMon ? 'out' : ''} ${k === tk && inMon ? 'today' : ''}"${inMon ? ` data-day="${k}"` : ''}>`;
    h += `<div class="n">${d.getDate()}</div>`;
    if (whmi != null) {
      const rate = rateForDayKey(k);
      const kind = rate ? rate.kind : '';
      h += `<div class="egauge${kind ? ' ' + kind : ''}">${effGaugeSvg()}<div class="eval">${whmi}</div><div class="eunit">Wh/mi</div>`;
      if (rate) h += `<span class="eff-chip ${rate.kind}" title="${esc(rate.vs)}">${esc(rate.short)}</span>`;
      h += `</div>`;
      if (mi) h += `<div class="m">${num(mi, 0)} mi</div>`;
    }
    h += '</div>';
  }
  h += '</div>';
  const avgs = [];
  const drivenDays = monthKeys.filter(k => (S.meta.days[k] || {}).n).length;
  const parkedDays = monthKeys.filter(k => (S.meta.days[k] || {}).parked_known);
  if (drivenDays) avgs.push(`<span>Avg <b>${fmtCom(en.driving / drivenDays, 1)} kWh</b>/day driven</span>`);
  if (parkedDays.length && en.known) avgs.push(`<span><b>${fmtCom(en.parked / parkedDays.length, 1)} kWh</b>/day parked since ${esc(fmtMd(S.meta.energy_from))}</span>`);
  if (en.whmi) avgs.push(`<span><b>${en.whmi} Wh/mi</b></span>`);
  const from = fmtMd(S.meta.energy_from);
  const cap = 'Gauge = Wh/mi vs your 30-day median · green better, orange worse · tap a day for trips';
  return `${h}
    ${avgs.length ? `<div class="avgs">${avgs.join('')}</div>` : ''}
    <p class="empty" style="padding:10px 0;font-size:12px">${esc(cap)}</p>
    ${periodFeatureBox('month-feat', monthKeys, from ? 'from ' + from + ' only' : '')}`;
}

async function viewYearEnergy() {
  const y = S.cur.getFullYear();
  const yearKeys = rangeKeys(new Date(y, 0, 1), new Date(y, 11, 31));
  await ensureMonthsForKeys(yearKeys);
  const en = energySum(yearKeys);
  let mx = 1;
  const months = [];
  for (let m = 0; m < 12; m++) {
    const first = new Date(y, m, 1), last = new Date(y, m + 1, 0);
    const keys = rangeKeys(first, last);
    const e = energySum(keys);
    const t = sumDays(keys);
    const has = t.n > 0 || e.driving > 0 || (e.known && e.parked > 0) || (e.charge_added || 0) > 0;
    if (has) mx = Math.max(mx, e.total || e.driving || 0);
    const soc0 = socAtMidnight(first.getTime() / 1000);
    const next = new Date(y, m + 1, 1);
    const soc1 = socAtMidnight(next.getTime() / 1000);
    months.push({ m, first, last, keys, e, t, has, soc0, soc1 });
  }
  const rows = months.map(mo => {
    const dc = `<div class="d" style="text-align:left;width:auto"><b style="font-size:16px">${MONTHS[mo.m].slice(0, 3)}</b></div>`;
    if (!mo.has) {
      return `<div class="ewk nod" data-month="${mo.m}">${dc}<div class="em"><span class="none">No data</span></div></div>`;
    }
    return energyUseRow({
      labelHtml: dc,
      dataAttr: `data-month="${mo.m}"`,
      driving: mo.e.driving, parked: mo.e.parked, known: mo.e.known,
      parked_w: mo.e.parked_w, charge: mo.e.charge_added || 0,
      soc0: mo.soc0, soc1: mo.soc1, mx, mi: mo.t.mi || 0, baseline: periodBaseline(mo.keys),
    });
  }).join('');
  const from = fmtMd(S.meta.energy_from);
  const note = periodNote('year', yearKeys, en);
  return `<div class="pcard">
    ${note ? `<div class="cap enote">${esc(note)}</div>` : ''}
    <div class="elist period">${rows}</div>
    ${periodFeatureBox('year-feat', yearKeys, from ? 'from ' + from + ' only' : '')}
  </div>`;
}

async function viewWeek() {
  const head = energyMode() ? await viewWeekEnergy() : viewWeekSaving();
  const ws = weekStart(S.cur);
  return head + tlSec() + await tlRange_(rangeKeys(ws, addDays(ws, 6)));
}
async function viewMonth() {
  const head = energyMode() ? viewMonthEnergy() : viewMonthSaving();
  const c = S.cur;
  return head + tlSec() + await tlRange_(rangeKeys(new Date(c.getFullYear(), c.getMonth(), 1), new Date(c.getFullYear(), c.getMonth() + 1, 0)));
}
function viewYear() { return energyMode() ? viewYearEnergy() : viewYearSaving(); }

const MAPS = {};
function pinEl(color, ring) {
  const d = document.createElement('div');
  d.style.cssText = `width:14px;height:14px;border-radius:50%;background:${color};border:3px solid ${ring};box-shadow:0 0 0 1px rgba(0,0,0,.5)`;
  return d;
}
function toggleMap(id) {
  const t = TRIPS[id], el = document.getElementById('map-' + id); if (!el) return;
  const box = el.closest('.routebox'), open = !box.classList.contains('open');
  box.classList.toggle('open', open);
  const mt = box.querySelector('.maptoggle');
  mt.classList.toggle('open', open); mt.setAttribute('aria-expanded', open);
  mt.querySelector('.ml').textContent = open ? 'Hide route' : 'Show route & playback';
  if (!open && PLAYERS[id]) PLAYERS[id].pause();
  if (!open || MAPS[id]) { if (MAPS[id]) setTimeout(() => MAPS[id].resize(), 350); return; }
  const line = ((t.route && t.route.length > 1) ? t.route : t.gps).map(p => [p[1], p[0]]);
  const gps = (t.gps || []).map(p => [p[1], p[0]]);
  const est = t.rsrc === 'estimated' || (!t.route && t.rsrc !== 'gps' && t.rsrc !== 'tessie');
  const all = line.concat(gps), bounds = new maplibregl.LngLatBounds(all[0], all[0]);
  all.forEach(c => bounds.extend(c));
  const m = new maplibregl.Map({ container: el, style: 'https://tiles.openfreemap.org/styles/dark', bounds,
    fitBoundsOptions: { padding: { top: 64, bottom: 30, left: 30, right: 30 } }, attributionControl: { compact: true }, cooperativeGestures: true, dragRotate: false, pitchWithRotate: false });
  const flags = (t.gps || []).map(p => p.length > 2 ? p[2] : null);
  const hasFsd = flags.some(f => f === 1);
  m.on('load', () => {
    const at = el.querySelector('.maplibregl-ctrl-attrib'); if (at) at.classList.remove('maplibregl-compact-show');
    const feats = [];
    if (hasFsd) {   // colour the GPS breadcrumb by FSD state
      let seg = [gps[0]], cur = flags[1] === 1;
      for (let i = 1; i < gps.length; i++) {
        const f = flags[i] === 1;
        if (f !== cur) { feats.push({ type: 'Feature', properties: { fsd: cur ? 1 : 0 }, geometry: { type: 'LineString', coordinates: seg } }); seg = [gps[i - 1]]; cur = f; }
        seg.push(gps[i]);
      }
      feats.push({ type: 'Feature', properties: { fsd: cur ? 1 : 0 }, geometry: { type: 'LineString', coordinates: seg } });
    } else feats.push({ type: 'Feature', properties: { fsd: 2 }, geometry: { type: 'LineString', coordinates: line } });   // no FSD data: neutral blue
    m.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: feats } });
    const paint = { 'line-color': ['match', ['get', 'fsd'], 1, '#3e8bff', 0, '#34c759', '#3e8bff'], 'line-width': ['case', ['==', ['get', 'fsd'], 1], 6, 5], 'line-opacity': .95 };
    if (est) paint['line-dasharray'] = [1.5, 1.5];
    m.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint });
  });
  if (hasFsd) for (let i = 1; i < gps.length; i++) {
    if (flags[i] === 1 && flags[i - 1] !== 1) new maplibregl.Marker({ element: pinEl('#3e8bff', '#152033') }).setLngLat(gps[i - 1]).setPopup(new maplibregl.Popup({ closeButton: false }).setText('FSD engaged (≈ within 1 mi)')).addTo(m);
    if (flags[i] !== 1 && flags[i - 1] === 1) new maplibregl.Marker({ element: pinEl('#f0b040', '#4b3510') }).setLngLat(gps[i - 1]).setPopup(new maplibregl.Popup({ closeButton: false }).setText('FSD off / took over (≈ within 1 mi)')).addTo(m);
  }
  const a = gps[0] || line[0], b = gps[gps.length - 1] || line[line.length - 1];
  new maplibregl.Marker({ element: pinEl('#c7ccd3', '#5a616b') }).setLngLat(a).setPopup(new maplibregl.Popup({ closeButton: false }).setText('Start · ' + timeTs(t.s))).addTo(m);
  new maplibregl.Marker({ element: pinEl('#ff5a4e', '#7a1c1c') }).setLngLat(b).setPopup(new maplibregl.Popup({ closeButton: false }).setText('End · ' + timeTs(t.e))).addTo(m);
  const note = document.createElement('div'); note.className = 'mapnote';
  if (hasFsd) note.innerHTML = '<span style="color:var(--fsd)">━ FSD</span> &nbsp;<span style="color:var(--grn)">━ manual</span> &nbsp;<span style="color:var(--fsd)">●</span> on <span style="color:var(--amb)">●</span> off';
  else note.textContent = est ? 'Drive not fully recorded · likely route (dashed)' : `${gps.length} GPS fixes${t.rsrc === 'gps' ? '' : t.rsrc === 'tessie' ? ' (Tessie history)' : ', road-matched'}`;
  el.appendChild(note);
  MAPS[id] = m;
  if (gps.length > 1) setupPlayer(id, t, m, gps, flags, el, t.route && t.route.length > 1 ? line : null);
}

// ---------------- route playback ----------------
const PLAYERS = {};
const TRUCK_SVG = `<svg viewBox="0 0 24 48" width="22" height="44" aria-hidden="true">
  <polygon points="6,2 18,2 21,7 21,44 19,46.5 5,46.5 3,44 3,7" fill="#c9ced6" stroke="#15181d" stroke-width="1.2" stroke-linejoin="round"/>
  <rect x="5.5" y="2.6" width="13" height="1.3" rx=".4" fill="#f4f7fb"/>
  <polygon points="2,12 3,11 3,14" fill="#9aa1ab"/><polygon points="22,12 21,11 21,14" fill="#9aa1ab"/>
  <polygon points="5.5,9.5 18.5,9.5 17.5,20 6.5,20" fill="#20262e"/>
  <polygon points="6.5,20 17.5,20 17.5,26.5 6.5,26.5" fill="#aeb4bd"/>
  <polygon points="6.5,26.5 17.5,26.5 18.5,31 5.5,31" fill="#2a3038"/>
  <rect x="5.5" y="31.5" width="13" height="12.5" fill="#b9bfc8" stroke="#8e959f" stroke-width=".5"/>
  <line x1="5.5" y1="35.5" x2="18.5" y2="35.5" stroke="#8e959f" stroke-width=".5"/><line x1="5.5" y1="39.5" x2="18.5" y2="39.5" stroke="#8e959f" stroke-width=".5"/>
  <rect x="5" y="45.2" width="14" height="1" rx=".4" fill="#ff3b3b"/></svg>`;
const WHEEL_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
  <circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="2.6"/><path d="M2.8 11.2 L9.4 11.6 M14.6 11.6 L21.2 11.2 M12 14.6 L12 21.4"/></g></svg>`;
const toRad = d => d * Math.PI / 180;
function bearingDeg(a, b) {   // a, b = [lng, lat]
  const y = Math.sin(toRad(b[0] - a[0])) * Math.cos(toRad(b[1])),
    x = Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) - Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(toRad(b[0] - a[0]));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
function distM(a, b) {
  const dLat = toRad(b[1] - a[1]), dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
const clockTs = ts => new Date(ts * 1000).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', second: '2-digit' });
function stopPlayers() { for (const k in PLAYERS) { cancelAnimationFrame(PLAYERS[k].raf); delete PLAYERS[k]; } }
function setupPlayer(id, t, m, gps0, flags0, el, routeLine) {
  let raw = t.gps, gps = gps0, flags = flags0;
  const dur = Math.max(1, t.e - t.s);
  if (routeLine && routeLine.length > gps0.length) {
    // sparse fixes + road-snapped route: drive along the road; time each vertex by its nearest fix (else by distance)
    const fixT = t.gps.map(p => p.length > 3 ? p[3] : null), fixV = t.gps.map(p => p.length > 4 ? p[4] : null), fixB = t.gps.map(p => p.length > 5 ? p[5] : null);
    let k = 0;
    raw = routeLine.map(c => {
      let best = k, bd = Infinity;
      for (let j = k; j < gps0.length; j++) { const d = distM(c, gps0[j]); if (d < bd) { bd = d; best = j; } }
      if (bd < 60 && fixT[best] != null) { k = best; return [c[1], c[0], null, fixT[best], fixV[best], fixB[best]]; }
      return [c[1], c[0], null, null, null, null];
    });
    // fill missing times by distance between known anchors
    const cum = [0]; for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + distM(routeLine[i - 1], routeLine[i]));
    const L = cum[cum.length - 1] || 1;
    raw[0][3] = 0; if (raw[raw.length - 1][3] == null) raw[raw.length - 1][3] = dur;
    let a = 0;
    for (let i = 1; i < raw.length; i++) if (raw[i][3] != null) {
      for (let j = a + 1; j < i; j++) raw[j][3] = raw[a][3] + (raw[i][3] - raw[a][3]) * (cum[j] - cum[a]) / ((cum[i] - cum[a]) || 1);
      a = i;
    }
    void L;
    gps = routeLine; flags = raw.map(() => null);
  }
  const n = gps.length;
  // per-point times (s from start): real where published, else spread by distance over the trip duration
  let T = raw.map(p => p.length > 3 && p[3] != null ? Math.max(0, p[3]) : null);
  if (T.some(v => v == null)) {
    const cum = [0]; for (let i = 1; i < n; i++) cum.push(cum[i - 1] + distM(gps[i - 1], gps[i]));
    const L = cum[n - 1] || 1; T = cum.map(c => c / L * dur);
  }
  for (let i = 1; i < n; i++) if (T[i] < T[i - 1]) T[i] = T[i - 1];
  const T0 = T[0]; T = T.map(v => v - T0);
  const total = Math.max(T[n - 1], 1);
  let V = raw.map(p => p.length > 4 ? p[4] : null);
  V = V.map((v, i) => {
    if (v != null) return v;
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dt = T[b] - T[a];
    return dt > 0 ? distM(gps[a], gps[b]) / dt * 2.23694 : 0;
  });
  // battery %: per-point where published, else interpolated in time between known values (trip start/end % as anchors)
  const B = raw.map(p => p.length > 5 && p[5] != null ? +p[5] : null);
  const known = [];
  if (B[0] == null && t.soc0 != null) known.push([0, +t.soc0]);
  B.forEach((b, i) => { if (b != null) known.push([T[i], b]); });
  if (B[n - 1] == null && t.soc1 != null) known.push([total, +t.soc1]);
  const batAt = tt => {
    if (!known.length) return null;
    if (tt <= known[0][0]) return known[0][1];
    for (let i = 1; i < known.length; i++) if (tt <= known[i][0]) {
      const [t0, b0] = known[i - 1], [t1, b1] = known[i];
      return t1 > t0 ? b0 + (b1 - b0) * (tt - t0) / (t1 - t0) : b1;
    }
    return known[known.length - 1][1];
  };
  const P = { pt: 0, playing: false, mode: 'auto', raf: 0, last: 0, brg: 0 };
  PLAYERS[id] = P;
  for (let i = 1; i < n; i++) if (distM(gps[0], gps[i]) > 3) { P.brg = bearingDeg(gps[0], gps[i]); break; }
  const tel = document.createElement('div'); tel.className = 'truck'; tel.innerHTML = TRUCK_SVG;
  const truck = new maplibregl.Marker({ element: tel, rotationAlignment: 'map', pitchAlignment: 'map', rotation: P.brg }).setLngLat(gps[0]).addTo(m);
  const badge = document.createElement('div'); badge.className = 'pbadge';
  badge.innerHTML = `<span class="clk"></span>`;
  el.appendChild(badge);
  const lab = document.createElement('div'); lab.className = 'tlabel';
  lab.innerHTML = `<span class="wheel">${WHEEL_SVG}</span><b class="spd">0</b><span class="u">mph</span><span class="sep"></span><b class="bat">–</b><span class="u">%</span>`;
  const label = new maplibregl.Marker({ element: lab, anchor: 'center' }).setLngLat(gps[0]).addTo(m);
  const bar = document.createElement('div'); bar.className = 'playbar';
  bar.innerHTML = `<div class="prow"><button class="pbtn play" aria-label="Play"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6l11-6.8z"/></svg></button><button class="pbtn rst" aria-label="Restart"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.6 12a7.4 7.4 0 1 0 2.2-5.3"/><path d="M4.6 4.4v4.3h4.3"/></svg></button>
    <input class="prange" type="range" min="0" max="1000" value="0" aria-label="Position"><span class="ptime"></span></div>`;
  el.after(bar);
  const $b = q => bar.querySelector(q), spd = lab.querySelector('.spd'), bat = lab.querySelector('.bat'), clk = badge.querySelector('.clk'), wheel = lab.querySelector('.wheel');
  function placeLabel(pos) {   // keep the label beside the truck but inside the map
    const W = el.clientWidth, H = el.clientHeight, w = lab.offsetWidth || 120, h = lab.offsetHeight || 28, gap = 20;
    const pt = m.project(pos);
    let dx = pt.x + gap + w <= W - 4 ? gap + w / 2 : -(gap + w / 2);
    if (pt.x + dx - w / 2 < 4) dx = 4 + w / 2 - pt.x;
    if (pt.x + dx + w / 2 > W - 4) dx = W - 4 - w / 2 - pt.x;
    let dy = 0;
    if (pt.y - h / 2 < 4) dy = 4 + h / 2 - pt.y;
    if (pt.y + h / 2 > H - 4) dy = H - 4 - h / 2 - pt.y;
    label.setLngLat(pos).setOffset([dx, dy]);
  }
  m.on('move', () => placeLabel(truck.getLngLat().toArray()));
  const rate = () => Math.max(1, total / 20);   // always: whole trip in ~20 s
  const fmtDur = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function draw() {
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (T[mid] <= P.pt) lo = mid; else hi = mid; }
    const seg = T[hi] - T[lo], f = seg > 0 ? Math.min(1, Math.max(0, (P.pt - T[lo]) / seg)) : 1;
    const a = gps[lo], b = gps[hi], pos = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    if (distM(a, b) > 3) P.brg = bearingDeg(a, b);
    truck.setLngLat(pos).setRotation(P.brg); placeLabel(pos);
    const v = V[lo] + (V[hi] - V[lo]) * f, fsd = flags[hi] === 1, bv = batAt(P.pt);
    spd.textContent = Math.round(v);
    bat.textContent = socI(bv);
    wheel.className = 'wheel' + (fsd ? ' fsd' : '');
    wheel.title = fsd ? 'FSD' : 'Manual';
    clk.textContent = clockTs(t.s + P.pt);
    { const pr = $b('.prange'); pr.value = Math.round(P.pt / total * 1000); pr.style.setProperty('--p', (pr.value / 10) + '%'); }   // v137: filled part of the thin track
    $b('.ptime').textContent = `${fmtDur(P.pt)} / ${fmtDur(total)}`;
  }
  function frame(ts) {
    if (!P.playing) return;
    if (P.last) P.pt = Math.min(total, P.pt + (ts - P.last) / 1000 * rate());
    P.last = ts; draw();
    if (P.pt >= total) { setPlaying(false); return; }
    P.raf = requestAnimationFrame(frame);
  }
  function setPlaying(on) {
    P.playing = on; P.last = 0; cancelAnimationFrame(P.raf);
    $b('.play').innerHTML = on ? '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M6.5 5h4v14h-4zm7 0h4v14h-4z"/></svg>' : '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6l11-6.8z"/></svg>'; $b('.play').setAttribute('aria-label', on ? 'Pause' : 'Play');
    if (on) { if (P.pt >= total) P.pt = 0; P.raf = requestAnimationFrame(frame); }
  }
  P.pause = () => setPlaying(false);
  $b('.play').addEventListener('click', () => setPlaying(!P.playing));
  $b('.rst').addEventListener('click', () => { P.pt = 0; draw(); setPlaying(true); });
  $b('.prange').addEventListener('input', e => { P.pt = e.target.value / 1000 * total; draw(); });
  draw();
}

/* ---------- v91: event timeline (Savings + Energy; Day / Week / Month) ---------- */
const TLI = (d, w = 16) => `<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const TL_ICO = {
  charge: EV_PATHS.charge,
  trip: EV_PATHS.trip,
  parked: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M10 16V8h3a2.5 2.5 0 0 1 0 5h-3"/>',
  kwh: '<path d="m13 3-7 10h5l-1 8 7-10h-5z"/>',
  usd: '<circle cx="12" cy="12" r="9"/><path d="M14.8 9.2c-.4-1-1.5-1.6-2.8-1.6-1.6 0-2.8.8-2.8 2.1 0 2.9 5.8 1.6 5.8 4.5 0 1.3-1.2 2.2-3 2.2-1.4 0-2.6-.7-3-1.8M12 6v1.6M12 16.4V18"/>',
  mi: '<path d="M12 21s-6-5.7-6-11a6 6 0 0 1 12 0c0 5.3-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/>',
  fsd: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 4v6M5.5 15.5 10 13M18.5 15.5 14 13"/>',
  dur: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  bat: '<rect x="3" y="7" width="16" height="10" rx="2.5"/><path d="M21 10.5v3"/>',
  w: '<path d="M4 15a8 8 0 1 1 16 0"/><path d="m12 15 3.5-4.5"/>',
  chev: '<path d="m9 6 6 6-6 6"/>'
};
/* v95: timeline stat icons reuse the Saving/Energy tile icon constants (WHEEL, ELEC_ICO, BOLT_ICO, DBADGE, PUMP_ICO),
   so the cards and tiles can't drift. FSD / duration / watts have no tile icon: drawn in the same tile style (stroke 1.85). */
const tileStyleIco = (paths, stroke) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const FSD_TILE_ICO = tileStyleIco('<circle cx="12" cy="12" r="8.25"/><circle cx="12" cy="12" r="2.15"/><path d="M12 3.75v6.1M5.5 15.5 10 13M18.5 15.5 14 13"/>', '#3e8bff');
const DUR_TILE_ICO = tileStyleIco('<circle cx="12" cy="12" r="8.25"/><path d="M12 7.5V12l3 2"/>', 'currentColor');
const W_TILE_ICO = tileStyleIco('<path d="M4.6 17.4a8.6 8.6 0 1 1 14.8 0"/><path d="M12 17.4 16.1 9.7"/>', 'currentColor');
function tlStatIco(ic) {
  if (ic === 'mi') return WHEEL;                               // Miles tile
  if (ic === 'kwh') return energyMode() ? BOLT_ICO : ELEC_ICO;  // Energy tile bolt on Energy; Electric Cost circled bolt on Savings
  if (ic === 'usd') return ELEC_ICO;                            // Electric Cost tile
  if (ic === 'saved') return DBADGE;                            // Saved tile
  if (ic === 'gas') return PUMP_ICO;                            // Gas Cost tile
  if (ic === 'fsd') return FSD_TILE_ICO;
  if (ic === 'dur') return DUR_TILE_ICO;
  if (ic === 'w') return W_TILE_ICO;
  return TLI(TL_ICO[ic], 14);
}
function tlStat(ic, v, cls) { return `<span class="tl-st${cls ? ' ' + cls : ''}">${tlStatIco(ic)}<b>${v}</b></span>`; }
function tlRange(s, e, open) {
  if (open) return `${timeTs(s)} – now`;
  if (e == null || Math.abs(e - s) < 60) return timeTs(s);
  const a = timeTs(s), b = timeTs(e), sa = a.slice(-2), sb = b.slice(-2);
  return (sa === sb && dayKeyTs(s) === dayKeyTs(e) ? a.slice(0, -3) : a) + '–' + b;
}
function tlDayLabel(k) {
  const tk = keyOf(todayD()), yk = keyOf(addDays(todayD(), -1));
  if (k === tk) return 'Today';
  if (k === yk) return 'Yesterday';
  const [y, m, d] = k.split('-').map(Number), dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-US', dt.getFullYear() === new Date().getFullYear() ? { weekday: 'short', month: 'short', day: 'numeric' } : { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}
function dayEvents(k, m) {
  const trips = (m.trips || []).filter(t => dayKeyTs(t.s) === k).sort((a, b) => a.s - b.s);
  const items = trips.map((t, i) => ({ kind: 'trip', s: t.s, t, i, n: trips.length }));
  if (energyMode()) {
    if (!m._dc) { m._dc = {}; (m.charges || []).forEach(x => { if (x.id != null) m._dc[x.id] = x.dc; }); }   // v99: DC flag from the session
    (m.charge_slices || []).filter(c => dayKeyTs(c.s) === k || (c.e > c.s && dayKeyTs(c.e - 1) === k)).forEach(c => { if (c.dc === undefined && m._dc[c.id] != null) c.dc = m._dc[c.id]; items.push({ kind: 'charge', s: c.s, c }); });
    (m.parked || []).filter(p => dayKeyTs(p.s) === k || dayKeyTs(p.e - 1) === k).filter(p => (p.kwh || 0) > 0.005).forEach(p => items.push({ kind: 'parked', s: p.s, p }));
  }
  return items.sort((a, b) => b.s - a.s);   // newest first
}
function tlChargeTitle(c) {
  const st = c.station;
  if (st && (st.match === 'home' || /home/i.test(st.badge || ''))) return 'Home charging';
  const name = (st && (st.site_name || st.label || st.badge)) || c.label || c.where;
  return name && name !== 'Charger' ? 'Charging at ' + name : 'Charging';
}
function tlItem(it, k) {
  let id, title, stats = [], when, detail, dur = '';
  if (it.kind === 'trip') {
    const t = it.t; id = 'tl-t' + t.id;
    title = 'Trip to ' + (t.to || '—');
    when = tlRange(t.s, t.e);
    if (t.mi != null) stats.push(tlStat('mi', num(t.mi, t.mi >= 10 ? 1 : 2) + ' mi'));
    if (energyMode()) {
      if (t.kwh != null) stats.push(tlStat('kwh', num(t.kwh, 1) + ' kWh'));
      if (t.elec != null) stats.push(tlStat('usd', money(t.elec)));
    } else {   // v98: Savings = miles · electric cost · gas cost · saved · FSD · duration, icons from the Saving tiles
      if (t.elec != null) stats.push(tlStat('usd', money(t.elec) + (t.cest ? '<span class="tl-est"> est</span>' : '')));
      if (t.gas != null) stats.push(tlStat('gas', money(t.gas)));
      if (t.save != null) stats.push(tlStat('saved', money(t.save) + ' saved', 'g'));
    }
    if (t.fsd && t.fsd.pct != null) stats.push(tlStat('fsd', 'FSD ' + t.fsd.pct + '%', 'a'));
    dur = t.min != null ? t.min + ' min' : fmtSpan(t.s, t.e);
    stats.push(tlStat('dur', esc(dur)));
    detail = tripCard(t, it.i, it.n);
  } else if (it.kind === 'charge') {
    const c = it.c, added = c.added != null ? c.added : c.kwh; id = 'tl-c' + c.s;
    title = tlChargeTitle(c);
    when = tlRange(c.s, c.e, c.open);
    if (added != null) stats.push(tlStat('kwh', '+' + num(added, added >= 10 ? 1 : 2) + ' kWh'));
    if (c.cost != null) stats.push(tlStat('usd', money(c.cost)));
    if (c.mi != null && c.mi > 0) stats.push(tlStat('mi', '+' + num(c.mi, c.mi >= 10 ? 0 : 1) + ' mi'));
    dur = fmtSpan(c.s, c.open ? Math.max(c.e || 0, Date.now() / 1000) : c.e);   // ongoing: elapsed so far
    stats.push(tlStat('dur', esc(dur)));
    detail = chargeCard(c);
  } else {
    const p = it.p; id = 'tl-p' + p.s;
    title = 'Parked';
    when = tlRange(p.s, p.e);
    if (p.kwh != null) stats.push(tlStat('kwh', num(p.kwh, 2) + ' kWh'));
    if (p.w != null) stats.push(tlStat('w', esc(fmtW(p.w)) + ' W'));
    dur = fmtSpan(p.s, p.e);
    stats.push(tlStat('dur', esc(dur)));
    detail = parkedCard(p);
  }
  TL_DETAIL[id] = detail;
  const open = OPEN.has(id);
  const pub = it.kind === 'charge' && isPublicCharge(it.c);
  return `<li class="tl-ev ${it.kind}${pub ? ' pub' : ''}${open ? ' open' : ''}" data-tl="${id}">
    <span class="tl-node" aria-hidden="true">${TLI(pub ? EV_PATHS.fast : TL_ICO[it.kind], 16)}</span>
    <div class="tl-time">${esc(when)}</div>
    <div class="tl-card">
      <button type="button" class="tl-head" aria-expanded="${open ? 'true' : 'false'}">
        <span class="tl-main"><span class="tl-trow"><span class="tl-title">${esc(title)}</span>${dur ? `<span class="tl-dur">\u00a0·\u00a0${esc(dur)}</span>` : ''}</span><span class="tl-stats">${stats.join('')}</span></span>
        <span class="tl-chev" aria-hidden="true">${TLI(TL_ICO.chev, 18)}</span>
      </button>
      <div class="tl-detail">${open ? detail : ''}</div>
    </div>
  </li>`;
}
function tlDay(k, items, multi) {
  /* v105: Day view drops the day-group header + divider (the date bar already shows the date); Week/Month keep it */
  return `<section class="tl-day${multi ? '' : ' tl-day1'}">
    ${multi ? `<div class="tl-dh" data-day="${k}" role="button" tabindex="0"><h3>${esc(tlDayLabel(k))}</h3><span class="tl-dgo" aria-hidden="true">${TLI(TL_ICO.chev, 16)}</span></div>` : ''}
    <ol class="tl-list">${items.map(it => tlItem(it, k)).join('')}</ol>
  </section>`;
}
function tlFilterNote() {
  const ef = energyMode() ? (S.efilter || 'all') : 'all';
  return ef === 'all' ? '' : `<p class="efnote">${ef === 'charge' ? 'Charging only' : ef === 'station' ? 'DC fast charging only' : 'Trips only'} · totals are for the whole day</p>`;
}
async function tlRange_(keys) {
  /* keys: day keys (any order). Returns the grouped timeline, newest day first, filtered by the Energy filter. */
  const tk = keyOf(todayD());
  const ks = keys.filter(k => k <= tk).sort().reverse();
  let ef = energyMode() ? (S.efilter || 'all') : 'all';
  const multi = keys.length > 1;
  let html = '', any = false;
  const days = [];
  for (const k of ks) days.push([k, dayEvents(k, await month(k.slice(0, 7)))]);
  if (energyMode()) {   // v98: Station button only when this range has public-station charging; fall back to All otherwise
    const hasPub = days.some(([, its]) => its.some(it => it.kind === 'charge' && isPublicCharge(it.c)));
    setStationFilter(hasPub);
    if (!hasPub && ef === 'station') { S.efilter = ef = 'all'; syncEFilter(); }
  }
  for (const [k, all] of days) {
    let items = all;
    if (ef === 'station') items = items.filter(it => it.kind === 'charge' && isPublicCharge(it.c));
    else if (ef !== 'all') items = items.filter(it => it.kind === ef);
    if (!items.length) { if (!multi) continue; else continue; }
    any = true; html += tlDay(k, items, multi);
  }
  if (!any) {
    const what = energyMode() ? (ef === 'charge' ? 'No charging' : ef === 'station' ? 'No DC fast charging' : ef === 'trip' ? 'No trips' : 'No energy use') : 'No trips';
    return tlFilterNote() + `<div class="empty">${what} ${multi ? 'in this period' : 'this day'}</div>`;
  }
  return tlFilterNote() + `<div class="tl">${html}</div>`;
}
const TL_DETAIL = {};
function tlToggle(li) {
  if (!li) return;
  const id = li.dataset.tl, open = !li.classList.contains('open');
  li.classList.toggle('open', open);
  li.querySelector('.tl-head').setAttribute('aria-expanded', open ? 'true' : 'false');
  const box = li.querySelector('.tl-detail');
  if (open) { OPEN.add(id); if (!box.innerHTML.trim()) box.innerHTML = TL_DETAIL[id] || ''; tlOpenMap(li); }
  else { OPEN.delete(id); tlCloseMap(li); box.innerHTML = ''; }   // detail is rebuilt lazily on the next open
}
/* v97: an opened trip shows its route map straight away (no Show route step); the map is created lazily on open
   and removed on collapse so repeated open/close doesn't leak MapLibre instances or playback loops. */
function tlOpenMap(li) {
  // v100: inside an opened timeline card the Feature energy usage section is always open, with no toggle
  if (li) li.querySelectorAll('.tl-detail .fbox').forEach(f => { f.classList.add('open'); const h = f.querySelector('.fhd'); if (h) { h.setAttribute('aria-expanded', 'true'); h.tabIndex = -1; } });
  const tr = li && li.querySelector('.tl-detail .trip[data-trip]');
  if (!tr || !tr.querySelector('.routebox')) return;
  const tid = +tr.dataset.trip;
  if (!tr.querySelector('.routebox').classList.contains('open')) toggleMap(tid);
}
function tlCloseMap(li) {
  const tr = li && li.querySelector('.tl-detail .trip[data-trip]');
  if (!tr) return;
  const tid = +tr.dataset.trip;
  if (PLAYERS[tid]) { try { PLAYERS[tid].pause(); cancelAnimationFrame(PLAYERS[tid].raf); } catch (e) {} delete PLAYERS[tid]; }
  if (MAPS[tid]) { try { MAPS[tid].remove(); } catch (e) {} delete MAPS[tid]; }
}
async function viewDay() {
  return (energyMode() ? tlSec() : '') + await tlRange_([keyOf(S.cur)]);   // v111: Energy day gets the Timeline row so the filter has a home
}


/* ---- Automations: state and runs live on the droplet (/control/auto), behind the device token ---- */
const AUTO_CATS = ["Comfort","Security","Charging","Trips & Calendar","Insights","System"];
const AUTO_COLOR = {"Comfort":"#3e8bff","Security":"#ff5a4e","Charging":"#34c759","Trips & Calendar":"#e8a830","Insights":"#9b7dff","System":"#5ac8c8"};
const AUTO_ICO = {
  comfort:'<path d="M10 4v11.5a2.5 2.5 0 1 0 4 0V4"/><path d="M10 4h4M10 8h3M10 11h3"/>',
  snow:'<path d="M12 3v18M4.5 7.5 19.5 16.5M4.5 16.5 19.5 7.5"/><path d="M12 3l2 2M12 3l-2 2M12 21l2-2M12 21l-2-2"/>',
  lock:'<rect x="6" y="11" width="12" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  away:'<path d="M12 3 5 7v6c0 4.2 2.8 7.3 7 8.5 4.2-1.2 7-4.3 7-8.5V7l-7-4Z"/><path d="M12 10v2"/><circle cx="12" cy="15" r=".8" fill="currentColor" stroke="none"/>',
  storm:'<path d="M7.5 16H7a4 4 0 0 1 0-8 5.2 5.2 0 0 1 10-.8A3.5 3.5 0 1 1 17 16h-1.5"/><path d="M9 18l-1 3M12.5 18l-1 3M16 18l-1 3"/>',
  find:'<path d="M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11Z"/><circle cx="12" cy="10" r="2.2"/>',
  valet:'<circle cx="8" cy="12" r="3.2"/><path d="M11 12h9M17 12v3M20 12v2"/>',
  cheap:'<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  range:'<path d="M4.6 17.4a8.6 8.6 0 1 1 14.8 0"/><path d="M12 17.4 16.1 9.7"/><circle cx="12" cy="17.4" r="1.55" fill="currentColor" stroke="none"/>',
  trip:'<path d="M4 7h11l5 5v7H4V7Z"/><path d="M15 7v5h5M8 18v-3h4v3"/>',
  calendar:'<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 4v4M16 4v4M4 11h16"/>',
  brief:'<path d="M5 18c3-6 11-6 14 0"/><circle cx="12" cy="9" r="3"/><path d="M12 3v1.5"/>',
  health:'<path d="M4 13h3l2-4 3 8 2-4h6"/><path d="M19 7V5M19 5h-2M19 5h2"/>',
  refresh:'<path d="M20 12a8 8 0 1 1-2.2-5.5"/><path d="M20 5v5h-5"/>',
  plus:'<path d="M12 6v12M6 12h12"/>',
  pencil:'<path d="M13.5 5.5 18.5 10.5"/><path d="M4 20l1.2-6.2L14.8 4.2a1.8 1.8 0 0 1 2.5 0l2.5 2.5a1.8 1.8 0 0 1 0 2.5L10.2 18.8 4 20Z"/>',
  chevron:'<path d="m6 9 6 6 6-6"/>',
  minus:'<path d="M6 12h12"/>',
  bell:'<path d="M6.2 9.2a5.8 5.8 0 0 1 11.6 0c0 6.3 2.2 7.6 2.2 7.6H4s2.2-1.3 2.2-7.6Z"/><path d="M10 19.2a2 2 0 0 0 4 0"/>',
  log:'<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M8 9h8M8 12h8M8 15h5"/>'
};
function autoSvg(name, color, size=22){
  if (name === 'bolt') return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path fill="${color||'#fff'}" d="M13.2 2.5 5.8 13.2h5.3l-.8 8.3 8.2-12.2h-5.4z"/></svg>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color||'currentColor'}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${AUTO_ICO[name]||''}</svg>`;
}
const AUTO_DEFAULTS = [
  {id:"smart-comfort",cat:"Comfort",name:"Smart Comfort",icon:"comfort",on:true,action:"Precondition the cabin to 71°F, plus seat and steering wheel heat when it's cold. Skip if the weather is already mild.",triggers:["45 min after you wake (Apple Watch)","When you leave work (iPhone location)"]},
  {id:"snow-ice",cat:"Comfort",name:"Snow & Ice Prep",icon:"snow",on:true,action:"Start max defrost and heat earlier than usual, and tell Lei if he should leave earlier.",triggers:["Overnight low below 32°F or snow in the forecast","30 min before weekday departure"]},
  {id:"nightly-lock",cat:"Security",name:"Nightly Lock Check",icon:"lock",on:true,action:"If the truck is unlocked, a window is open, or the tonneau is open, lock and close them — or ask Lei first.",triggers:["Every night at 10:00 PM"]},
  {id:"away-watch",cat:"Security",name:"Away Watch",icon:"away",on:false,action:"Turn on Sentry, send a daily status, and alert if battery drain looks unusual while Lei is traveling.",triggers:["Lei marks himself as traveling","Daily check-in at 8:00 AM"]},
  {id:"storm-guard",cat:"Security",name:"Storm Guard",icon:"storm",on:true,action:"Close the windows and tonneau and turn on Sentry if they're left open in bad weather.",triggers:["Forecast shows rain, snow, or hail","Truck is parked with windows or the tonneau open"]},
  {id:"parking-alert",cat:"Security",name:"Parking Alert",icon:"find",on:true,action:"Alert if the truck is left unlocked, or if it's parked somewhere new overnight.",triggers:["Truck unlocked for more than 10 min while parked","Overnight location is not home or a usual spot"]},
  {id:"valet",cat:"Security",name:"Guest & Valet Handoff",icon:"valet",on:false,action:"Turn on valet or guest mode with a speed limit when Lei is lending the truck, then turn them off at the end time.",triggers:["Lei says he's lending the truck","A set end time"]},
  {id:"charging-nudge",cat:"Charging",name:"Charging Nudge",icon:"bolt",on:true,action:"Remind Lei to plug in if the truck isn't already charging.",triggers:["Weeknights, if not plugged in by 9:00 PM","Friday, if the battery is below 60% before the weekend"]},
  {id:"cheap-rate",cat:"Charging",name:"Cheap-Rate Charging",icon:"cheap",on:true,action:"Charge in the cheapest DTE hours and set weekday vs weekend charge limits. Peak is Mon–Fri 3–7 PM.",triggers:["Plugged in at home","Outside the DTE D1.11 peak window"]},
  {id:"range-check",cat:"Trips & Calendar",name:"Range Check",icon:"range",on:true,action:"Answer “Can I make it to X and back without charging?” from live range.",triggers:["On demand in chat"]},
  {id:"road-trip",cat:"Trips & Calendar",name:"Road Trip Prep",icon:"trip",on:true,action:"Raise the charge limit to 100% the night before a trip, then precondition at departure.",triggers:["A trip event on Lei's calendar, or a “trip tomorrow” message"]},
  {id:"calendar-depart",cat:"Trips & Calendar",name:"Calendar Departure",icon:"calendar",on:true,action:"Precondition based on the next calendar event's location and time, not a fixed daily schedule.",triggers:["Calendar event with a location","Drive-time estimate"]},
  {id:"morning-brief",cat:"Insights",name:"Morning Briefing",icon:"brief",on:true,action:"One message with battery, range, cabin temp, lock state, and whether a software update is pending.",triggers:["Weekday mornings before departure"]},
  {id:"weekly-health",cat:"Insights",name:"Weekly Health Report",icon:"health",on:true,action:"Weekly summary of miles, battery health trend, idle drain, Sentry events, and tire-related warnings.",triggers:["Sunday evening"]},
  {id:"login-fresh",cat:"System",name:"Keep Tesla login fresh",icon:"refresh",on:true,action:"Renew the Fleet API token from the box and sync it to the droplet.",triggers:["Every 5 hours (CRON 0 */5 * * * ET)"]}
];
const AUTO_API = 'https://146-190-255-1.sslip.io/control/auto';
const AUTO = { features: [], filter: 'All', open: null, editing: null, view: 'list', srv: null, loading: false, err: '', log: null, synced: 0, busy: false };
const AUTO_MODE_CHIP = {
  'dry-run': ['Dry run', 'dry'], live: ['Live', 'live'], notify: ['Notify', 'notify'], none: ['Manual', 'manual'], box: ['On the box', 'manual']
};
const AUTO_STATUS = {
  'dry-run': 'Dry run', ok: 'Done', failed: 'Failed', blocked: 'Blocked', skipped: 'Skipped', 'no-action': 'Nothing needed',
  notified: 'Notified', asked: 'Asked you', approved: 'Approved', 'skipped-by-lei': 'You skipped', running: 'Running', duplicate: 'Duplicate'
};
function autoToken() { try { return typeof ctlToken === 'function' ? ctlToken() : ''; } catch (e) { return ''; } }
function autoWhen(ts) {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  const t = d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  if (dayKeyTs(ts) === fmtParts.format(new Date())) return t;
  return d.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' }) + ' ' + t;
}
async function autoFetch(path, body) {
  const tok = autoToken();
  if (!tok) throw new Error('no-token');
  const opt = { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' };
  if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(AUTO_API + path, opt);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !body) { if (typeof clearCtlToken === 'function') clearCtlToken(); throw new Error('auth'); }
  if (!r.ok) { const e = new Error(data.error || ('HTTP ' + r.status)); e.status = r.status; e.data = data; throw e; }
  return data;
}
function loadAutos() {
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem('ht_auto_srv') || 'null'); } catch (e) { cached = null; }
  if (cached && Array.isArray(cached.cards)) { AUTO.srv = cached; AUTO.features = cached.cards; }
  else AUTO.features = AUTO_DEFAULTS.map(f => ({ ...f, triggers: f.triggers.slice() }));
  AUTO.filter = 'All';  /* v171: category filter row removed; always show all */
  try { localStorage.removeItem('ht_auto_filter'); } catch (e) {}
}
function applyAutoState(st) {
  if (!st || !Array.isArray(st.cards)) return;
  AUTO.srv = st; AUTO.features = st.cards; AUTO.err = '';
  try { localStorage.setItem('ht_auto_srv', JSON.stringify(st)); } catch (e) {}
}
async function syncAutos(force) {
  if (!autoToken() || AUTO.loading) return;
  if (!force && Date.now() - AUTO.synced < 15000) return;
  AUTO.loading = true;
  try {
    let st = await autoFetch('/state');
    // one-time migration of edits made on this device in the old local mock
    let local = null;
    try { local = JSON.parse(localStorage.getItem('ht_autos') || 'null'); } catch (e) { local = null; }
    if (local && Array.isArray(local.features) && !localStorage.getItem('ht_autos_migrated')) {
      if (!st.migrated) { const m = await autoFetch('/migrate', { features: local.features }); if (m.state) st = m.state; }
      localStorage.setItem('ht_autos_migrated', '1');
    }
    applyAutoState(st);
    AUTO.synced = Date.now();
  } catch (e) {
    AUTO.err = e.message === 'auth' || e.message === 'no-token' ? '' : 'Couldn’t reach the automation server. Showing the last copy.';
  } finally {
    AUTO.loading = false;
    if (S.mode === 'automation') renderAutomation();
  }
}
loadAutos();

function autoChips(f) {
  const out = [];
  if (f.klass === 'ask') out.push('<span class="auto-chip ask">Ask first</span>');
  const m = AUTO_MODE_CHIP[f.mode || (f.klass === 'notify' ? 'notify' : f.klass === 'box' ? 'box' : (f.rule ? 'dry-run' : 'none'))];
  if (m) out.push(`<span class="auto-chip ${m[1]}">${m[0]}</span>`);
  return out.join('');
}

function hmToLabel(hm) {
  if (!hm) return '';
  const parts = String(hm).split(':').map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return '';
  return new Date(2000, 0, 1, parts[0], parts[1]).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
function hmMinus(hm, min) {
  const parts = String(hm || '').split(':').map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return '';
  let t = parts[0] * 60 + parts[1] - min;
  t = ((t % (24 * 60)) + 24 * 60) % (24 * 60);
  return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
}
/* v189: live trigger modes. morning_mode watch|fixed, wake_offset_min 5-180, evening_mode location|fixed (server: automation.py). */
function scModes(f) {
  const p = (f && f.params) || {}, t = (f && f.today) || {};
  const mm = p.morning_mode || t.morning_mode, em = p.evening_mode || t.evening_mode;
  let off = Number(p.wake_offset_min != null ? p.wake_offset_min : t.wake_offset_min);
  if (!Number.isInteger(off) || off < 5 || off > 180) off = 45;
  return { mm: mm === 'fixed' ? 'fixed' : 'watch', off, em: em === 'fixed' ? 'fixed' : 'location' };
}
function scDepLabel(k, mode) {
  return (k === 'depart_1' ? 'Morning ' : 'Evening ') + ((k === 'depart_1' ? mode.mm === 'watch' : mode.em === 'location') ? 'fallback departure' : 'departure time');
}
function scParamLabel(k, fallback, f) {
  if (k === 'depart_1' || k === 'depart_2') return scDepLabel(k, scModes(f));
  return fallback || k;
}
function scFallbackFire(f, which) {
  const p = f.params || {};
  const dep = which === 'morning' ? p.depart_1 : p.depart_2;
  const lead = Number(p.lead_min || 0);
  return dep ? hmToLabel(hmMinus(dep, lead)) : '';
}
function scFootnote(f) {
  if (f.id !== 'smart-comfort') return f.params_source || '';
  if (f.params_source) return f.params_source;   /* server text follows the live trigger modes */
  const m = scModes(f);
  const fbM = scFallbackFire(f, 'morning') || '7:35 AM';
  const fbE = scFallbackFire(f, 'evening') || '6:00 PM';
  return 'Fallback times are the median of your last 30 weekday trips — edit if they are wrong. '
    + (m.mm === 'watch' ? 'Morning starts ' + m.off + ' min after you wake, or at ' + fbM + ' with no Watch data. ' : 'Morning starts at ' + fbM + ' on weekdays. ')
    + (m.em === 'location' ? 'Evening starts when you leave work, or at ' + fbE + '. ' : 'Evening starts at ' + fbE + ' on weekdays. ')
    + 'The iPhone shortcut also starts climate directly.';
}
function scNextParts(f) {
  const t = f.today || {};
  const mor = t.morning || {};
  const eve = t.evening || {};
  const fbM = scFallbackFire(f, 'morning');
  const fbE = scFallbackFire(f, 'evening');
  const m = scModes(f);
  const evNote = fbE ? 'Then ' + fbE + (m.em === 'location' ? ', when you leave work' : '') : '';
  if (m.mm === 'watch' && mor.mode === 'hold' && !mor.ran && !mor.hold_expired) {
    return { head: 'On hold, waiting for wake', sub: evNote, meta: 'On hold, waiting for wake' };
  }
  if (m.mm === 'watch' && mor.hold_expired && !mor.ran) {
    const head = f.next_run ? autoWhen(f.next_run.ts) : 'Morning hold ended';
    const sub = f.next_run ? 'Morning hold ended — no morning run today' : 'No morning run today';
    return { head, sub, meta: f.next_run ? ('Next ' + autoWhen(f.next_run.ts)) : 'Morning hold ended' };
  }
  if (mor.missed && !mor.ran) {
    const missed = mor.start_hhmm ? ('The ' + hmToLabel(mor.start_hhmm) + ' start did not run') : 'Morning start missed';
    if (f.next_run) return { head: autoWhen(f.next_run.ts), sub: missed, meta: 'Next ' + autoWhen(f.next_run.ts) };
    return { head: 'Morning start missed', sub: missed, meta: 'Morning start missed' };
  }
  if (m.mm === 'watch' && mor.mode === 'override' && mor.start_hhmm && !mor.ran && !mor.missed) {
    const start = hmToLabel(mor.start_hhmm);
    const wake = hmToLabel(mor.wake_hhmm || hmMinus(mor.start_hhmm, m.off));
    const sub = m.off + ' min after wake at ' + wake;
    return { head: start, sub, meta: start + ', ' + sub };
  }
  if (m.em === 'location' && eve.now === 'pending') {
    const head = f.next_run ? autoWhen(f.next_run.ts) : 'Next tick';
    return { head, sub: 'When you leave work (on-demand)', meta: 'Next ' + head };
  }
  if (f.next_run) {
    let sub = f.next_run.label || '';
    if (/before leaving for work/i.test(sub) && !/override|wake/i.test(sub)) {
      sub = m.mm === 'watch' ? (fbM ? (m.off + ' min after you wake · fallback ' + fbM) : (m.off + ' min after you wake (Apple Watch)')) : 'Weekday departure schedule';
    } else if (/^before leaving work/i.test(sub) || /before leaving work · fallback/i.test(sub)) {
      sub = m.em === 'location' ? (fbE ? ('When you leave work · fallback ' + fbE) : 'When you leave work (iPhone location)') : 'Weekday departure schedule';
    }
    if (eve.now === 'fired' && /fallback|leave work/i.test(sub || '') === false && !mor.mode) {
      /* keep server label; mention evening already ran only when next is later */
    }
    return { head: autoWhen(f.next_run.ts), sub, meta: 'Next ' + autoWhen(f.next_run.ts) };
  }
  return { head: f.on ? '—' : 'Off', sub: '', meta: f.on ? 'Next —' : 'Off' };
}

function autoMetaLine(f) {
  if (!f.rule) return f.note ? `<div class="auto-meta">${esc(f.note)}</div>` : '';
  const last = f.last_run ? `Last ${esc(autoWhen(f.last_run.ts))} · ${esc(AUTO_STATUS[f.last_run.status] || f.last_run.status)}` : 'Last —';
  const next = f.id === 'smart-comfort' ? (f.on ? esc(scNextParts(f).meta) : 'Off')
    : (f.on && f.next_run ? `Next ${esc(autoWhen(f.next_run.ts))}` : (f.on ? 'Next —' : 'Off'));
  return `<div class="auto-meta"><span>${last}</span><span class="dot">•</span><span>${next}</span></div>`;
}
function autoParamText(f) {
  const sch = f.params_schema || {};
  const ks = Object.keys(sch);
  if (!ks.length) return '';
  const note = f.id === 'smart-comfort' ? scFootnote(f) : (f.params_source || '');
  return `<div class="auto-lab">Settings:</div><ul class="auto-kv">${ks.map(k => {
    let v = (f.params || {})[k];
    if (sch[k].type === 'time' && v) { const [h, m] = v.split(':').map(Number); v = new Date(2000, 0, 1, h, m).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
    const lab = f.id === 'smart-comfort' ? scParamLabel(k, sch[k].label, f) : sch[k].label;
    return `<li><span>${esc(lab)}</span><b>${esc(v)}</b></li>`;
  }).join('')}</ul>${note ? `<p class="auto-small">${esc(note)}</p>` : ''}`;
}
/* Home Auto-lock card (Control > Automation > Security): its own Mode line. N = the card's "Unlocked for (min)" setting
   (params.unlocked_min, default 30). The dry-run sentence shows only while the card is in dry run. */
const HAL_DEFAULT_MIN = 30;
function homeAutoLockModeText(f) {
  const n = Number((f.params || {}).unlocked_min);
  const mins = Number.isFinite(n) && n > 0 ? Math.round(n) : HAL_DEFAULT_MIN;
  const base = `Locks the truck on its own after ${mins} min unlocked at home.`;
  return f.mode === 'live' ? base : base + ' Dry run until made live.';
}
function autoRunsBlock(f) {
  if (!f.rule) return f.note ? `<p class="auto-small">${esc(f.note)}</p>` : '';
  const modeTxt = f.id === 'home-auto-lock' ? homeAutoLockModeText(f)
    : f.klass === 'notify' ? 'Notify only. Sends you an alert and never touches the truck.'
    : f.klass === 'ask' ? ('Asks you first. Nothing runs until you enter your PIN and tap Approve' + (f.mode === 'live' ? '.' : '. Dry run now: approving won’t touch the truck.'))
    : (f.mode === 'live' ? 'Runs on its own (climate, seat and wheel heat only).' : 'Dry run: decides and alerts you, but sends nothing to the truck.');
  const cmds = (f.command_labels || []).length ? `<div class="auto-lab">Can send:</div><p class="auto-act">${esc(f.command_labels.join(', '))}${f.klass === 'ask' ? ' (each needs your approval)' : ''}</p>` : '';
  const lr = f.last_run;
  let nextHtml;
  if (f.id === 'smart-comfort') {
    if (!f.on) nextHtml = 'Off';
    else { const n = scNextParts(f); nextHtml = `${esc(n.head)}${n.sub ? `<br><span class="auto-small">${esc(n.sub)}</span>` : ''}`; }
  } else {
    nextHtml = f.on && f.next_run ? `${esc(autoWhen(f.next_run.ts))}<br><span class="auto-small">${esc(f.next_run.label || '')}</span>` : (f.on ? '—' : 'Off');
  }
  return `<div class="auto-runs">
    <div class="auto-lab">Mode:</div><p class="auto-act">${esc(modeTxt)}</p>
    ${cmds}
    <div class="auto-two">
      <div><div class="auto-lab">Last run</div><p class="auto-act">${lr ? `${esc(autoWhen(lr.ts))} · ${esc(AUTO_STATUS[lr.status] || lr.status)}<br><span class="auto-small">${esc(lr.reason || '')}</span>` : 'Not yet'}</p></div>
      <div><div class="auto-lab">Next run</div><p class="auto-act">${nextHtml}</p></div>
    </div>
    ${autoParamText(f)}
  </div>`;
}
/* ---- v176: Tesla login renewal status on the System > "Keep Tesla login fresh" card (approval 9e19d38c30d4eae6).
   The box's box-refresh.py records each renewal (last success / last failure + short reason, no secrets) and the droplet
   publishes it encrypted at /live/<unguessable name>.json (same scheme as the v90 location snapshot). Read-only static
   file: never calls Tesla, never wakes the truck, costs nothing. */
const LR = { data: null, name: null, loaded: 0, loading: false, timer: null };
const LR_BASE = 'https://146-190-255-1.sslip.io/live/';
const LR_EXPECTED_S = 5 * 3600;
async function lrName() {
  if (LR.name) return LR.name;
  if (typeof S === 'undefined' || !S.key) return null;
  const k = await crypto.subtle.importKey('raw', S.key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode('happytruck-login-renewal-v1')));
  LR.name = Array.from(sig).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32) + '.json';
  return LR.name;
}
async function lrLoad(force) {
  if (LR.loading || (!force && Date.now() - LR.loaded < 60000)) return;
  LR.loading = true;
  try {
    const name = await lrName();
    if (!name) return;
    const r = await fetch(LR_BASE + name + '?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('http ' + r.status);
    const d = await decrypt(await r.json(), S.key);
    if (d && typeof d === 'object') {
      const before = JSON.stringify(LR.data);
      LR.changed = JSON.stringify(d) !== before;
      LR.data = d; try { localStorage.setItem('ht_login_renewal', JSON.stringify(d)); } catch (e) {}
    }
  } catch (e) { /* keep the last copy */ }
  finally {
    LR.loading = false; LR.loaded = Date.now();
    if (LR.changed && typeof S !== 'undefined' && S.mode === 'automation' && AUTO.view === 'list' && AUTO.editing == null) renderAutomation();
    LR.changed = false;
  }
}
try { const c = JSON.parse(localStorage.getItem('ht_login_renewal') || 'null'); if (c && typeof c === 'object') LR.data = c; } catch (e) {}
function lrWhen(ts) {
  if (!ts) return 'None recorded';
  const d = new Date(ts * 1000);
  const day = d.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
  const t = d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  return `${day}, ${t} ET`;
}
function lrAge(s) {
  s = Math.max(0, Math.round(s));
  if (s < 3600) return Math.round(s / 60) + ' min';
  const h = s / 3600;
  if (h < 48) return (h < 10 ? h.toFixed(1).replace(/\.0$/, '') : Math.round(h)) + ' h';
  return Math.round(h / 24) + ' days';
}
function lrState(d, now) {
  now = now || Date.now() / 1000;
  const ok = d && d.last_success ? +d.last_success : 0, bad = d && d.last_failure ? +d.last_failure : 0;
  const exp = (d && +d.expected_interval_s) || LR_EXPECTED_S;
  if (bad && bad > ok) return { level: 'bad', chip: 'Renewal failed', msg: 'The latest renewal attempt failed.' };
  if (ok && now - ok > exp) return { level: 'warn', chip: 'Renewal overdue', msg: `No successful renewal in ${lrAge(now - ok)}; one is expected every ${Math.round(exp / 3600)} hours.` };
  if (!ok) return { level: 'warn', chip: 'No renewal recorded', msg: '' };
  return { level: 'ok', chip: 'OK', msg: '' };
}
function lrMock() {
  /* screenshot-only mock: ?lrmock=fail|stale (never persisted) */
  try {
    const m = new URLSearchParams(location.search).get('lrmock');
    if (!m || !LR.data) return null;
    const now = Math.round(Date.now() / 1000);
    if (m === 'fail') return { ...LR.data, last_failure: Math.max(now, +LR.data.last_success || 0) + 60, last_failure_reason: "SSL error talking to Tesla's auth server" };
    if (m === 'stale') return { ...LR.data, last_success: now - 7 * 3600 };
  } catch (e) {}
  return null;
}
function lrHTML(expanded) {
  const d = lrMock() || LR.data;
  if (!d) return `<div class="lr-box"><div class="lr-h"><span class="auto-lab">Login renewal</span></div><p class="auto-small">${LR.loaded ? 'Renewal status isn’t available right now.' : 'Loading renewal status…'}</p></div>`;
  const st = lrState(d);
  const chipCls = st.level === 'bad' ? 'bad' : st.level === 'warn' ? 'dry' : 'live';
  const reason = d.last_failure && d.last_failure_reason ? `<br><span class="auto-small">${esc(d.last_failure_reason)}</span>` : '';
  const exp = Math.round(((+d.expected_interval_s) || LR_EXPECTED_S) / 3600);
  return `<div class="lr-box lr-${st.level}">
    <div class="lr-h"><span class="auto-lab">Login renewal</span><span class="auto-chip ${chipCls}">${esc(st.chip)}</span></div>
    <div class="lr-two">
      <div><div class="auto-lab">Last success</div><p class="auto-act">${esc(lrWhen(d.last_success))}</p></div>
      <div><div class="auto-lab">Last failure</div><p class="auto-act${st.level === 'bad' ? ' lr-badtx' : ''}">${esc(lrWhen(d.last_failure))}${reason}</p></div>
    </div>
    ${st.msg ? `<p class="lr-msg">${esc(st.msg)}</p>` : ''}
    ${expanded ? `<p class="auto-small">Renewed from the box every ${exp} hours and synced to the droplet.${d.token_expires ? ` Current login valid until ${esc(lrWhen(d.token_expires))}.` : ''}</p>` : ''}
  </div>`;
}
function lrSchedule() {
  clearTimeout(LR.timer);
  if (typeof S === 'undefined' || S.mode !== 'automation' || document.hidden) return;
  LR.timer = setTimeout(() => { void lrLoad(true); lrSchedule(); }, 5 * 60000);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && typeof S !== 'undefined' && S.mode === 'automation') { void lrLoad(true); lrSchedule(); }
});

function autoCardHTML(f, expanded) {
  const color = AUTO_COLOR[f.cat] || 'var(--acc)';
  return `<article class="auto-card${f.on ? '' : ' off'}${expanded ? ' open' : ''}" data-id="${esc(f.id)}">
    <div class="auto-row">
      <button type="button" class="auto-hit">
        <div class="auto-badge" style="background:${color}">${autoSvg(f.icon, '#fff', 20)}</div>
        <div class="auto-name">${esc(f.name)} ${autoChips(f)}</div>
      </button>
      <button type="button" class="auto-sw${f.on ? ' on' : ''}" style="--swc:${color}" aria-label="${f.on ? 'Turn off' : 'Turn on'} ${esc(f.name)}"${autoToken() ? '' : ' disabled'}><span class="track" aria-hidden="true"><span class="blk"></span></span></button>
      <button type="button" class="auto-chev" aria-label="Expand">${autoSvg('chevron', '#8b94a1')}</button>
    </div>
    ${expanded ? `<div class="auto-body">
      <div class="auto-actrow">
        <div style="flex:1">
          <div class="auto-lab">Action:</div>
          <div class="auto-act">${esc(f.action)}</div>
        </div>
        ${autoToken() ? `<button type="button" class="auto-pen" aria-label="Edit">${autoSvg('pencil', '#e9edf2', 18)}</button>` : ''}
      </div>
      <div class="auto-lab">Trigger:</div>
      <ol>${(f.triggers || []).map(t => `<li>${esc(t)}</li>`).join('')}</ol>
      ${f.id === 'smart-comfort' && f.trigger_status ? `<p class="auto-sched"><b>Active schedule:</b> ${esc(f.trigger_status.summary)}</p>` : ''}
      ${f.id === 'smart-comfort' ? '<p class="auto-small">The iPhone shortcut also starts climate directly.</p>' : ''}
      ${autoRunsBlock(f)}
      ${f.id === 'login-fresh' ? lrHTML(true) : ''}
    </div>` : `<div class="auto-preview">${esc(f.action)}</div>${autoMetaLine(f)}${f.id === 'login-fresh' ? lrHTML(false) : ''}`}
  </article>`;
}


function autoIsIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function autoStandalone() { return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
function autoPushOn() { try { return localStorage.getItem('ht_push_on') === '1' && 'Notification' in window && Notification.permission === 'granted'; } catch (e) { return false; } }
function autoPushPrompt() {
  if (!autoToken() || autoPushOn()) return '';
  let body;
  if (autoIsIOS() && !autoStandalone()) {
    body = `<p>To get alerts on this iPhone, add Happy Truck to your Home Screen: tap <b>Share</b>, then <b>Add to Home Screen</b>. Open it from the Home Screen and tap <b>Turn on alerts</b> here. Needs iOS 16.4 or later.</p>`;
  } else if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    body = `<p>This browser can’t receive push alerts. They’ll still show in Alerts here, and I’ll relay important ones in chat.</p>`;
  } else if (Notification.permission === 'denied') {
    body = `<p>Alerts are blocked for this site in your browser settings. Allow notifications for it, then come back.</p>`;
  } else {
    body = `<p>Get Approve / Skip prompts and alerts on this phone, even when the tracker is closed.</p>
      <button type="button" class="auto-pushbtn" data-auto="push-on"${AUTO.busy ? ' disabled' : ''}>Turn on alerts</button>`;
  }
  return `<div class="auto-push"><div class="auto-push-h">${autoSvg('brief', '#3e8bff', 20)}<b>Alerts on this phone</b></div>${body}${AUTO.pushMsg ? `<p class="auto-small">${esc(AUTO.pushMsg)}</p>` : ''}</div>`;
}
function autoMaster() {
  /* v156: the All automations header card (status, master toggle, wake/cmd counts) is removed.
     The server paused flag is unchanged and is not read from the DOM. Enable-on-this-device stays. */
  if (!autoToken()) {
    return `<div class="auto-master"><p class="auto-note" style="margin:0 0 10px">Automations run on the droplet. Enable remote controls on this device to see their runs and change them.</p>
      <button type="button" class="auto-pushbtn" data-auto="enable">Enable on this device</button></div>`;
  }
  return '';
}
function autoToolbar() {
  if (!autoToken()) return '';
  const st = AUTO.srv || {};
  const unread = st.unread ? `<span class="auto-count">${st.unread}</span>` : '';
  return `<div class="auto-toolbar">
    <button type="button" class="auto-add"><span class="plus">${autoSvg('plus', '#fff', 16)}</span>Add New Automation</button>
    <button type="button" class="auto-ico" data-auto="alerts" aria-label="Alerts" title="Alerts">${autoSvg('bell', 'currentColor', 22)}${unread}</button>
    <button type="button" class="auto-ico" data-auto="log" aria-label="Run log" title="Run log">${autoSvg('log', 'currentColor', 22)}</button>
  </div>`;
}
function autoListHTML() {
  const cats = AUTO_CATS;
  let body = '';
  cats.forEach(cat => {
    const items = AUTO.features.filter(f => f.cat === cat);
    if (!items.length) return;
    body += `<h2 class="auto-sec" style="color:${AUTO_COLOR[cat]}">${esc(cat)}</h2><div class="auto-list">${items.map(f => autoCardHTML(f, AUTO.open === f.id)).join('')}</div>`;
  });
  if (!body) body = '<div class="empty">No automations yet.</div>';
  return `<div id="auto-root">
    ${autoMaster()}
    ${autoPushPrompt()}
    ${AUTO.err ? `<p class="auto-err">${esc(AUTO.err)}</p>` : ''}
    ${autoToolbar()}
    ${body}
  </div>`;
}
function autoCardName(id) { const f = AUTO.features.find(x => x.id === id); return f ? f.name : (id === 'system' ? 'System' : id); }
function autoLogHTML() {
  if (!AUTO.log) return '<div class="empty">Loading the run log…</div>';
  if (!AUTO.log.length) return '<div class="empty">No runs yet.</div>';
  return `<div class="auto-loglist">${AUTO.log.map(r => {
    let acts = [];
    try { acts = JSON.parse(r.actions || '[]').map(a => a[0]); } catch (e) {}
    const cls = ['ok', 'approved'].includes(r.status) ? 'live' : ['failed', 'blocked'].includes(r.status) ? 'bad' : r.status === 'dry-run' ? 'dry' : r.status === 'asked' ? 'ask' : 'manual';
    return `<div class="auto-logrow">
      <div class="auto-logtop"><b>${esc(autoCardName(r.card))}</b><span class="auto-chip ${cls}">${esc(AUTO_STATUS[r.status] || r.status)}</span><span class="auto-small" style="margin-left:auto">${esc(autoWhen(r.ts))}</span></div>
      <div class="auto-small">${esc(r.reason || '')}${acts.length ? ` · ${r.dry_run ? 'would send' : 'sent'}: ${esc(acts.join(', '))}` : ''}${r.woke ? ' · woke truck' : ''}${String(r.run_id).startsWith('test:') ? ' · test' : ''}</div>
    </div>`;
  }).join('')}</div>`;
}
function autoAlertsHTML() {
  const notes = (AUTO.srv && AUTO.srv.notes) || [];
  if (!notes.length) return '<div class="empty">No alerts yet.</div>';
  return `<div class="auto-loglist">${notes.map(n => {
    const pending = n.approval_id && n.approval_status === 'pending';
    const st = n.approval_id && !pending ? `<span class="auto-chip manual">${esc(n.approval_status === 'skipped' ? 'You skipped' : n.approval_status === 'approved' ? 'Approved' : n.approval_status || '')}</span>` : '';
    return `<div class="auto-logrow${n.read ? '' : ' unread'}">
      <div class="auto-logtop"><b>${esc(n.title)}</b>${st}<span class="auto-small" style="margin-left:auto">${esc(autoWhen(n.ts))}</span></div>
      <div class="auto-act" style="font-size:14px">${esc(n.body)}</div>
      ${pending ? `<button type="button" class="auto-pushbtn" style="margin-top:8px" data-auto="review" data-aid="${esc(n.approval_id)}">Review</button>` : ''}
    </div>`;
  }).join('')}</div>`;
}
function autoTriggerRow(i, value) {
  return `<div class="auto-trow"><span class="n">${i + 1}.</span><input data-trig value="${esc(value)}"><button type="button" class="auto-rm" aria-label="Remove trigger">${autoSvg('minus', '#8b94a1')}</button></div>`;
}
/* v191: Smart Comfort trigger TEXT drives the schedule. scParse mirrors parse_smart_comfort_triggers() in automation.py
   (the server is authoritative; this is only the live preview). Server rules: submitted params apply first, then the parsed
   text overlays them; text identical to what the card shows is not re-parsed. */
const SC_FB1 = '07:50', SC_FB2 = '18:15', SC_DEF = { morning_mode: 'watch', wake_offset_min: 45, evening_mode: 'location' };
const SC_T12 = /(^|[^\d:])(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?m\b\.?/gi;
const SC_T24 = /(^|[^\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g;
const SC_WAKE = /\bwak(?:e|es|ed|ing)\b|\bwoke\b|\bwake-?up\b|\bapple\s*watch\b|\bwatch\b/i;
const SC_LOC = /\bleav(?:e|es|ing)\b|\bleft\b|\blocation\b|\bgeofence\b|\biphone\b/i;
const SC_DUR = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/gi;
const SC_WX = /\b(?:weather|forecasts?|temperature|temp|cold|hot|mild|freeze|freezing|warm)\b/i;   /* = _RE_WEATHER in the newer box automation.py */
const SC_SLOTS = ['morning_mode', 'wake_offset_min', 'depart_1', 'evening_mode', 'depart_2'];
function scHasTriggerForm(f) { return !!(f && f.id === 'smart-comfort' && f.trigger_schema); }
function scHm(x) { const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(x == null ? '' : x)); return m ? [+m[1], +m[2]] : null; }
function scClockLabel(hm) { const p = scHm(hm); return p ? ((p[0] % 12 || 12) + ':' + String(p[1]).padStart(2, '0') + ' ' + (p[0] < 12 ? 'AM' : 'PM')) : ''; }
function scPyRound(x) { const f = Math.floor(x), d = x - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : (f % 2 === 0 ? f : f + 1); }
function scTrigParams(p) {
  p = p || {};
  const off = p.wake_offset_min;
  return { mm: p.morning_mode === 'watch' || p.morning_mode === 'fixed' ? p.morning_mode : SC_DEF.morning_mode,
    off: Number.isInteger(off) && off >= 5 && off <= 180 ? off : SC_DEF.wake_offset_min,
    em: p.evening_mode === 'location' || p.evening_mode === 'fixed' ? p.evening_mode : SC_DEF.evening_mode };
}
function scClockOf(text) {
  const c = [], pad = n => String(n).padStart(2, '0');
  for (const m of text.matchAll(SC_T12)) {
    const h = +m[2], mi = +(m[3] || 0), ap = m[4].toLowerCase();
    if (h >= 1 && h <= 12) { const hh = h % 12 + (ap === 'p' ? 12 : 0); c.push({ a: m.index + m[1].length, b: m.index + m[0].length, hm: pad(hh) + ':' + pad(mi), per: hh >= 12 ? 'pm' : 'am' }); }
  }
  for (const m of text.matchAll(SC_T24)) {
    const a = m.index + m[1].length;
    if (c.some(x => x.a <= a && a < x.b)) continue;
    const h = +m[2], definite = h >= 12 || m[2] === '00';
    c.push({ a, b: m.index + m[0].length, hm: pad(h) + ':' + m[3], per: definite ? (h >= 12 ? 'pm' : 'am') : null });
  }
  if (!c.length) return null;
  c.sort((x, y) => x.a - y.a || x.b - y.b);
  return c[0];
}
function scMinutes(text) {
  const hits = [...text.matchAll(SC_DUR)];
  if (hits.length) { let t = 0; hits.forEach(m => { const n = parseFloat(m[1]); t += m[2].toLowerCase().startsWith('h') ? n * 60 : n; }); return scPyRound(t); }
  const m = /\+\s*(\d+(?:\.\d+)?)/.exec(text) || /(\d+(?:\.\d+)?)\s*(?:after|following)\b/i.exec(text);
  return m ? scPyRound(parseFloat(m[1])) : null;
}
function scParse(triggers, base) {
  base = base || {};
  const t = scTrigParams(base);
  const out = { morning_mode: t.mm, wake_offset_min: t.off, depart_1: base.depart_1, evening_mode: t.em, depart_2: base.depart_2 };
  const warns = [], seen = { morning: 0, evening: 0 };
  const lines = (triggers || []).map(x => String(x).trim()).filter(Boolean);
  lines.forEach((line, i) => {
    const clock = scClockOf(line);
    const rest = clock ? line.slice(0, clock.a) + ' ' + line.slice(clock.b) : line;
    if (SC_WAKE.test(line)) {
      let mins = scMinutes(rest);
      if (mins == null) mins = SC_DEF.wake_offset_min;
      else if (mins < 5 || mins > 180) { const cl = Math.min(180, Math.max(5, mins)); warns.push('"' + line.slice(0, 60) + '": ' + mins + ' min is outside 5–180, so ' + cl + ' min is used.'); mins = cl; }
      out.morning_mode = 'watch'; out.wake_offset_min = mins;
      if (clock) out.depart_1 = clock.hm;
      seen.morning++;
    } else if (SC_LOC.test(line)) {
      out.evening_mode = 'location';
      if (clock) out.depart_2 = clock.hm;
      seen.evening++;
    } else if (clock) {
      let per = clock.per, hm = clock.hm;
      if (per == null) { per = i === 0 ? 'am' : 'pm'; if (per === 'pm' && +hm.slice(0, 2) < 12) hm = String(+hm.slice(0, 2) + 12).padStart(2, '0') + hm.slice(2); }
      if (per === 'am') { out.morning_mode = 'fixed'; out.depart_1 = hm; seen.morning++; }
      else { out.evening_mode = 'fixed'; out.depart_2 = hm; seen.evening++; }
    } else if (SC_WX.test(line)) {
      /* v192: a weather / forecast check with no wake/location/clock trigger is a built-in Smart Comfort condition (cold_below_f / hot_above_f): no schedule change, no warning */
    } else {
      warns.push('"' + line.slice(0, 60) + '" was not recognized automatically, so the schedule for it is unchanged. It needs bot wiring.');
    }
  });
  Object.keys(seen).forEach(k => { if (seen[k] > 1) warns.push('More than one ' + k + ' line was found; the last one is used.'); });
  return { params: out, warnings: warns };
}
function scStatus(params, triggers, custom) {
  const p = Object.assign({}, SC_DEF, params || {});
  const t = scTrigParams(p);
  const d1 = scHm(p.depart_1) ? scClockLabel(p.depart_1) : scClockLabel(SC_FB1);
  const d2 = scHm(p.depart_2) ? scClockLabel(p.depart_2) : scClockLabel(SC_FB2);
  const morning = t.mm === 'watch' ? 'Morning = Apple Watch wake + ' + t.off + ' min (fallback ' + d1 + ')' : 'Morning = Weekdays for ' + d1 + ' departure';
  const evening = t.em === 'location' ? 'Evening = iPhone location (fallback ' + d2 + ')' : 'Evening = Weekdays for ' + d2 + ' departure';
  let warns = [];
  if (custom && triggers && triggers.length) {
    const res = scParse(triggers, p);
    warns = res.warnings.slice();
    const diff = SC_SLOTS.filter(k => res.params[k] !== p[k]);
    if (diff.length) warns.push('The trigger text no longer matches the live schedule (' + diff.map(k => k + ': text ' + res.params[k] + ' vs live ' + p[k]).join(', ') + '). Save the text again to apply it.');
  }
  return { summary: morning + ' · ' + evening, warnings: warns, mm: t.mm, em: t.em };
}
function scSameLines(a, b) { return a.length === b.length && a.every((x, i) => x === b[i]); }
/* Live preview. src = the element that changed: a trigger box (text drives Settings times) or anything else. */
function scPreview(src) {
  const root = document.querySelector('.auto-edit[data-sc="1"]'); if (!root) return;
  const base = JSON.parse(root.dataset.scBase || '{}'), orig = JSON.parse(root.dataset.scOrig || '[]'), custom0 = root.dataset.scCustom === '1';
  const inp = k => root.querySelector(`input[data-param="${k}"]`);
  const params = Object.assign({}, SC_DEF, base);
  ['depart_1', 'depart_2'].forEach(k => { const i = inp(k); if (i && scHm(i.value)) params[k] = i.value; });
  const lines = [...root.querySelectorAll('#auto-trigs input[data-trig]')].map(i => i.value.trim()).filter(Boolean).map(x => x.slice(0, 160)).slice(0, 8);
  let eff = params, custom = custom0, trig = orig, changed = false;
  if (scSameLines(lines, orig)) { /* unchanged text: not re-parsed; Settings edits stand */ }
  else if (!lines.length) { custom = false; trig = []; changed = true; }
  else { changed = true; const res = scParse(lines, params); eff = Object.assign({}, params); Object.keys(res.params).forEach(k => { if (res.params[k] != null) eff[k] = res.params[k]; }); custom = true; trig = lines; }
  /* text-stated departure times show up in Settings; going back to the saved text restores what the user had */
  if (src && src.matches && src.matches('input[data-trig]') || src === 'rows') {
    ['depart_1', 'depart_2'].forEach(k => {
      const i = inp(k); if (!i) return;
      if (changed && eff[k] && i.value !== eff[k]) { if (!i.dataset.scOrig) i.dataset.scOrig = i.value; i.value = eff[k]; }
      else if (!changed && i.dataset.scOrig != null) { i.value = i.dataset.scOrig; delete i.dataset.scOrig; }
    });
  }
  const st = scStatus(eff, trig, custom);
  const lead = Number(eff.lead_min != null ? eff.lead_min : ((inp('lead_min') || {}).value || 15)) || 15;
  const el = document.getElementById('sc-prev'); if (!el) return;
  const fixed = st.mm === 'fixed' || st.em === 'fixed';
  el.innerHTML = `<div class="auto-sched"><b>Active schedule:</b> ${esc(st.summary)}</div>`
    + (fixed ? `<p class="auto-small">Clock times are departure times: the climate starts ${esc(Number(((inp('lead_min') || {}).value) || 15))} min earlier.</p>` : '')
    + (st.em === 'location' ? '<p class="auto-small">The iPhone “Leave Work” Shortcut’s location zone and time window are edited in the Shortcuts app on your iPhone, not here.</p>' : '')
    + (st.warnings.length ? `<div class="auto-note-quiet" role="status">${st.warnings.map(w => `<div>${esc(w)}</div>`).join('')}${changed ? '<div class="auto-note-quiet-sub">Your wording is saved as typed either way.</div>' : ''}</div>` : '');
  const m = { mm: st.mm, em: st.em };
  root.querySelectorAll('[data-sc-dep]').forEach(x => { x.textContent = scDepLabel(x.dataset.scDep, m); });
}
function scFormError(data, form) {
  if (!form || form.dataset.sc !== '1') return '';
  const p = data.params;
  if (!/^\d{1,2}:\d{2}$/.test(p.depart_1 || '')) return 'Enter the morning departure time.';
  if (!/^\d{1,2}:\d{2}$/.test(p.depart_2 || '')) return 'Enter the evening departure time.';
  return '';
}
function autoEditHTML(f) {
  const isNew = !f.id || String(f.id).startsWith('new-');
  const scForm = scHasTriggerForm(f);
  const triggers = (f.triggers && f.triggers.length) ? f.triggers : [''];
  const sch = f.params_schema || {};
  const scm = scModes(f);
  const params = Object.keys(sch).map(k => {
    const s = sch[k], v = (f.params || {})[k];
    const lab = f.id === 'smart-comfort' ? scParamLabel(k, s.label, f) : s.label;
    return `<label><span${scForm && (k === 'depart_1' || k === 'depart_2') ? ` data-sc-dep="${k}"` : ''}>${esc(lab)}</span><input data-param="${esc(k)}" type="${s.type === 'time' ? 'time' : 'number'}"${s.type === 'int' ? ` min="${s.min}" max="${s.max}" inputmode="numeric"` : ''} value="${esc(v)}"></label>`;
  }).join('');
  return `<div class="auto-edit" data-id="${esc(f.id || '')}" data-new="${isNew ? '1' : '0'}"${scForm ? ` data-sc="1" data-sc-base="${esc(JSON.stringify(f.params || {}))}" data-sc-orig="${esc(JSON.stringify(f.triggers || []))}" data-sc-custom="${f.triggers_custom ? '1' : '0'}"` : ''}>
    <label><span>Name</span><input id="auto-name" value="${esc(f.name || '')}" placeholder="Name"></label>
    <label><span>Category</span><select id="auto-cat">${AUTO_CATS.map(c => `<option${c === (f.cat || 'Comfort') ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <label><span>Action</span><textarea id="auto-action" placeholder="What should happen?">${esc(f.action || '')}</textarea></label>
    <div style="margin-bottom:${scForm ? '10' : '18'}px">
      <span class="auto-lab" style="display:block;margin-bottom:6px">Triggers</span>
      <div id="auto-trigs">${triggers.map((t, i) => autoTriggerRow(i, t)).join('')}</div>
      <button type="button" class="auto-addtrig"${scForm ? ' style="margin-bottom:8px"' : ''}>${autoSvg('plus', '#3e8bff', 18)} Add trigger</button>
      ${scForm ? '<p class="auto-small" id="sc-hint">Examples: “30 min after you wake (Apple Watch)”, “Weekdays at 7:45 AM”, “When you leave work (iPhone location)”, “6:00 PM”. Clock times are departure times.</p><div class="auto-prev" id="sc-prev" aria-live="polite"></div>' : ''}
    </div>
    ${params ? `<div class="auto-lab" style="margin-bottom:8px">Settings</div>${params}` : ''}
    ${isNew ? '<p class="auto-small" style="margin:0 0 14px">New cards are saved and synced, but they don’t run until the engine has a rule for them. Tell me what it should do.</p>' : ''}
    ${f.rule ? `<p class="auto-small" style="margin:0 0 14px">What this card is allowed to send is fixed on the server and can’t be changed here.</p>` : ''}
    ${scForm ? '<p class="auto-err" id="sc-err" hidden></p>' : ''}
    ${AUTO.editErr ? `<p class="auto-err">${esc(AUTO.editErr)}</p>` : ''}
    <div class="auto-rowbtns">
      <button type="button" class="auto-btn save"${AUTO.busy ? ' disabled' : ''}>Save</button>
      <button type="button" class="auto-btn cancel">Cancel</button>
    </div>
    ${isNew ? '' : '<button type="button" class="auto-del">Delete automation</button>'}
  </div>`;
}
function renumberTriggers() {
  document.querySelectorAll('#auto-trigs .auto-trow .n').forEach((el, i) => { el.textContent = (i + 1) + '.'; });
}
function autoTitle() {
  if (AUTO.editing != null) return 'Edit automation';
  return AUTO.view === 'log' ? 'Run log' : AUTO.view === 'alerts' ? 'Alerts' : 'Automations';
}
function renderAutomation() {
  const note = document.getElementById('effnote');
  if (note) { note.hidden = true; note.textContent = ''; }
  const main = $('#main');
  if (AUTO.editing != null) {
    const isNew = AUTO.editing === '__new__' || String(AUTO.editing).startsWith('new-');
    const f = isNew && AUTO.editing === '__new__'
      ? { id: 'new-' + Date.now(), cat: 'Comfort', name: '', icon: 'plus', on: true, action: '', triggers: [''] }
      : (AUTO.features.find(x => x.id === AUTO.editing) || { id: AUTO.editing, cat: 'Comfort', name: '', icon: 'plus', on: true, action: '', triggers: [''] });
    if (AUTO.editing === '__new__') { AUTO.editing = f.id; }
    main.innerHTML = autoEditHTML(f);
    if (scHasTriggerForm(f)) scPreview();
  } else if (AUTO.view === 'log') {
    main.innerHTML = autoLogHTML();
  } else if (AUTO.view === 'alerts') {
    main.innerHTML = autoAlertsHTML();
  } else {
    main.innerHTML = autoListHTML();
  }
  setModeClass();
  if (AUTO.view === 'list' && AUTO.editing == null) { void syncAutos(false); void lrLoad(false); lrSchedule(); }
}


function readAutoForm() {
  const name = ($('#auto-name') && $('#auto-name').value || '').trim();
  const cat = ($('#auto-cat') && $('#auto-cat').value) || 'Comfort';
  const action = ($('#auto-action') && $('#auto-action').value || '').trim();
  const trigBox = document.getElementById('auto-trigs');
  const triggers = [...document.querySelectorAll('#auto-trigs input[data-trig]')].map(i => i.value.trim()).filter(Boolean);
  const params = {};
  document.querySelectorAll('.auto-edit input[data-param]').forEach(i => {
    params[i.dataset.param] = i.type === 'number' ? (i.value.trim() === '' ? NaN : Number(i.value)) : i.value;
  });
  const out = { name, cat, action, params };
  if (trigBox) out.triggers = triggers;   /* v191: Smart Comfort sends its trigger text + Settings params (never morning_mode / wake_offset_min / evening_mode: the server parses the text) */
  return out;
}
function defaultIcon(cat) {
  return { Comfort: 'comfort', Security: 'lock', Charging: 'bolt', 'Trips & Calendar': 'trip', Insights: 'brief', System: 'refresh' }[cat] || 'plus';
}
async function autoPost(path, body, okFn) {
  if (AUTO.busy) return;
  AUTO.busy = true;
  try {
    const r = await autoFetch(path, body);
    if (r.state) applyAutoState(r.state);
    if (okFn) okFn(r);
    AUTO.editErr = '';
  } catch (e) {
    if (AUTO.editing != null) AUTO.editErr = e.message === 'no-token' ? 'Enable remote controls first.' : 'Couldn’t save: ' + e.message;
    else AUTO.err = 'Couldn’t save: ' + e.message;
  } finally {
    AUTO.busy = false;
    renderAutomation();
  }
}
async function autoOpenView(v) {
  AUTO.view = v; AUTO.open = null;
  if (v === 'log') {
    AUTO.log = null; renderAutomation();
    try { AUTO.log = (await autoFetch('/log?limit=120')).runs || []; } catch (e) { AUTO.log = []; AUTO.err = 'Couldn’t load the run log.'; }
  } else if (v === 'alerts') {
    renderAutomation();
    try { await autoFetch('/notes/read', {}); applyAutoState(await autoFetch('/state')); } catch (e) {}
  }
  if (S.mode === 'automation') renderAutomation();
}
function handleAutoClick(e) {
  const tool = e.target.closest('[data-auto]');
  if (tool) {
    const a = tool.dataset.auto;
    if (a === 'enable') {
      // v145: CONTROL is a const in control.js, so it must be exported on window. Open the passcode form and switch to Control.
      if (window.CONTROL) { CONTROL.enablePrompt = true; CONTROL.enableError = ''; CONTROL.view = 'home'; CONTROL.enableFrom = 'automation'; }
      if (S.mode !== 'control') goMode('control');
      else render();
      return;
    }
    if (a === 'pause') { const p = !(AUTO.srv && AUTO.srv.paused); void autoPost('/pause', { paused: p }); return; }
    if (a === 'log' || a === 'alerts') { void autoOpenView(a); return; }
    if (a === 'push-on') { void autoEnablePush(); return; }
    if (a === 'review') { void openApproval(tool.dataset.aid); return; }
  }
  if (e.target.closest('.auto-add')) { AUTO.editing = '__new__'; AUTO.open = null; AUTO.editErr = ''; renderAutomation(); return; }
  const sw = e.target.closest('.auto-sw');
  if (sw) {
    const id = sw.closest('.auto-card').dataset.id;
    const f = AUTO.features.find(x => x.id === id);
    if (f) { f.on = !f.on; renderAutomation(); void autoPost('/card', { id, on: f.on }); }
    return;
  }
  const pen = e.target.closest('.auto-pen');
  if (pen) { AUTO.editing = pen.closest('.auto-card').dataset.id; AUTO.editErr = ''; renderAutomation(); return; }
  const chev = e.target.closest('.auto-chev') || e.target.closest('.auto-hit');
  if (chev) { const id = chev.closest('.auto-card').dataset.id; AUTO.open = AUTO.open === id ? null : id; renderAutomation(); return; }
  if (e.target.closest('.auto-addtrig')) {
    const box = $('#auto-trigs');
    if (box) { box.insertAdjacentHTML('beforeend', autoTriggerRow(box.querySelectorAll('.auto-trow').length, '')); const ni = box.querySelector('.auto-trow:last-child input'); if (ni) ni.focus(); }
    scPreview('rows');
    return;
  }
  const rm = e.target.closest('.auto-rm');
  if (rm) { const row = rm.closest('.auto-trow'); if (row) row.remove(); renumberTriggers(); scPreview('rows'); return; }
  if (e.target.closest('.auto-btn.save')) {
    const form = $('.auto-edit');
    const data = readAutoForm();
    if (!data.name) { const el = $('#auto-name'); if (el) el.focus(); return; }
    const scErr = scFormError(data, form);
    if (scErr) { const el = $('#sc-err'); if (el) { el.textContent = scErr; el.hidden = false; el.scrollIntoView({ block: 'nearest' }); } return; }
    const isNew = form.dataset.new === '1';
    const body = isNew ? { name: data.name, cat: data.cat, action: data.action, triggers: data.triggers, on: true, icon: defaultIcon(data.cat) }
      : { id: form.dataset.id, ...data };
    void autoPost('/card', body, r => { AUTO.editing = null; AUTO.open = r.id; });
    return;
  }
  if (e.target.closest('.auto-btn.cancel')) { AUTO.editing = null; AUTO.editErr = ''; renderAutomation(); return; }
  if (e.target.closest('.auto-del')) {
    if (!confirm('Delete this automation?')) return;
    const id = $('.auto-edit').dataset.id;
    void autoPost('/card/delete', { id }, () => { AUTO.editing = null; if (AUTO.open === id) AUTO.open = null; });
  }
}

/* ---- Approval sheet (ask-first). Single-use, 10-minute, server-side checks. ---- */
let AUTO_APPR_TIMER = 0;
function closeApproval() { clearInterval(AUTO_APPR_TIMER); $('#sheet').classList.add('hidden'); $('#sheet').classList.remove('auto-sheet'); }
async function openApproval(aid, act) {
  const sheet = $('#sheet'), bodyEl = $('#sheetbody');
  sheet.classList.add('auto-sheet');
  bodyEl.innerHTML = '<p class="auto-small">Loading request…</p>';
  sheet.classList.remove('hidden');
  if (!autoToken()) {
    bodyEl.innerHTML = `<h3 class="auto-sheet-h">Approval</h3><p class="auto-act">Enable remote controls on this device first (Control tab → Enable remote controls), then open this alert again.</p>
      <div class="auto-rowbtns" style="margin:16px 0 0"><button type="button" class="auto-btn cancel" id="appr-close">Close</button></div>`;
    $('#appr-close').onclick = closeApproval; return;
  }
  let a;
  try { a = await autoFetch('/approval?id=' + encodeURIComponent(aid)); }
  catch (e) { bodyEl.innerHTML = `<h3 class="auto-sheet-h">Approval</h3><p class="auto-act">That request wasn’t found.</p><div class="auto-rowbtns" style="margin:16px 0 0"><button type="button" class="auto-btn cancel" id="appr-close">Close</button></div>`; $('#appr-close').onclick = closeApproval; return; }
  const pending = a.status === 'pending';
  bodyEl.innerHTML = `<div class="auto-sheet-top"><span class="auto-chip ask">Ask first</span>${a.dry_run ? '<span class="auto-chip dry">Dry run</span>' : ''}<span class="auto-small" id="appr-left" style="margin-left:auto"></span></div>
    <h3 class="auto-sheet-h">${esc(a.label)}?</h3>
    <p class="auto-small" style="margin:0 0 6px">${esc(a.card_name)}</p>
    <p class="auto-act">${esc(a.body)}</p>
    ${a.dry_run ? '<p class="auto-small">Dry run: approving records what would happen and sends nothing to the truck.</p>' : ''}
    ${pending ? `${a.needs_pin ? '<label class="auto-field"><span>Your 8-digit PIN</span><input id="appr-pin" type="password" inputmode="numeric" pattern="[0-9]*" enterkeyhint="go" autocomplete="off" maxlength="8"></label>' : ''}
      <p class="auto-err" id="appr-err" hidden></p>
      <div class="auto-rowbtns" style="margin:16px 0 0">
        <button type="button" class="auto-btn cancel" id="appr-skip">Skip</button>
        <button type="button" class="auto-btn save" id="appr-go">Approve</button>
      </div>` : `<p class="auto-act"><b>This request was already ${esc(a.status === 'approved' ? 'approved' : a.status === 'skipped' ? 'skipped' : a.status)}.</b></p>
      <div class="auto-rowbtns" style="margin:16px 0 0"><button type="button" class="auto-btn cancel" id="appr-close">Close</button></div>`}`;
  const left = $('#appr-left');
  const tickLeft = () => {
    const s = a.expires - Math.floor(Date.now() / 1000);
    if (left) left.textContent = pending ? (s > 0 ? `Expires in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'Expired') : '';
  };
  tickLeft(); clearInterval(AUTO_APPR_TIMER); AUTO_APPR_TIMER = setInterval(tickLeft, 1000);
  if (!pending) { $('#appr-close').onclick = closeApproval; return; }
  const err = m => { const el = $('#appr-err'); el.hidden = false; el.textContent = m; };
  const send = async decision => {
    const pin = $('#appr-pin') ? $('#appr-pin').value : '';
    if (decision === 'approve' && $('#appr-pin') && !/^\d{8}$/.test(pin)) { err('Enter your 8-digit PIN.'); return; }   // v144: PIN only (no typed word)
    if ($('#appr-pin')) $('#appr-pin').value = '';
    try {
      const r = await autoFetch('/approval', { id: a.id, decision, pin });
      bodyEl.innerHTML = `<h3 class="auto-sheet-h">${decision === 'skip' ? 'Skipped' : r.status === 'dry-run' ? 'Approved (dry run)' : r.status === 'ok' ? 'Done' : 'Not done'}</h3>
        <p class="auto-act">${decision === 'skip' ? 'Nothing was sent to the truck.' : r.status === 'dry-run' ? `Would have sent: ${esc(a.label)}. Nothing was sent to the truck.` : r.status === 'ok' ? `${esc(a.label)} sent${r.result && r.result.confirmed ? ' and confirmed.' : '. Not yet confirmed by the truck.'}` : esc((r.result && r.result.blocked) || 'The command didn’t go through.')}</p>
        <div class="auto-rowbtns" style="margin:16px 0 0"><button type="button" class="auto-btn cancel" id="appr-close">Close</button></div>`;
      clearInterval(AUTO_APPR_TIMER);
      $('#appr-close').onclick = closeApproval;
      void syncAutos(true);
    } catch (e) {
      err(e.message === 'confirm mismatch' ? 'Please try again.' : e.message === 'auth failed' ? 'That PIN didn’t work.' : e.message === 'expired' ? 'This request expired.' : 'Couldn’t send: ' + e.message);
    }
  };
  $('#appr-go').onclick = () => send('approve');
  $('#appr-skip').onclick = () => send('skip');
  if (act === 'skip') setTimeout(() => $('#appr-skip') && $('#appr-skip').focus(), 50);
  else setTimeout(() => { const el = $('#appr-pin') || $('#appr-go'); el && el.focus(); }, 50);
  if ($('#appr-pin')) $('#appr-pin').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); send('approve'); } });
}

/* ---- Web Push setup ---- */
function autoB64u(s) { const p = '='.repeat((4 - s.length % 4) % 4); const b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); }
async function autoEnablePush() {
  AUTO.busy = true; AUTO.pushMsg = 'Turning on alerts…'; renderAutomation();
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Notifications weren’t allowed.');
    const reg = await navigator.serviceWorker.ready;
    const { key } = await autoFetch('/push/key');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: autoB64u(key) });
    await autoFetch('/push/subscribe', { subscription: sub.toJSON() });
    await autoFetch('/push/test', {});
    localStorage.setItem('ht_push_on', '1');
    AUTO.pushMsg = 'Alerts are on. A test alert is on its way.';
  } catch (e) {
    AUTO.pushMsg = 'Couldn’t turn on alerts: ' + (e.message || e);
  } finally {
    AUTO.busy = false; void syncAutos(true); renderAutomation();
  }
}
function autoHandleHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const aid = h.get('approve');
  if (aid) {
    history.replaceState(null, '', location.pathname);
    S.mode = 'automation'; localStorage.setItem('ht_mode', 'automation'); render();
    void openApproval(aid, h.get('act'));
  } else if (location.hash === '#alerts') {
    history.replaceState(null, '', location.pathname);
    S.mode = 'automation'; render(); void autoOpenView('alerts');
  }
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', ev => {
    const d = ev.data || {};
    if (d.type === 'ht-open' && d.hash) { location.hash = d.hash; autoHandleHash(); }
  });
}



async function render() {
  stopPlayers();
  for (const k in MAPS) { try { MAPS[k].remove(); } catch (e) {} delete MAPS[k]; }
  localStorage.setItem('ht_view', S.view);
  localStorage.setItem('ht_mode', S.mode);
  setTitle();
  if (S.mode === 'automation') {
    renderAutomation();
    return;
  }
  if (S.mode === 'report') {
    if (window.renderReport) renderReport();
    return;
  }
  if (S.mode === 'control') {
    if (window.renderControl) renderControl();
    return;
  }
  if (S.mode === 'customization') {
    if (window.renderLightShow) renderLightShow(document.getElementById('main'));
    return;
  }
  if (S.mode === 'daily') {
    if (window.renderDaily) renderDaily();
    return;
  }
  if (TAB_OF[S.mode] === 'trips') {
    if (window.renderTrips) renderTrips();
    return;
  }
  renderSummary();
  const main = $('#main');
  try {
    main.innerHTML = S.view === 'day' ? await viewDay() : S.view === 'week' ? await viewWeek() : S.view === 'month' ? await viewMonth() : await viewYear();
  } catch (e) { main.innerHTML = `<div class="empty">Couldn't load: ${esc(e.message)}</div>`; }
  placeEFilter();   // v111: re-home the filter in the new Timeline row
  setEffDef();   // v164: Energy footnote, once at the bottom of every period
  document.querySelectorAll('#main .tl-ev.open').forEach(li => tlOpenMap(li));   // v97: cards left open across re-renders get their map back
  const meta = S.meta, upd = new Date(meta.generated * 1000).toLocaleString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  $('#foot').innerHTML = `Updated ${upd} ET · DTE ${esc(meta.plan)} · premium $${(+meta.gas_home).toFixed(2)} · ${meta.mpg} mpg${meta.pending ? ` · <span class="tag">${meta.pending} charge price to confirm</span>` : ''}<br><a href="#" id="info">How costs are calculated</a> · <a href="#" id="lockout">Lock</a>`;
  $('#info').onclick = e => { e.preventDefault(); showInfo(); };
  $('#lockout').onclick = e => { e.preventDefault(); localStorage.removeItem('ht_key'); location.reload(); };
}

function showInfo() {
  const m = S.meta, r = m.home_rates || {};
  $('#sheetbody').innerHTML = `<h3 style="margin-top:0">How costs are calculated</h3>
  <p style="color:var(--mut);font-size:13px">Each trip's electric cost = kWh used × the average cost of the energy in the battery. Home charging is priced minute by minute by DTE time-of-day period (with charging losses); Supercharger sessions use Tesla's actual bill; other chargers use the price you confirm. Gas cost = miles ÷ mpg × that day's local premium price (AAA metro average, adjusted to your ${esc(m.gas_station)} baseline at home). Saved = gas − electric.</p>
  <button class="pill" onclick="document.getElementById('sheet').classList.add('hidden')">Close</button>`;
  $('#sheet').classList.remove('hidden');
}
function move(dir) {
  if (S.mode === 'daily') { if (window.moveDaily) moveDaily(dir); return; }
  if (S.mode === 'automation' || S.mode === 'control' || S.mode === 'customization' || TAB_OF[S.mode] === 'trips') return;
  if (S.mode === 'report') { if (window.moveReport) moveReport(dir); return; }
  const c = new Date(S.cur);
  if (S.view === 'day') c.setDate(c.getDate() + dir);
  else if (S.view === 'week') c.setDate(c.getDate() + 7 * dir);
  else if (S.view === 'month') { c.setDate(1); c.setMonth(c.getMonth() + dir); }
  else c.setFullYear(c.getFullYear() + dir);
  S.cur = c; OPEN.clear(); render();
}
function wire() {
  $('#prev').onclick = () => move(-1); $('#next').onclick = () => move(1);
  $('#today').onclick = () => { S.cur = todayD(); OPEN.clear(); render(); };
  document.querySelectorAll('#seg button').forEach(b => b.onclick = () => { S.view = b.dataset.v; OPEN.clear(); render(); });
  document.querySelectorAll('#tabbar button').forEach(b => {
    b.onclick = () => {
      const tab = b.dataset.mode;
      if (!tab) return;
      const mode = TAB_OF[S.mode] === tab ? S.mode : tabLastMode(tab);
      if (mode === S.mode) {
        if (mode === 'automation' && (AUTO.editing != null || AUTO.view !== 'list')) { AUTO.editing = null; AUTO.view = 'list'; render(); }
        if (mode === 'control' && window.CONTROL && CONTROL.view !== 'home') { CONTROL.view = 'home'; CONTROL.detail = null; render(); }
        if (mode === 'tripsplan' && window.TRIPS_UI && TRIPS_UI.detail) { TRIPS_UI.detail = null; render(); }
        return;
      }
      goMode(mode);
    };
  });
  $('#autoback').onclick = () => { if (AUTO.editing != null) AUTO.editing = null; else AUTO.view = 'list'; render(); };
  $('#main').addEventListener('input', e => { if (S.mode === 'automation' && e.target.closest && e.target.closest('.auto-edit[data-sc="1"]')) { scPreview(e.target); const er = $('#sc-err'); if (er) er.hidden = true; } });
  $('#main').addEventListener('click', e => {
    if (S.mode === 'automation') { handleAutoClick(e); return; }
    if (S.mode === 'control') { if (window.handleControlClick) { handleControlClick(e); } return; }
    if (S.mode === 'customization') return;
    if (S.mode === 'daily') { if (window.handleDailyClick) handleDailyClick(e); return; }
    if (TAB_OF[S.mode] === 'trips') { if (window.handleTripsClick) handleTripsClick(e); return; }
    const fh = e.target.closest('.fhd');
    if (fh) {
      const box = fh.closest('.fbox'), id = box && box.dataset.id;
      const open = box.classList.toggle('open');
      fh.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (id) { if (open) OPEN.add(id); else OPEN.delete(id); }
      return;
    }
    const mt = e.target.closest('.maptoggle'); if (mt) { toggleMap(+mt.closest('.trip').dataset.trip); return; }
    const th = e.target.closest('.tl-head');
    if (th) { tlToggle(th.closest('.tl-ev')); return; }
    if (e.target.closest('.tl-detail')) return;   // clicks inside an opened detail keep their own behaviour
    const d = e.target.closest('[data-day]'), mo = e.target.closest('[data-month]');
    if (d) { const [y, mon, da] = d.dataset.day.split('-').map(Number); S.cur = new Date(y, mon - 1, da); S.view = 'day'; OPEN.clear(); render(); }
    else if (mo) { S.cur = new Date(S.cur.getFullYear(), +mo.dataset.month, 1); S.view = 'month'; OPEN.clear(); render(); }
  });
  $('#sheet').onclick = e => { if (e.target.id === 'sheet') { if (typeof closeApproval === 'function') closeApproval(); else $('#sheet').classList.add('hidden'); } };
  let x0 = null, y0 = null;
  document.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  document.addEventListener('touchend', e => {
    if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy) && $('#sheet').classList.contains('hidden')) move(dx < 0 ? 1 : -1);
    x0 = null;
  }, { passive: true });
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && S.key) { try { await loadMeta(); S.months = {}; render(); } catch (e) {} }
  });
}
async function start() {
  S.cur = todayD();
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('k')) { try { await unlock(hash.get('k')); } catch (e) {} history.replaceState(null, '', location.pathname); }
  const saved = localStorage.getItem('ht_key');
  if (!S.meta && saved) { S.key = b64(saved); try { await loadMeta(); } catch (e) { S.meta = null; } }
  if (!S.meta) {
    $('#lock').classList.remove('hidden');
    $('#lockform').onsubmit = async e => {
      e.preventDefault(); $('#lockerr').textContent = 'Unlocking…';
      try { await unlock($('#pass').value.trim().toLowerCase()); $('#lock').classList.add('hidden'); show(); }
      catch (err) { $('#lockerr').textContent = 'That passcode didn\u2019t work.'; }
    };
    return;
  }
  show();
}
function show() { $('#app').classList.remove('hidden'); wire(); render(); try { autoHandleHash(); } catch (e) {} }
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  let reloading = false;
  const reloadOnce = v => {
    if (reloading) return;
    const key = 'ht-sw-reloaded:' + (v || '1');
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch (err) {}
    reloading = true;
    location.reload();
  };
  navigator.serviceWorker.addEventListener('message', ev => {
    const d = ev.data || {};
    if (d && d.type === 'ht-sw-updated') reloadOnce(d.v);
  });
  // A new worker took over a page that was already controlled — reload once.
  // Skip if this load had no controller yet, so the first install doesn't loop.
  if (navigator.serviceWorker.controller) {
    navigator.serviceWorker.addEventListener('controllerchange', () => reloadOnce('controller'));
  }
}
window.htStart = start;
start();
