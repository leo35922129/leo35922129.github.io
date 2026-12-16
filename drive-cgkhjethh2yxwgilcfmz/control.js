/* Control + Software UI. Commands go to the droplet API. No tokens or PINs in this file. */
'use strict';
const CONTROL = {
  view: 'home',          // home | software | software-detail
  detail: null,
  notes: null,
  waking: false,         // kept only so leftover overlays can be cleared; no modal
  wakeLabel: '',
  confirm: null,         // {id, title, word, go, body, cmd}
  st: null,
  busy: false,           // no longer blocks taps; drain uses drainRunning
  result: null,          // {ok, text}
  enablePrompt: false,
  enableError: '',
  enableBusy: false,
  // v150: non-blocking wake + command queue
  wake: {phase: 'idle', detail: '', startedAt: 0},  // idle | waking | awake | sent | failed
  queue: [],
  opt: {},
  debounce: {},
  drainRunning: false,
  pinGate: false,
  qid: 1
};
const CTL_CMD_TIMEOUT_MS = 60000;
const CTL_DEBOUNCE_MS = 1200;
const CTL_SENT_HOLD_MS = 4000;
/* Dec 16 2026 climate confirmation: the server re-reads vehicle_data for ~11 s after a climate command; if it still is not
   confirmed, the app keeps re-checking the cached status (GET /status, never wakes the truck) until 10 s after the send. */
const CTL_CONFIRM_MS = 10000;
const CTL_CONFIRM_POLL_MS = 2000;
const CTL_CLIMATE_CMDS = ['climate-on', 'climate-off', 'climate-set-temp'];
window.CONTROL = CONTROL;
const CTL_API = 'https://146-190-255-1.sslip.io/control';
const CTL_TOKEN_KEY = 'ht_control_token';

const ctlIco = (d, box='0 0 24 24') =>
  `<svg viewBox="${box}" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICONS = {
  climate: ctlIco('<path d="M12 3v6M8 6.5 12 9l4-2.5"/><circle cx="12" cy="15.5" r="5.5"/>'),
  lock: ctlIco('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  unlock: ctlIco('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/>'),
  sentry: ctlIco('<path d="M12 4 5 7v5c0 4.2 3 7.2 7 8.5 4-1.3 7-4.3 7-8.5V7z"/><circle cx="12" cy="12" r="2"/>'),
  bolt: ctlIco('<path d="m11 3-6 10h6l-1 8 7-11h-6z"/>'),
  port: ctlIco('<rect x="7" y="4" width="10" height="14" rx="2"/><path d="M9 18v2h6v-2"/>'),
  defrost: ctlIco('<path d="M5 19h14M7 16c2-4 4-9 5-13 1 4 3 9 5 13"/><path d="M9 10h.01M15 12h.01"/>'),
  seat: ctlIco('<path d="M7 14V8a3 3 0 0 1 6 0v6"/><path d="M6 18h12M8 14h8v4H8z"/>'),
  wheel: ctlIco('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 5v5M7.2 15.5 10 13M16.8 15.5 14 13"/>'),
  honk: ctlIco('<path d="M4 10v4h3l4 3V7L7 10H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 7a7 7 0 0 1 0 10"/>'),
  flash: ctlIco('<path d="M8 12a5 5 0 0 1 8 0M5.5 9.5a8 8 0 0 1 13 0M12 16v.01"/><circle cx="12" cy="19" r="1"/>'),
  window: ctlIco('<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M5 10h14"/>'),
  tonneau: ctlIco('<path d="M4 15h16v3H4z"/><path d="M5 15V9h14v6"/>'),
  media: ctlIco('<circle cx="8" cy="16" r="2.5"/><circle cx="17" cy="14" r="2.5"/><path d="M10.5 16V7l9-2v9"/>'),
  wake: ctlIco('<path d="M12 4v4M12 16v4M4 12h4M16 12h4M6.5 6.5l2.5 2.5M15 15l2.5 2.5M17.5 6.5 15 9M9 15l-2.5 2.5"/>'),
  frunk: ctlIco('<path d="M5 14h14l-1.5 5h-11z"/><path d="M7 14V9l5-3 5 3v5"/>'),
  trunk: ctlIco('<path d="M4 15h16v4H4z"/><path d="M6 15V10h12v5"/>'),
  start: ctlIco('<circle cx="12" cy="12" r="8"/><path d="m10 9 6 3-6 3z"/>'),
  chev: ctlIco('<path d="m9 6 6 6-6 6"/>'),
  cabin: ctlIco('<path d="M10 13.2V7a2 2 0 1 1 4 0v6.2a3.2 3.2 0 1 1-4 0z"/><path d="M12 8.5v6"/>'),
  software: ctlIco('<rect x="5" y="6" width="14" height="12" rx="2"/><path d="M8 10h8M8 14h5"/>')
};

function ctlEsc(s){ return String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function blank(v){ return v ? ctlEsc(v) : '<span class="sw-blank">Not recorded</span>'; }
function loadNotes(){
  const sw = controlMeta().software || {};
  CONTROL.notes = {by_version: sw.by_version || {}};
  return Promise.resolve(CONTROL.notes);
}

function dash(v){ return (v === null || v === undefined || v === '') ? '—' : v; }
function controlMeta(){
  const m = (typeof S !== 'undefined' && S.meta) ? S.meta : {};
  return { status: m.control || {}, software: m.software || {} };
}
function initControlState(){
  const {status} = controlMeta();
  CONTROL.st = Object.assign({}, status);
  CONTROL.notes = (controlMeta().software || {}).by_version ? {by_version: controlMeta().software.by_version} : {by_version: (controlMeta().software || {}).by_version || {}};
}

function setControlChrome(){
  const app = document.getElementById('app');
  if (!app) return;
  const on = (typeof S !== 'undefined' && S.mode === 'control');
  app.classList.toggle('mode-control', !!on);
  const head = document.getElementById('ctlhead');
  if (head) head.classList.toggle('hidden', !on);
  const back = document.getElementById('ctlback');
  const title = document.getElementById('ctltitle');
  const sub = CONTROL.view !== 'home';
  if (back) back.classList.toggle('hidden', !on || !sub);
  if (head) head.classList.toggle('is-sub', !!sub);
  if (title){
    title.textContent = CONTROL.view === 'home' ? 'Vehicle Control' : 'Software';
  }
}

function seedControlState(){
  if (CONTROL.st) return;
  const {status} = controlMeta();
  CONTROL.st = Object.assign({}, status);
  CONTROL.stSource = CONTROL.stSource || 'published';
}
function renderControl(){
  seedControlState();
  setControlChrome();
  const main = document.getElementById('main');
  if (!main) return;
  if (window.LS && typeof window.LS.stopPlay === 'function') window.LS.stopPlay();
  if (CONTROL.view === 'software' || CONTROL.view === 'software-detail') {
    loadNotes().then(() => { if (S.mode === 'control') paintSoftware(main); });
    paintSoftware(main);
    return;
  }
  paintControlHome(main);
}

function paintControlHome(main){
  const raw = CONTROL.st || {};
  const st = ctlView(raw);
  const fresh = ctlIsFresh(raw);
  const driving = fresh && st.gear && st.gear !== 'P' && st.gear !== 'N';
  /* v115: Parked/Driving pill removed from the hero row (Lei). Motion state still shows on the Location card. */
  const batLv = st.battery_pct == null ? '' : (+st.battery_pct >= 50 ? 'lv-ok' : +st.battery_pct >= 20 ? 'lv-mid' : 'lv-low');
  const clim = ctlClimateLabel(st, fresh);
  const charge = st.plugged_in == null && !st.charging_state ? '—' : (st.plugged_in ? dash(st.charging_state || 'Plugged in') : 'Unplugged');
  const live = ctlLiveLabel(st, fresh);
  const srcParts = [];
  if (st.last_seen_et) srcParts.push((fresh ? 'Live ' : 'Last seen ') + st.last_seen_et);
  if (st.tessie_et && st.tessie_et !== st.last_seen_et) srcParts.push('Tessie ' + st.tessie_et);
  const srcLine = srcParts.length ? srcParts.join(' · ') : 'Status unavailable';
  const cabin = (st.cabin_f == null && st.outside_f == null) ? '—' : `${dash(st.cabin_f)}°F / ${dash(st.outside_f)}°F`;
  const doors = ctlLockWord(st);
  const doorsRead = ctlLockRead(st);
  const sentry = st.sentry == null ? '—' : (st.sentry ? 'On' : 'Off');
  const swVer = dash(st.software_version);
  main.innerHTML = `
    <section class="ctl-status glow-graphite">
      <div class="ctl-hero">
        <div class="ctl-hb"><span class="ctl-hi bat ${batLv}" aria-hidden="true"><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7" width="17" height="10" rx="2.2"/><path d="M22 10.5v3"/><path d="M6 10.5v3M9.5 10.5v3M13 10.5v3"/></svg></span><div><div class="n bat ${batLv}">${st.battery_pct == null ? '—' : st.battery_pct}${st.battery_pct == null ? '' : '<small>%</small>'}</div><div class="k">Battery</div></div></div>
        <div class="ctl-hgap" aria-hidden="true"></div>
        <div class="ctl-hb"><span class="ctl-hi rng" aria-hidden="true"><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 17.5a8.5 8.5 0 1 1 15.6 0"/><path d="M12 15.5l4.2-5"/><circle cx="12" cy="15.5" r="1.4"/></svg></span><div><div class="n rng">${st.rated_range_mi == null ? '—' : st.rated_range_mi}${st.rated_range_mi == null ? '' : '<small> mi</small>'}</div><div class="k">Rated range</div></div></div>
      </div>
      <div class="ctl-chips">
        <div class="ctl-chip${st.locked === false ? ' alert' : ''}" title="${ctlEsc(ctlLockText(st))}" aria-label="Doors: ${ctlEsc(ctlLockText(st))}">
          <span class="ic">${ICONS.lock}</span>
          <span class="k">Doors</span>
          <span class="v">${doors}</span>
          ${doorsRead && st.locked != null ? `<span class="rd">read ${ctlEsc(doorsRead)}</span>` : ''}
        </div>
        <div class="ctl-chip${fresh && st.climate_on ? ' on' : ''}">
          <span class="ic">${ICONS.climate}</span>
          <span class="k">Climate</span>
          <span class="v">${clim}</span>
        </div>
        <div class="ctl-chip">
          <span class="ic">${ICONS.cabin}</span>
          <span class="k">Cabin / out</span>
          <span class="v">${cabin}</span>
        </div>
        <div class="ctl-chip">
          <span class="ic">${ICONS.bolt}</span>
          <span class="k">Charging</span>
          <span class="v">${typeof charge === 'string' ? ctlEsc(charge) : '—'}</span>
        </div>
        <div class="ctl-chip${st.sentry ? ' on' : ''}">
          <span class="ic">${ICONS.sentry}</span>
          <span class="k">Sentry</span>
          <span class="v">${sentry}</span>
        </div>
        <button type="button" class="ctl-chip ctl-chip-link" data-act="open-software" aria-label="Open software ${ctlEsc(String(swVer))}">
          <span class="ic">${ICONS.software}</span>
          <span class="k">Software</span>
          <span class="v" title="${ctlEsc(String(swVer))}">${ctlEsc(String(swVer).split('.').slice(0, 3).join('.'))}</span>
          <span class="ctl-chev" aria-hidden="true">${ICONS.chev}</span>
        </button>
      </div>
      ${ctlNotesHtml(st)}
      ${ctlRefreshRow(fresh, live + (srcParts.length > 1 ? ' · ' + srcParts.slice(1).join(' · ') : ''))}
      <div id="ctl-loc-slot"></div>
    </section>

    <div class="ctl-secrow"><div class="ctl-sec">Quick controls</div>${ctlWakePill()}</div>
    ${ctlEnableBlock()}
    ${CONTROL.result ? `<p class="ctl-result${CONTROL.result.ok ? ' ok' : ' err'}">${ctlEsc(CONTROL.result.text)}</p>` : ''}
    <div class="ctl-grid">
      ${wideClimate(st)}
      ${btn('lock', 'Lock', {html: ctlLockHtml(st)}, ICONS.lock, !!st.locked)}
      ${btn('sentry', 'Sentry', st.sentry == null ? '—' : (st.sentry ? 'On' : 'Off'), ICONS.sentry, !!st.sentry)}
      ${wideCharge(st)}
      ${btn('defrost', 'Defrost', st.defrost == null ? '—' : (st.defrost ? 'On' : 'Off'), ICONS.defrost, !!st.defrost)}
      ${btn('seat-l', 'Driver seat', heatLabel(st.seat_heater_left), ICONS.seat, st.seat_heater_left>0)}
      ${btn('seat-r', 'Passenger seat', heatLabel(st.seat_heater_right), ICONS.seat, st.seat_heater_right>0)}
      ${btn('wheel', 'Steering heat', st.steering_heat ? 'On' : 'Off', ICONS.wheel, st.steering_heat)}
      ${btn('honk', 'Honk', 'Horn', ICONS.honk, false)}
      ${btn('flash', 'Flash lights', 'Lights', ICONS.flash, false)}
      ${btn('windows-close', 'Close windows', st.windows_closed == null ? '—' : (st.windows_closed ? 'Closed' : 'Open'), ICONS.window, !!st.windows_closed)}
      ${btn('tonneau-close', 'Close tonneau', st.tonneau === 'closed' ? 'Closed' : st.tonneau, ICONS.tonneau, st.tonneau==='closed')}
      ${btn('port', 'Charge port', st.charge_port_open == null ? '—' : (st.charge_port_open ? 'Open' : 'Closed'), ICONS.port, !!st.charge_port_open)}
      ${btn('media', 'Media', 'Not recorded', ICONS.media, false)}
      ${btn('wake', 'Wake', st.vehicle_state ? (st.vehicle_state === 'online' ? 'Online' : ctlEsc(st.vehicle_state)) : '—', ICONS.wake, st.vehicle_state==='online')}
    </div>

    <div class="ctl-sec risk">Needs confirm</div>
    <p class="ctl-soon">These need your 8-digit PIN each time.</p>
    <div class="ctl-risk">
      ${rbtn('unlock', 'Unlock', 'Needs your 8-digit PIN', ICONS.unlock)}
      ${rbtn('tonneau-open', 'Open tonneau', 'Needs your 8-digit PIN', ICONS.tonneau)}
      ${rbtn('frunk', 'Open frunk', 'There is no frunk close · needs your PIN', ICONS.frunk)}
      ${rbtn('trunk', 'Open trunk', 'Needs your 8-digit PIN', ICONS.trunk)}
      ${rbtn('windows-vent', 'Vent windows', 'Needs your 8-digit PIN', ICONS.window)}
    </div>

  `;
  mountCtlLoc();
  void ctlWxLoad();
  clearWake();
  if (CONTROL.confirm) paintConfirm();
  if (typeof S !== 'undefined' && S.mode === 'control' && ctlReady() && !CONTROL._statusOnce && !CONTROL.busy && !CONTROL.refreshing) {
    CONTROL._statusOnce = true;
    void refreshStatus({wake: false, fromUser: false});
  }
  if (!ctlReady() && CONTROL.enablePrompt) {
    const pinp = document.getElementById('ctlenablepass');
    if (pinp) {
      pinp.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); void submitEnable(); }
      });
      if (!CONTROL.enableBusy) {
        // goMode() scrolls to top after render, and the form sits below the status+map
        // (often under the tab bar). Reveal it after that scroll, and again after the map resizes.
        setTimeout(ctlRevealEnable, 50);
        setTimeout(ctlRevealEnable, 400);
      }
    }
  }
}
function ctlRevealEnable(){
  if (!CONTROL.enablePrompt || ctlReady()) return;
  const box = document.getElementById('ctl-enable');
  if (box) box.scrollIntoView({ block: 'center', behavior: 'auto' });
  const pinp = document.getElementById('ctlenablepass');
  if (pinp && !CONTROL.enableBusy) {
    try { pinp.focus(); } catch (e) {}
  }
}

function heatLabel(n){ return n ? ['Off','Low','Med','High'][n] || String(n) : 'Off'; }
function ctlReady(){ return !!ctlToken(); }
function ctlCmdDisabled(){ return !ctlReady(); }
function ctlDis(){ return ctlCmdDisabled() ? ' disabled' : ''; }
function btn(id, name, st, icon, on, key){
  const k = key || id;
  return `<button type="button" class="ctl-btn${on?' on':''}${ctlQState(k)?' pending':''}" data-act="${id}"${ctlDis()}><span class="ic">${icon}</span><span class="nm">${name}${ctlQMark(k)}</span><span class="st">${st && st.html != null ? st.html : ctlEsc(dash(st))}</span></button>`;
}
function rbtn(id, name, st, icon){
  const q = ctlQMark(id);
  return `<button type="button" class="ctl-rbtn${ctlQState(id)?' pending':''}" data-act="${id}"${ctlDis()}><span class="ic">${icon}</span><span><div class="nm">${name}${q}</div><div class="st">${ctlEsc(st)}</div></span></button>`;
}
function wideClimate(st){
  const v = ctlView(st);
  const fresh = ctlIsFresh(st);
  const pending = !!(CONTROL.opt && CONTROL.opt.temp_f != null) || ctlQState('temp') || ctlQState('climate');
  const onoff = v.climate_on == null ? '—' : (((fresh && !pending) ? '' : (pending ? '' : 'Last known · ')) + (v.climate_on ? 'On' : 'Off'));
  return `<div class="ctl-btn wide ${v.climate_on?'on':''}${ctlQState('temp')||ctlQState('climate')?' pending':''}">
    <span class="ic">${ICONS.climate}</span>
    <div class="grow"><div class="nm">Climate${ctlQMark('temp') || ctlQMark('climate')}</div><div class="st">${onoff} · cabin ${v.cabin_f == null ? '—' : v.cabin_f + '°F'}</div></div>
    <div class="ctl-actions">
      <div class="ctl-step">
        <button type="button" data-act="temp-down" aria-label="Lower temperature"${ctlDis()}>−</button>
        <span class="v">${ctlSetpointF(v) == null ? '—' : ctlSetpointF(v) + '°F'}</span>
        <button type="button" data-act="temp-up" aria-label="Raise temperature"${ctlDis()}>+</button>
      </div>
      <button type="button" class="ctl-mini" data-act="climate"${ctlDis()}>${v.climate_on?'Turn off':'Turn on'}</button>
    </div>
  </div>`;
}
function wideCharge(st){
  const v = ctlView(st);
  const stline = v.plugged_in == null && !v.charging_state ? '—' : ((v.plugged_in ? ctlEsc(v.charging_state || 'Plugged in') : 'Unplugged') + ' · limit ' + (v.charge_limit_pct == null ? '—' : v.charge_limit_pct + '%'));
  return `<div class="ctl-btn wide${ctlQState('limit')||ctlQState('charge')?' pending':''}">
    <span class="ic">${ICONS.bolt}</span>
    <div class="grow"><div class="nm">Charging${ctlQMark('limit') || ctlQMark('charge')}</div><div class="st">${stline}</div></div>
    <div class="ctl-actions">
      <div class="ctl-step">
        <button type="button" data-act="limit-down" aria-label="Lower charge limit"${ctlDis()}>−</button>
        <span class="v">${v.charge_limit_pct == null ? '—' : v.charge_limit_pct + '%'}</span>
        <button type="button" data-act="limit-up" aria-label="Raise charge limit"${ctlDis()}>+</button>
      </div>
      <button type="button" class="ctl-mini" data-act="charge-toggle"${ctlDis()}>${(v.charging_state||'').toLowerCase()==='charging'?'Stop':'Start'}</button>
    </div>
  </div>`;
}

function softwareData(){
  return controlMeta().software || {versions: [], by_version: {}};
}
function paintSoftware(main){
  const data = softwareData();
  if (CONTROL.view === 'software-detail' && CONTROL.detail) {
    paintSoftwareDetail(main, (data.versions || []).find(v => v.version === CONTROL.detail) || (data.versions || [])[0]);
    return;
  }
  const cur = (data.versions || [])[0] || {version: '—'};
  const badge = data.update_pending ? 'Update pending' : 'Installed · no update pending';
  const footTime = data.tessie_et ? ` Current version confirmed by Tessie at ${data.tessie_et}.` : '';
  main.innerHTML = `
    <section class="sw-cur">
      <div class="sw-ver">${ctlEsc(cur.version || '—')}</div>
      <div class="sw-sub">${ctlEsc(cur.fsd_note_title || data.fsd_note_title || '')} · Happy Truck</div>
      <span class="sw-badge">${ctlEsc(badge)}</span>
    </section>
    ${timeline(cur)}
    ${infographic(cur)}
    ${notesBlock(cur.version)}
    <div class="ctl-sec">Earlier versions</div>
    <div class="sw-hist">
      ${data.versions.slice(1).map(v => `
        <button type="button" class="sw-item" data-act="open-version" data-ver="${ctlEsc(v.version)}">
          <div><div class="v">${ctlEsc(v.version)}</div><div class="m">Available ${v.available ? ctlEsc(v.available) : 'not recorded'} · install not recorded</div></div>
          <span class="ctl-chev">${ICONS.chev}</span>
        </button>`).join('')}
    </div>
    <p class="sw-foot">${ctlEsc(data.history_note || '')}${ctlEsc(footTime)}</p>
  `;
}

function paintSoftwareDetail(main, v){
  if (!v) { main.innerHTML = `<p class="ctl-src">No software data.</p>`; return; }
  main.innerHTML = `
    <section class="sw-cur">
      <div class="sw-ver">${ctlEsc(v.version)}</div>
      <div class="sw-sub">${v.current ? 'Currently installed' : 'In this truck’s Tesla software history'}</div>
      ${v.current ? '<span class="sw-badge">Installed</span>' : ''}
    </section>
    ${timeline(v)}
    ${infographic(v)}
    ${notesBlock(v.version)}
  `;
}

function timeline(v){
  const rows = [
    ['Publicly available', v.available ? v.available : null, v.available_source, v.available_url],
    ['Download started', v.download_start, null, null],
    ['Install started', v.install_start, null, null],
    ['Install finished', v.install_finish, null, null],
    ['Download to install', v.duration, null, null],
  ];
  return `<section class="sw-time">
    ${rows.map(([l,val,src,url]) => `<div class="ctl-row"><span class="l">${l}</span><span class="r">${
      val ? ctlEsc(val) + (src ? ` <span class="sw-blank">(${ctlEsc(src)})</span>` : '') : '<span class="sw-blank">Not recorded</span>'
    }</span></div>`).join('')}
    ${v.available_note || urlLine(v)}
  </section>`;
}
function urlLine(v){
  if (!v.available_url) return '';
  const note = v.available_note ? ctlEsc(v.available_note) + ' ' : '';
  return `<p class="sw-src">${note}<a href="${ctlEsc(v.available_url)}" target="_blank" rel="noopener">${ctlEsc(v.available_source || 'Source')}</a></p>`;
}
function infographic(v){
  const ig = v.infographic || {};
  const cats = ig.categories || [];
  const phrases = ig.phrases || [];
  return `<section class="sw-info">
    <h3>What changed in this version</h3>
    <p class="sw-vs">${ig.vs_previous ? `Compared with ${ctlEsc(ig.vs_previous)}. ` : ''}${ctlEsc(ig.vs_note || '')}</p>
    <div class="sw-cats">${cats.map(c => `<div class="sw-cat"><div class="n" style="color:${ctlEsc(c.color)}">${c.count}</div><div class="k">${ctlEsc(c.label)}</div></div>`).join('')}</div>
    <div class="sw-phrases">${phrases.map(p => `<span class="sw-ph">${ctlEsc(p)}</span>`).join('')}</div>
  </section>`;
}
function notesBlock(version){
  const notes = ((CONTROL.notes || {}).by_version || {})[version] || [];
  if (!notes.length) return `<section class="sw-notes"><p class="sw-vs">No release notes recorded for this version.</p></section>`;
  return `<section class="sw-notes">
    <h3 style="margin:0 0 8px;font-size:15px">Release notes</h3>
    ${notes.map(n => `<article class="sw-note"><h4>${ctlEsc(n.title)}</h4><p>${ctlEsc(n.description || '')}</p></article>`).join('')}
    <p class="sw-src">Official Tesla notes via Tessie for this truck.</p>
  </section>`;
}

function paintWake(){ /* v150: the blocking overlay is gone. */ }
function clearWake(){
  document.querySelectorAll('#ctl-wake, .ctl-overlay.mid').forEach(el => {
    if (el.classList.contains('ctl-overlay') && el.querySelector('.ctl-wake, .ctl-spin')) el.remove();
  });
  const leftover = document.getElementById('ctl-wake');
  if (leftover) leftover.remove();
}

function paintConfirm(){
  const c = CONTROL.confirm;
  const sheet = document.getElementById('sheet');
  const body = document.getElementById('sheetbody');
  if (!sheet || !body || !c) return;
  body.innerHTML = `<div class="ctl-confirm">
    <h3>${ctlEsc(c.title)}</h3>
    <p>${ctlEsc(c.body)}</p>
    <label for="ctlpin">8-digit PIN</label>
    <input id="ctlpin" type="password" inputmode="numeric" maxlength="8" autocomplete="off" pattern="[0-9]*" enterkeyhint="go" placeholder="••••••••">
    <div class="row">
      <button type="button" class="cancel" data-act="confirm-cancel">Cancel</button>
      <button type="button" class="go" data-act="confirm-go" disabled>${ctlEsc(c.go)}</button>
    </div>
  </div>`;
  sheet.classList.remove('hidden');
  sheet.classList.add('ctl-sheet');
  const pin = document.getElementById('ctlpin');
  const go = body.querySelector('.ctl-confirm .go');
  const sync = () => {
    const ok = /^\d{8}$/.test(pin.value || '');   // v144: PIN only, no typed word
    go.disabled = !ok || CONTROL.busy;
  };
  pin.addEventListener('input', sync);
  pin.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !go.disabled) { ev.preventDefault(); go.click(); } });
  setTimeout(() => pin.focus(), 50);
}
function closeConfirm(opts){
  CONTROL.confirm = null;
  if (!(opts && opts.keepGate)) CONTROL.pinGate = false;
  const sheet = document.getElementById('sheet');
  if (sheet) { sheet.classList.add('hidden'); sheet.classList.remove('ctl-sheet'); }
}

const RISK = {
  unlock: {cmd:'unlock', title:'Unlock Happy Truck?', word:'UNLOCK', go:'Unlock', body:'This will unlock the truck. Enter your PIN to confirm.'},
  'tonneau-open': {cmd:'tonneau-open', title:'Open the tonneau?', word:'OPEN', go:'Open tonneau', body:'The tonneau will open. Enter your PIN to confirm.'},
  frunk: {cmd:'frunk-open', title:'Open the frunk?', word:'FRUNK', go:'Open frunk', body:'There is no remote frunk close. Enter your PIN to confirm.'},
  trunk: {cmd:'trunk', title:'Open the trunk?', word:'TRUNK', go:'Open trunk', body:'Enter your PIN to confirm.'},
  'windows-vent': {cmd:'windows-vent', title:'Vent the windows?', word:'VENT', go:'Vent windows', body:'The windows will vent. Enter your PIN to confirm.'}
};

function handleControlClick(e){
  const actEl = e.target.closest('[data-act]');
  if (!actEl) return true;
  const act = actEl.dataset.act;
  e.preventDefault();
  e.stopPropagation();
  if (act === 'confirm-cancel') { closeConfirm(); return false; }
  if (act === 'confirm-go') {
    void submitRiskyCommand();
    return false;
  }
  if (act === 'enable-controls') {
    CONTROL.enablePrompt = true;
    CONTROL.enableError = '';
    renderControl();
    return false;
  }
  if (act === 'enable-cancel') {
    CONTROL.enablePrompt = false;
    CONTROL.enableError = '';
    renderControl();
    return false;
  }
  if (act === 'enable-submit') {
    void submitEnable();
    return false;
  }
  if (act === 'refresh-status') {
    void refreshStatus({wake: false, fromUser: true});
    return false;
  }
  if (act === 'wake-refresh') {
    void enqueueWakeRefresh();
    return false;
  }
  if (act === 'wake-retry') {
    void retryWake();
    return false;
  }
  if (act === 'queue-retry') {
    void retryQueued(actEl.dataset.key);
    return false;
  }
  if (act === 'open-software') { CONTROL.view = 'software'; CONTROL.detail = null; renderControl(); return false; }
  if (act === 'open-version') { CONTROL.view = 'software-detail'; CONTROL.detail = actEl.dataset.ver; renderControl(); return false; }
  if (!ctlReady()) {
    CONTROL.enablePrompt = true;
    CONTROL.enableError = '';
    renderControl();
    return false;
  }
  if (RISK[act]) {
    if (CONTROL.pinGate && CONTROL.confirm) return false;
    CONTROL.pinGate = true;
    CONTROL.confirm = Object.assign({id: act}, RISK[act]);
    paintConfirm();
    return false;
  }
  if (CONTROL.pinGate) return false;  // don't queue past an open PIN approval
  void enqueueSafe(act);
  return false;
}

function ctlToken(){
  try { return localStorage.getItem(CTL_TOKEN_KEY) || ''; } catch (e) { return ''; }
}
function clearCtlToken(){
  try { localStorage.removeItem(CTL_TOKEN_KEY); } catch (e) {}
}
function ctlEnableBlock(){
  if (ctlReady()) return '';
  const err = CONTROL.enableError ? `<p class="ctl-enable-err">${ctlEsc(CONTROL.enableError)}</p>` : '';
  if (CONTROL.enablePrompt) {
    return `<div class="ctl-enable" id="ctl-enable">
      <p>Enter your tracker passcode to enable remote controls on this device for 30 days.</p>
      <label for="ctlenablepass">Tracker passcode</label>
      <input id="ctlenablepass" type="password" autocomplete="off" spellcheck="false"${CONTROL.enableBusy ? ' disabled' : ''}>
      ${err}
      <div class="row">
        <button type="button" class="cancel" data-act="enable-cancel"${CONTROL.enableBusy ? ' disabled' : ''}>Cancel</button>
        <button type="button" class="go" data-act="enable-submit"${CONTROL.enableBusy ? ' disabled' : ''}>Enable</button>
      </div>
    </div>`;
  }
  return `<div class="ctl-enable" id="ctl-enable">
    <p>Remote controls need a one-time passcode on this device. They’re then good for 30 days.</p>
    ${err}
    <button type="button" class="ctl-enable-btn" data-act="enable-controls">Enable remote controls</button>
  </div>`;
}
async function submitEnable(){
  if (CONTROL.enableBusy) return;
  const el = document.getElementById('ctlenablepass');
  const pass = (el && el.value || '').trim().toLowerCase();
  if (el) el.value = '';
  if (!pass) {
    CONTROL.enableError = 'Enter your tracker passcode.';
    renderControl();
    return;
  }
  CONTROL.enableBusy = true;
  CONTROL.enableError = '';
  renderControl();
  let backToAuto = false;
  try {
    CONTROL._pass = pass;
    const ok = await mintControlSession();
    if (ok && ctlToken()) {
      CONTROL.enablePrompt = false;
      CONTROL.enableError = '';
      backToAuto = CONTROL.enableFrom === 'automation';
      CONTROL.enableFrom = '';
      setCtlResult(true, 'Remote controls enabled on this device.');
      CONTROL._statusOnce = true;
      void refreshStatus({wake: false, fromUser: false});
    } else {
      CONTROL._pass = '';
      CONTROL.enableError = 'That passcode didn’t work. Try again.';
    }
  } catch (e) {
    CONTROL._pass = '';
    CONTROL.enableError = 'Could not reach the command service.';
  } finally {
    CONTROL.enableBusy = false;
  }
  if (backToAuto && typeof goMode === 'function') {
    goMode('automation');
    if (typeof syncAutos === 'function') void syncAutos(true);
    return;
  }
  renderControl();
}

async function afterTrackerUnlock(pass){
  // Keep the passcode in memory for this page visit only, never in localStorage or this file.
  if (pass) CONTROL._pass = pass;
  try { await mintControlSession(); } catch (e) {}
}

async function mintControlSession(){
  const pass = CONTROL._pass;
  if (!pass) return !!ctlToken();
  const r = await fetch(CTL_API + '/session', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({passcode: pass})
  });
  const data = await r.json().catch(() => ({}));
  if (data && data.ok && data.token) {
    try { localStorage.setItem(CTL_TOKEN_KEY, data.token); } catch (e) {}
    return true;
  }
  return false;
}

const CTL_FRESH_MS = 3 * 60 * 1000;
function ctlTs(st){
  if (!st) return null;
  const t = st.last_seen_ts;
  if (t == null || t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? Math.round(n / 1000) : Math.round(n);
}
function ctlIsFresh(st){
  const t = ctlTs(st);
  if (!t) return false;
  const age = Date.now() - t * 1000;
  return age >= 0 && age <= CTL_FRESH_MS;
}
function ctlClock(st){
  const et = st && st.last_seen_et;
  if (et) return String(et).replace(/\s*ET\s*$/i, '').trim();
  const t = ctlTs(st);
  if (!t) return '—';
  return new Date(t * 1000).toLocaleTimeString('en-US', {timeZone:'America/Detroit', hour:'numeric', minute:'2-digit'});
}
/* v176: lock state is its own reading with its own time (server: lockstate.py, newest reading by timestamp). */
function ctlLockTs(st){
  const n = Number(st && st.locked_ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? Math.round(n / 1000) : Math.round(n);
}
function ctlLockWhen(st){
  const t = ctlLockTs(st);
  if (!t) return (st && st.locked_et) ? String(st.locked_et).replace(/\s*ET\s*$/i, '').trim() : '';
  const tz = {timeZone:'America/Detroit'};
  const fmt = (d, o) => d.toLocaleString('en-US', Object.assign({}, tz, o));
  const d = new Date(t * 1000), time = fmt(d, {hour:'numeric', minute:'2-digit'});
  const day = x => fmt(x, {year:'numeric', month:'numeric', day:'numeric'});
  const now = new Date();
  if (day(d) === day(now)) return time;
  const days = Math.floor((now.getTime() - t * 1000) / 86400000);
  return days < 7 ? fmt(d, {weekday:'short'}) + ' ' + time : fmt(d, {month:'short', day:'numeric'}) + ' ' + time;
}
function ctlLockRead(st){   /* '4:12 PM' (or 'Sat 4:47 PM'); '' while a tap is pending or no reading time is known */
  if (CONTROL.opt && CONTROL.opt.locked != null) return '';
  return ctlLockWhen(st);
}
function ctlLockWord(st){ return st.locked == null ? '—' : (st.locked ? 'Locked' : 'Unlocked'); }
function ctlLockHtml(st){   /* same text, with the time kept together when it wraps */
  const w = ctlLockWord(st), r = ctlLockRead(st);
  return r && st.locked != null ? w + ' · <span class="nw">read ' + ctlEsc(r) + '</span>' : w;
}
function ctlLockText(st){   /* 'Locked · read 4:12 PM' */
  const w = ctlLockWord(st), r = ctlLockRead(st);
  return r && st.locked != null ? w + ' · read ' + r : w;
}
function ctlSleepWord(st){
  const v = String((st && st.vehicle_state) || '').toLowerCase();
  if (v === 'asleep' || v === 'offline' || v === 'low_power' || v === 'standby') return 'asleep';
  return '';
}
function ctlLiveLabel(st, fresh){
  const clock = ctlClock(st);
  if (fresh) return 'Live ' + clock + ' ET';
  const sleep = ctlSleepWord(st);
  return sleep ? ('Last seen ' + clock + ' · ' + sleep) : ('Last seen ' + clock);
}
function ctlClimateLabel(st, fresh){
  if (st.climate_on == null) return '—';
  const sp = ctlSetpointF(st);
  const val = st.climate_on ? ('On · ' + (sp == null ? '—' : sp + '°F')) : 'Off';
  return fresh ? val : ('Last known · ' + val);
}
function ctlSetpointF(st){
  /* Read only the state object. Callers that want the on-screen (optimistic) value pass ctlView(st). */
  const raw = (st || {}).set_temp_f;
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.round(n);
}
function ctlView(st){
  const o = CONTROL.opt || {};
  const v = Object.assign({}, st || {});
  if (o.temp_f != null) v.set_temp_f = o.temp_f;
  if (o.limit != null) v.charge_limit_pct = o.limit;
  if (o.climate_on != null) v.climate_on = o.climate_on;
  if (o.sentry != null) v.sentry = o.sentry;
  if (o.steering_heat != null) v.steering_heat = o.steering_heat;
  if (o.seat_heater_left != null) v.seat_heater_left = o.seat_heater_left;
  if (o.seat_heater_right != null) v.seat_heater_right = o.seat_heater_right;
  if (o.charge_port_open != null) v.charge_port_open = o.charge_port_open;
  if (o.locked != null) v.locked = o.locked;
  if (o.charging_state != null) v.charging_state = o.charging_state;
  return v;
}
function ctlQState(key){
  if (CONTROL.debounce && CONTROL.debounce[key]) return 'queued';
  const q = (CONTROL.queue || []).slice().reverse().find(x => x.key === key && x.status !== 'sent');
  return q ? q.status : '';
}
function ctlQMark(key){
  const s = ctlQState(key);
  if (!s) return '';
  if (s === 'failed') {
    return `<span class="ctl-q fail">Failed <button type="button" class="ctl-q-retry" data-act="queue-retry" data-key="${ctlEsc(key)}">Retry</button></span>`;
  }
  if (s === 'sending') return `<span class="ctl-q send"><i class="ctl-spin-sm" aria-hidden="true"></i>Sending</span>`;
  if (s === 'checking') return `<span class="ctl-q send"><i class="ctl-spin-sm" aria-hidden="true"></i>Sent, checking…</span>`;
  if (s === 'verifying') return `<span class="ctl-q send"><i class="ctl-spin-sm" aria-hidden="true"></i>Checking…</span>`;
  return `<span class="ctl-q">Queued</span>`;
}
function ctlWakePill(){
  const w = CONTROL.wake || {};
  if (!w.phase || w.phase === 'idle') return '';
  if (w.phase === 'waking') {
    return `<div class="ctl-wake-pill waking" role="status"><i class="ctl-spin-sm" aria-hidden="true"></i><span>Waking</span></div>`;
  }
  if (w.phase === 'awake') {
    return `<div class="ctl-wake-pill ok" role="status">Awake</div>`;
  }
  if (w.phase === 'sent') {
    return `<div class="ctl-wake-pill ok" role="status">Sent</div>`;
  }
  const err = w.detail ? ctlEsc(w.detail) : 'Wake failed';
  return `<div class="ctl-wake-pill fail" role="status" title="${err}"><span>Failed</span><button type="button" data-act="wake-retry">Retry</button></div>`;
}
function ctlRefreshRow(fresh, fullLabel){
  const st = CONTROL.st || {};
  const short = st.last_seen_ts || st.last_seen_et ? ((fresh ? 'Live ' : 'Seen ') + ctlClock(st)) : '';
  const busy = CONTROL.refreshing;
  const updating = CONTROL.refreshing;
  return `<div class="ctl-refresh">
    <button type="button" class="ctl-refresh-btn" data-act="refresh-status"${busy?' disabled':''}>${updating ? 'Updating…' : 'Refresh'}</button>
    <button type="button" class="ctl-wake-refresh" data-act="wake-refresh"${busy?' disabled':''}>Wake &amp; refresh</button>
    ${short ? `<span class="ctl-live${fresh ? '' : ' stale'}" title="${ctlEsc(fullLabel || '')}" aria-label="${ctlEsc(fullLabel || short)}"><i></i><span class="t">${ctlEsc(short)}</span></span>` : ''}
  </div>`;
}
function applyLiveState(snap, source){
  if (!snap) return false;
  /* When the in-browser mock is on, ignore in-flight real status so it cannot overwrite the sim. */
  if (CONTROL.mock && CONTROL.mock.enabled && source !== 'mock' && source !== 'vehicle_data') return false;
  const body = (snap.state && typeof snap.state === 'object' && (snap.state.battery != null || snap.state.battery_pct != null || snap.state.climate_on != null || snap.state.present || snap.state.last_seen_ts)) ? snap.state : snap;
  if (body.present === false && body.battery_pct == null && body.battery == null && body.climate_on == null && body.last_seen_ts == null) return false;
  const st = CONTROL.st || (CONTROL.st = {});
  const pick = (a, b) => (a != null ? a : b);
  if (pick(body.battery_pct, body.battery) != null) st.battery_pct = Math.round(Number(pick(body.battery_pct, body.battery)));
  if (pick(body.rated_range_mi, body.range) != null) st.rated_range_mi = Math.round(Number(pick(body.rated_range_mi, body.range)));
  if (body.locked != null) {   /* v176: a lock value only replaces the current one if its own reading time is not older */
    const inTs = ctlLockTs(body), curTs = ctlLockTs(st);
    if (inTs ? (!curTs || inTs >= curTs) : !curTs) {
      st.locked = body.locked;
      if (inTs) { st.locked_ts = inTs; st.locked_et = body.locked_et || null; if (body.locked_since_ts) st.locked_since_ts = body.locked_since_ts; }
    }
  }
  if (body.climate_on != null) st.climate_on = body.climate_on;
  if (body.set_temp_f != null) st.set_temp_f = body.set_temp_f;
  if (pick(body.cabin_f, body.inside_f) != null) st.cabin_f = pick(body.cabin_f, body.inside_f);
  if (body.outside_f != null) st.outside_f = body.outside_f;
  const charging = pick(body.charging_state, body.charging);
  if (charging != null) {
    st.charging_state = charging;
    const ch = String(charging).toLowerCase();
    st.plugged_in = body.plugged_in != null ? body.plugged_in : (ch !== 'disconnected' && ch !== 'unplugged' && ch !== '');
  }
  if (body.plugged_in != null) st.plugged_in = body.plugged_in;
  if (pick(body.charge_limit_pct, body.charge_limit) != null) st.charge_limit_pct = pick(body.charge_limit_pct, body.charge_limit);
  if (body.sentry != null) st.sentry = body.sentry;
  if (pick(body.vehicle_state, body.state) != null && typeof pick(body.vehicle_state, body.state) !== 'object') st.vehicle_state = pick(body.vehicle_state, body.state);
  if (body.gear != null) st.gear = body.gear;
  if (body.speed_mph != null) st.speed_mph = body.speed_mph;
  if (body.seat_heater_left != null) st.seat_heater_left = body.seat_heater_left;
  if (body.seat_heater_right != null) st.seat_heater_right = body.seat_heater_right;
  if (body.steering_heat != null) st.steering_heat = body.steering_heat;
  if (body.charge_port_open != null) st.charge_port_open = body.charge_port_open;
  const ts = pick(body.last_seen_ts, snap.last_seen_ts);
  if (ts != null) st.last_seen_ts = ctlTs({last_seen_ts: ts}) || st.last_seen_ts;
  const et = pick(body.last_seen_et, snap.last_seen_et);
  if (et) st.last_seen_et = et;
  else if (st.last_seen_ts) st.last_seen_et = ctlClock(st) + ' ET';
  if (snap.tessie_et) st.tessie_et = snap.tessie_et;
  if (body.tessie_et) st.tessie_et = body.tessie_et;
  if (snap.tessie_ts) st.tessie_ts = snap.tessie_ts;
  if (source) CONTROL.stSource = source;
  else if (body.source) CONTROL.stSource = body.source;
  else if (snap.source) CONTROL.stSource = snap.source;
  return true;
}
function applyCommandState(snap){ return applyLiveState(snap, (snap && snap.source) || 'vehicle_data'); }
function newerThanCurrent(snap){
  const incoming = ctlTs(snap && snap.state && typeof snap.state === 'object' ? Object.assign({}, snap, snap.state) : snap);
  const cur = ctlTs(CONTROL.st);
  if (!incoming) return false;
  if (!cur) return true;
  return incoming >= cur;
}
function commandDisagrees(payload, st){
  if (!payload || !st) return '';
  const cmd = payload.cmd;
  if (cmd === 'climate-on' && st.climate_on === false) return 'Sent, but the truck reports climate is still off.';
  if (cmd === 'climate-off' && st.climate_on === true) return 'Sent, but the truck reports climate is still on.';
  if (cmd === 'climate-set-temp' && payload.temp_f != null && st.set_temp_f != null && Number(st.set_temp_f) !== Number(payload.temp_f)) {
    return 'Sent, but the truck reports ' + ctlSetpointF(st) + '°F, not ' + payload.temp_f + '°F.';
  }
  if (cmd === 'lock' && st.locked === false) return 'Sent, but the truck reports the doors are still unlocked.';
  if ((cmd === 'unlock' || cmd === 'door-unlock') && st.locked === true) return 'Sent, but the truck reports the doors are still locked.';
  if (cmd === 'sentry-on' && st.sentry === false) return 'Sent, but the truck reports Sentry is still off.';
  if (cmd === 'sentry-off' && st.sentry === true) return 'Sent, but the truck reports Sentry is still on.';
  return '';
}
function ctlIsClimatePayload(payload){ return !!(payload && CTL_CLIMATE_CMDS.indexOf(payload.cmd) !== -1); }
function ctlPayloadMatches(payload, st){
  if (!payload || !st) return false;
  if (payload.cmd === 'climate-on') return st.climate_on === true;
  if (payload.cmd === 'climate-off') return st.climate_on === false;
  if (payload.cmd === 'climate-set-temp') return payload.temp_f != null && st.set_temp_f != null && Math.abs(Number(st.set_temp_f) - Number(payload.temp_f)) < 0.6;
  return false;
}
function ctlMatchText(payload){
  if (!payload) return '';
  if (payload.cmd === 'climate-on') return 'climate is on';
  if (payload.cmd === 'climate-off') return 'climate is off';
  if (payload.cmd === 'climate-set-temp') return 'it is set to ' + payload.temp_f + '°F';
  return '';
}
/* Older failed/checking jobs for the same climate control are retired once a newer one is queued or confirmed,
   so a stale Failed + Retry does not linger after a later tap worked. */
function ctlRetireKey(key, keep){
  if (key !== 'climate' && key !== 'temp') return;
  (CONTROL.queue || []).forEach(q => { if (q !== keep && q.key === key && (q.status === 'failed' || q.status === 'checking' || q.status === 'verifying')) { q.status = 'sent'; q.superseded = true; } });
}
function ctlRepaint(){ if (typeof S !== 'undefined' && S.mode === 'control' && CONTROL.view === 'home') renderControl(); }
/* Cached status only (droplet stream / Tessie cache). The server's /status never wakes the truck or calls vehicle_data. */
async function ctlReadCached(){
  const token = ctlToken();
  if (!token) return null;
  try {
    const res = await ctlApiGet('/status', token);
    if (res.status !== 200) return null;
    const d = res.data || {};
    if (!(d.state || d.present || d.last_seen_ts)) return null;
    if (newerThanCurrent(d) || !ctlTs(CONTROL.st)) applyLiveState(d, (CONTROL.mock && CONTROL.mock.enabled) ? 'mock' : (d.source || 'cache'));
    return d;
  } catch (e) { return null; }
}
function ctlClimateDone(job, text){
  job.status = 'sent';
  ctlRetireKey(job.key, job);
  ctlClearOptForPayload(job.payload);
  ctlSetWake('sent');
  setCtlResult(true, text || 'Confirmed');
}
/* After the server answered "not confirmed yet": show "Sent, checking…" and re-check the cached status every 2 s.
   Failed only if the truck still disagrees 10 s after the command was sent. Runs beside the queue, never blocking it. */
async function ctlVerifyClimate(job){
  job.status = 'checking';
  setCtlResult(true, 'Sent, checking…');
  ctlRepaint();
  const sentAt = job.sentAt || Date.now();
  const until = Math.max(sentAt + CTL_CONFIRM_MS, Date.now() + CTL_CONFIRM_POLL_MS);
  while (Date.now() < until) {
    await new Promise(r => setTimeout(r, Math.max(0, Math.min(CTL_CONFIRM_POLL_MS, until - Date.now()))));
    if (job.status !== 'checking') return;
    await ctlReadCached();
    if (job.status !== 'checking') return;
    if (ctlPayloadMatches(job.payload, CONTROL.st)) { ctlClimateDone(job, 'Confirmed'); ctlRepaint(); return; }
    ctlRepaint();
  }
  if (job.status !== 'checking') return;
  job.status = 'failed';
  job.error = commandDisagrees(job.payload, CONTROL.st) || 'Sent, but the truck has not confirmed the change yet.';
  setCtlResult(false, job.error);
  ctlRepaint();
}

async function ctlApiGet(path, token){
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(CTL_API + path, {method: 'GET', headers, cache: 'no-store'});
  const data = await r.json().catch(() => ({}));
  return {status: r.status, data};
}
async function refreshStatus(opts){
  const wake = !!(opts && opts.wake);
  const fromUser = !!(opts && opts.fromUser);
  if (wake) {
    if (!ctlReady()) { CONTROL.enablePrompt = true; renderControl(); return; }
    void enqueueWakeRefresh();
    return;
  }
  if (CONTROL.busy || CONTROL.refreshing) return;
  if (!ctlReady()) { if (fromUser) { CONTROL.enablePrompt = true; renderControl(); } return; }
  CONTROL.refreshing = true;
  if (fromUser) { CONTROL.result = null; }
  renderControl();
  try {
    let token = ctlToken();
    let res = await ctlApiGet('/status', token);
    if (res.status === 401 && CONTROL._pass) {
      await mintControlSession();
      token = ctlToken();
      if (token) res = await ctlApiGet('/status', token);
    }
    if (res.status === 401) {
      clearCtlToken();
      CONTROL._pass = '';
      CONTROL.enablePrompt = true;
      setCtlResult(false, 'Session expired. Enable remote controls to continue.');
      return;
    }
    const d = res.data || {};
    if (d && (d.state || d.present || d.last_seen_ts)) {
      if (newerThanCurrent(d) || !ctlTs(CONTROL.st) || fromUser) {
        applyLiveState(d, d.source || 'cache');
      }
      if (fromUser) setCtlResult(true, 'Updated from current cache, without waking the truck.');
    } else if (fromUser) {
      setCtlResult(false, 'Could not read current status.');
    }
  } catch (e) {
    if (fromUser) setCtlResult(false, 'Could not reach the command service.');
  } finally {
    CONTROL.refreshing = false;
    renderControl();
  }
}

function setCtlResult(ok, text){
  CONTROL.result = {ok: !!ok, text: text || (ok ? 'Done' : 'Command failed')};
}

function nextHeat(n){
  const cur = Number(n) || 0;
  const nxt = cur >= 3 ? 0 : cur + 1;
  return ['off','low','medium','high'][nxt];
}

function buildSafePayload(act){
  const st = CONTROL.st || {};
  if (act === 'lock') return {cmd: 'lock'};
  if (act === 'sentry') return {cmd: st.sentry ? 'sentry-off' : 'sentry-on'};
  if (act === 'climate') return {cmd: st.climate_on ? 'climate-off' : 'climate-on'};
  if (act === 'temp-down' || act === 'temp-up') {
    const cur = ctlSetpointF(st);
    if (cur == null) return {error: 'Set temperature is not available yet.'};
    const t = cur + (act === 'temp-up' ? 1 : -1);
    if (t < 59 || t > 82) return {error: 'Temperature must stay between 59 and 82°F.'};
    return {cmd: 'climate-set-temp', temp_f: t};
  }
  if (act === 'charge-toggle') {
    const ch = String(st.charging_state || '').toLowerCase();
    return {cmd: ch === 'charging' ? 'charging-stop' : 'charging-start'};
  }
  if (act === 'limit-down' || act === 'limit-up') {
    if (st.charge_limit_pct == null) return {error: 'Charge limit is not available yet.'};
    const n = Number(st.charge_limit_pct) + (act === 'limit-up' ? 1 : -1);
    if (n < 50 || n > 100) return {error: 'Charge limit must stay between 50 and 100%.'};
    return {cmd: 'charging-set-limit', percent: n};
  }
  if (act === 'wheel') return {cmd: 'steering-wheel-heater', state: st.steering_heat ? 'off' : 'on'};
  if (act === 'seat-l') return {cmd: 'seat-heater', seat: 'front-left', level: nextHeat(st.seat_heater_left)};
  if (act === 'seat-r') return {cmd: 'seat-heater', seat: 'front-right', level: nextHeat(st.seat_heater_right)};
  if (act === 'honk') return {cmd: 'honk'};
  if (act === 'flash') return {cmd: 'flash-lights'};
  if (act === 'windows-close') return {cmd: 'windows-close'};
  if (act === 'tonneau-close') return {cmd: 'tonneau-close'};
  if (act === 'port') return {cmd: st.charge_port_open ? 'charge-port-close' : 'charge-port-open'};
  if (act === 'media') return {cmd: 'media-toggle-playback'};
  if (act === 'wake') return {cmd: 'wake'};
  if (act === 'defrost') return {error: 'Defrost is not available in this version.'};
  return {error: 'That control is not available in this version.'};
}

async function ctlApi(path, body, token, timeoutMs){
  const headers = {'Content-Type': 'application/json'};
  if (token) headers.Authorization = 'Bearer ' + token;
  const ms = timeoutMs == null ? (CONTROL.cmdTimeoutMs || CTL_CMD_TIMEOUT_MS) : timeoutMs;
  const ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  let timer = null;
  if (ac) timer = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(CTL_API + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body || {}),
      cache: 'no-store',
      signal: ac ? ac.signal : undefined
    });
    const data = await r.json().catch(() => ({}));
    return {status: r.status, data};
  } catch (e) {
    if (ac && ac.signal.aborted) return {status: 0, data: {ok: false, error: 'timeout'}, timeout: true};
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function sendCommand(payload){
  let token = ctlToken();
  if (!token && CONTROL._pass) {
    await mintControlSession();
    token = ctlToken();
  }
  if (!token) {
    CONTROL.enablePrompt = true;
    return {ok: false, error: 'Enable remote controls to continue.'};
  }
  let res = await ctlApi('/command', payload, token);
  if (res.status === 401 && CONTROL._pass) {
    await mintControlSession();
    token = ctlToken();
    if (token) res = await ctlApi('/command', payload, token);
  }
  if (res.timeout) return {ok: false, error: 'The truck did not respond in time.', timeout: true};
  const d = res.data || {};
  if (res.status === 401) {
    clearCtlToken();
    CONTROL._pass = '';
    CONTROL.enablePrompt = true;
    return {ok: false, error: 'Session expired. Enable remote controls to continue.'};
  }
  if (res.status === 429) return {ok: false, error: 'Too many requests. Try again in a minute.'};
  if (res.status === 503) return {ok: false, error: 'Remote control is temporarily disabled.'};
  if (res.status === 403) return {ok: false, error: d.error === 'confirm required' || d.error === 'confirm mismatch' ? 'Please try again.' : (d.error === 'pin required' || d.error === 'auth failed' ? 'PIN was not accepted.' : (d.error === 'risky disabled' ? 'Risky commands are locked. Ask me to reset them.' : (d.error || 'Command not allowed')))};
  let applied = false;
  if (d.state) applied = !!applyCommandState(d.state);
  const confirmed = d.confirmed === true;
  const disagree = confirmed ? commandDisagrees(payload, CONTROL.st) : '';
  if (d.ok) return {ok: true, detail: d.detail, data: d, applied, confirmed, disagree};
  return {ok: false, error: d.error || d.detail || 'Command failed', applied, confirmed, disagree};
}


function ctlIsOnline(st){
  const v = String((st || CONTROL.st || {}).vehicle_state || '').toLowerCase();
  return v === 'online';
}
function ctlCoalesceKey(act){
  if (act === 'temp-up' || act === 'temp-down') return 'temp';
  if (act === 'limit-up' || act === 'limit-down') return 'limit';
  if (act === 'charge-toggle') return 'charge';
  return act;
}
function ctlOptKeyForAct(act){
  return ({'temp-up':'temp_f','temp-down':'temp_f',climate:'climate_on','limit-up':'limit','limit-down':'limit','charge-toggle':'charging_state',sentry:'sentry',wheel:'steering_heat','seat-l':'seat_heater_left','seat-r':'seat_heater_right',port:'charge_port_open',lock:'locked'})[act];
}
function ctlClearOptForPayload(payload){
  if (!payload || !CONTROL.opt) return;
  const cmd = payload.cmd;
  if (cmd === 'climate-set-temp') delete CONTROL.opt.temp_f;
  if (cmd === 'climate-on' || cmd === 'climate-off') delete CONTROL.opt.climate_on;
  if (cmd === 'charging-set-limit') delete CONTROL.opt.limit;
  if (cmd === 'charging-start' || cmd === 'charging-stop') delete CONTROL.opt.charging_state;
  if (cmd === 'sentry-on' || cmd === 'sentry-off') delete CONTROL.opt.sentry;
  if (cmd === 'steering-wheel-heater') delete CONTROL.opt.steering_heat;
  if (cmd === 'seat-heater' && payload.seat === 'front-left') delete CONTROL.opt.seat_heater_left;
  if (cmd === 'seat-heater' && payload.seat === 'front-right') delete CONTROL.opt.seat_heater_right;
  if (cmd === 'charge-port-open' || cmd === 'charge-port-close') delete CONTROL.opt.charge_port_open;
  if (cmd === 'lock' || cmd === 'unlock' || cmd === 'door-unlock') delete CONTROL.opt.locked;
}
function ctlSetWake(phase, detail){
  CONTROL.wake = {phase: phase, detail: detail || '', startedAt: phase === 'waking' ? Date.now() : (CONTROL.wake && CONTROL.wake.startedAt) || Date.now()};
  if (CONTROL._sentHold) { clearTimeout(CONTROL._sentHold); CONTROL._sentHold = null; }
  if (phase === 'sent' || phase === 'awake') {
    CONTROL._sentHold = setTimeout(() => {
      if (CONTROL.wake && (CONTROL.wake.phase === 'sent' || CONTROL.wake.phase === 'awake') && !CONTROL.drainRunning && !(CONTROL.queue || []).some(q => q.status === 'queued' || q.status === 'sending')) {
        CONTROL.wake.phase = 'idle';
        if (typeof S !== 'undefined' && S.mode === 'control' && CONTROL.view === 'home') renderControl();
      }
    }, CTL_SENT_HOLD_MS);
  }
}
function ctlFindQueued(key){
  return (CONTROL.queue || []).find(q => q.key === key && q.status === 'queued');
}
function enqueueItem(item){
  if (!CONTROL.queue) CONTROL.queue = [];
  const existing = ctlFindQueued(item.key);
  if (existing) {
    existing.payload = item.payload;
    existing.act = item.act;
    existing.error = '';
    return existing;
  }
  ctlRetireKey(item.key);
  item.qid = CONTROL.qid++;
  item.status = 'queued';
  item.error = '';
  CONTROL.queue.push(item);
  return item;
}
function flushDebounced(key){
  const d = CONTROL.debounce && CONTROL.debounce[key];
  if (!d) return;
  clearTimeout(d.timer);
  delete CONTROL.debounce[key];
  const truck = CONTROL.st || {};
  if (key === 'temp') {
    const t = CONTROL.opt.temp_f;
    if (t == null) return;
    if (ctlSetpointF(truck) === t) { delete CONTROL.opt.temp_f; return; }
    enqueueItem({key: 'temp', act: 'temp-up', payload: {cmd: 'climate-set-temp', temp_f: t}});
  } else if (key === 'limit') {
    const n = CONTROL.opt.limit;
    if (n == null) return;
    if (Number(truck.charge_limit_pct) === Number(n)) { delete CONTROL.opt.limit; return; }
    enqueueItem({key: 'limit', act: 'limit-up', payload: {cmd: 'charging-set-limit', percent: n}});
  }
}

function enqueueSafe(act){
  if (!ctlReady()) { CONTROL.enablePrompt = true; renderControl(); return; }
  if (CONTROL.pinGate) return;
  const key = ctlCoalesceKey(act);
  const st = ctlView(CONTROL.st || {});

  if (act === 'temp-up' || act === 'temp-down') {
    const cur = ctlSetpointF(st);
    if (cur == null) { setCtlResult(false, 'Set temperature is not available yet.'); renderControl(); return; }
    const nxt = cur + (act === 'temp-up' ? 1 : -1);
    if (nxt < 59 || nxt > 82) { setCtlResult(false, 'Temperature must stay between 59 and 82°F.'); renderControl(); return; }
    CONTROL.opt.temp_f = nxt;
    if (CONTROL.debounce[key] && CONTROL.debounce[key].timer) clearTimeout(CONTROL.debounce[key].timer);
    CONTROL.debounce[key] = {timer: setTimeout(() => { flushDebounced(key); void drainQueue(); }, CTL_DEBOUNCE_MS)};
    renderControl();
    return;
  }
  if (act === 'limit-up' || act === 'limit-down') {
    if (st.charge_limit_pct == null) { setCtlResult(false, 'Charge limit is not available yet.'); renderControl(); return; }
    const nxt = Number(st.charge_limit_pct) + (act === 'limit-up' ? 1 : -1);
    if (nxt < 50 || nxt > 100) { setCtlResult(false, 'Charge limit must stay between 50 and 100%.'); renderControl(); return; }
    CONTROL.opt.limit = nxt;
    if (CONTROL.debounce[key] && CONTROL.debounce[key].timer) clearTimeout(CONTROL.debounce[key].timer);
    CONTROL.debounce[key] = {timer: setTimeout(() => { flushDebounced(key); void drainQueue(); }, CTL_DEBOUNCE_MS)};
    renderControl();
    return;
  }

  /* Commit outstanding stepper taps first so they stay ahead of this command. */
  if (key !== 'temp' && CONTROL.debounce && CONTROL.debounce.temp) flushDebounced('temp');
  if (key !== 'limit' && CONTROL.debounce && CONTROL.debounce.limit) flushDebounced('limit');

  const payload = buildSafePayload(act);
  if (payload.error) { setCtlResult(false, payload.error); renderControl(); return; }

  // Optimistic toggles; drop the command if the final state matches the truck.
  if (act === 'climate') CONTROL.opt.climate_on = !st.climate_on;
  if (act === 'sentry') CONTROL.opt.sentry = !st.sentry;
  if (act === 'wheel') CONTROL.opt.steering_heat = !st.steering_heat;
  if (act === 'seat-l') CONTROL.opt.seat_heater_left = (Number(st.seat_heater_left)||0) >= 3 ? 0 : (Number(st.seat_heater_left)||0) + 1;
  if (act === 'seat-r') CONTROL.opt.seat_heater_right = (Number(st.seat_heater_right)||0) >= 3 ? 0 : (Number(st.seat_heater_right)||0) + 1;
  if (act === 'port') CONTROL.opt.charge_port_open = !st.charge_port_open;
  if (act === 'lock') CONTROL.opt.locked = true;
  if (act === 'charge-toggle') {
    const ch = String(st.charging_state || '').toLowerCase();
    CONTROL.opt.charging_state = ch === 'charging' ? 'Stopped' : 'Charging';
  }

  const truck = CONTROL.st || {};
  const sameClimate = act === 'climate' && CONTROL.opt.climate_on === !!truck.climate_on;
  const sameSentry = act === 'sentry' && CONTROL.opt.sentry === !!truck.sentry;
  const sameWheel = act === 'wheel' && CONTROL.opt.steering_heat === !!truck.steering_heat;
  const samePort = act === 'port' && CONTROL.opt.charge_port_open === !!truck.charge_port_open;
  const sameCharge = act === 'charge-toggle' && String(CONTROL.opt.charging_state||'').toLowerCase() === String(truck.charging_state||'').toLowerCase();
  if (sameClimate || sameSentry || sameWheel || samePort || sameCharge) {
    const existing = ctlFindQueued(key);
    if (existing) CONTROL.queue = CONTROL.queue.filter(q => q !== existing);
    ctlClearOptForPayload(payload);
    renderControl();
    return;
  }

  enqueueItem({key: key, act: act, payload: payload});
  renderControl();
  void drainQueue();
}

async function doWake(){
  if (ctlIsOnline(CONTROL.st) && CONTROL.wake.phase !== 'failed') {
    ctlSetWake('awake');
    return true;
  }
  ctlSetWake('waking');
  CONTROL.waking = false;
  clearWake();
  if (typeof S !== 'undefined' && S.mode === 'control' && CONTROL.view === 'home') renderControl();
  try {
    const res = await sendCommand({cmd: 'wake'});
    if (res && res.ok) {
      if (res.data && res.data.state) applyCommandState(res.data.state);
      if (CONTROL.st) CONTROL.st.vehicle_state = 'online';
      ctlSetWake('awake');
      renderControl();
      return true;
    }
    const why = (res && res.error) || 'Wake failed';
    ctlSetWake('failed', why);
    setCtlResult(false, why);
    renderControl();
    return false;
  } catch (e) {
    ctlSetWake('failed', 'Could not reach the command service.');
    setCtlResult(false, 'Could not reach the command service.');
    renderControl();
    return false;
  }
}

async function drainQueue(){
  if (CONTROL.drainRunning) return;
  CONTROL.drainRunning = true;
  try {
    while (true) {
      if (CONTROL.pinGate) break;
      const next = (CONTROL.queue || []).find(q => q.status === 'queued');
      if (!next) break;
      if (!ctlIsOnline(CONTROL.st)) {
        const ok = await doWake();
        if (!ok) break;
      }
      // If the user kept tapping during wake, flush steppers now so we send the final value.
      if (CONTROL.debounce && CONTROL.debounce.temp) flushDebounced('temp');
      if (CONTROL.debounce && CONTROL.debounce.limit) flushDebounced('limit');
      const job = (CONTROL.queue || []).find(q => q.status === 'queued');
      if (!job) break;
      if (CONTROL.pinGate) break;
      job.status = 'sending';
      job.sentAt = Date.now();
      renderControl();
      try {
        const res = await sendCommand(job.payload);
        if (job.payload && job.payload.pin) job.payload.pin = '';
        if (res.ok && ctlIsClimatePayload(job.payload)) {
          /* Dec 16 2026: a climate command counts only when a reading shows the requested state. */
          if (res.confirmed && !res.disagree && ctlPayloadMatches(job.payload, CONTROL.st)) ctlClimateDone(job, 'Confirmed');
          else void ctlVerifyClimate(job);
        } else if (!res.ok) {
          job.status = 'failed';
          job.error = res.error || 'Command failed';
          setCtlResult(false, job.error);
        } else if (res.disagree) {
          job.status = 'failed';
          job.error = res.disagree;
          setCtlResult(false, res.disagree);
        } else {
          job.status = 'sent';
          ctlClearOptForPayload(job.payload);
          ctlSetWake('sent');
          setCtlResult(true, res.confirmed ? 'Confirmed' : 'Sent, but not yet confirmed.');
        }
      } catch (e) {
        if (job.payload && job.payload.pin) job.payload.pin = '';
        job.status = 'failed';
        job.error = 'Could not reach the command service.';
        setCtlResult(false, job.error);
      }
      renderControl();
    }
  } finally {
    CONTROL.drainRunning = false;
    CONTROL.busy = false;
    CONTROL.waking = false;
    clearWake();
    if (!CONTROL.pinGate && !(CONTROL.wake && CONTROL.wake.phase === 'failed') && (CONTROL.queue || []).some(q => q.status === 'queued')) void drainQueue();
  }
}

async function retryWake(){
  ctlSetWake('waking');
  renderControl();
  const ok = await doWake();
  if (ok) {
    (CONTROL.queue || []).forEach(q => { if (q.status === 'failed' && !q.risky) q.status = 'queued'; });
    void drainQueue();
  }
}
async function retryQueued(key){
  const q = (CONTROL.queue || []).slice().reverse().find(x => x.key === key && x.status === 'failed');
  if (q && ctlIsClimatePayload(q.payload)) {
    /* Dec 16 2026: check the cached state first (never wakes the truck); skip re-sending if it already matches. */
    q.status = 'verifying';
    renderControl();
    await ctlReadCached();
    if (q.status !== 'verifying') return;
    if (ctlPayloadMatches(q.payload, CONTROL.st)) {
      ctlClimateDone(q, 'Already done: the truck reports ' + ctlMatchText(q.payload) + '. Nothing re-sent.');
      renderControl();
      return;
    }
  }
  if (q) q.status = 'queued';
  renderControl();
  void drainQueue();
}
async function enqueueWakeRefresh(){
  if (!ctlReady()) { CONTROL.enablePrompt = true; renderControl(); return; }
  enqueueItem({key: 'wake', act: 'wake', payload: {cmd: 'wake'}});
  renderControl();
  void drainQueue();
}

async function runSafeCommand(act){ return enqueueSafe(act); }

async function submitRiskyCommand(){
  const c = CONTROL.confirm;
  if (!c) return;
  const pinEl = document.getElementById('ctlpin');
  const pin = (pinEl && pinEl.value || '');
  if (!/^\d{8}$/.test(pin)) return;
  const payload = {cmd: c.cmd, pin: pin};   // v144: PIN only; the server no longer needs the typed word
  if (pinEl) pinEl.value = '';
  closeConfirm({keepGate: false});
  enqueueItem({key: c.id || c.cmd, act: c.id, payload: payload, risky: true});
  renderControl();
  void drainQueue();
}

function showWakeThen(label){
  // v150: no modal. Kept so any leftover caller is a no-op besides the pill.
  ctlSetWake('waking', label);
}

function ctlBack(){
  if (CONTROL.view === 'software-detail') { CONTROL.view = 'software'; CONTROL.detail = null; renderControl(); return; }
  if (CONTROL.view === 'software') { CONTROL.view = 'home'; renderControl(); }
}

function hookControl(){
  if (CONTROL.hooked) return;
  CONTROL.hooked = true;
  const back = document.getElementById('ctlback');
  if (back) back.addEventListener('click', ctlBack);
  document.addEventListener('click', e => {
    if (!(typeof S !== 'undefined' && S.mode === 'control')) return;
    if (e.target.closest('[data-act], .ctl-overlay, .ctl-sheet')) handleControlClick(e);
  }, true);
  document.addEventListener('click', e => {
    const tab = e.target.closest && e.target.closest('#tabbar button[data-mode]');
    if (!tab) return;
    const mode = tab.getAttribute('data-mode');
    if (mode !== 'control') CONTROL._statusOnce = false;
  }, true);
  // wrap setModeClass / render if present
  const _set = window.setModeClass;
  // setModeClass is not on window (function in classic script). Patch via render hook instead.
  const origRender = window.render;
  // render is also a function declaration - in classic scripts it is a global.
}

window.handleControlClick = handleControlClick;
window.renderControl = renderControl;
window.ctlBack = ctlBack;
window.afterTrackerUnlock = afterTrackerUnlock;
document.addEventListener('DOMContentLoaded', hookControl);
if (document.readyState !== 'loading') hookControl();


/* ---------- v90: current location map (Control status card) ----------
   Reads the encrypted snapshot the droplet writes from streamed telemetry (/live/<name>.json on the droplet's nginx).
   A static file read: it never calls Tesla, never wakes the truck, costs nothing.
   Moving: refetched every 5 s. Parked or stale: every 60 s. Only while the Control page is on screen. */
const CTL_LIVE_BASE = 'https://146-190-255-1.sslip.io/live/';
const CTLLOC = { wrap: null, map: null, marker: null, data: null, err: '', timer: null, name: null, loaded: false, fitted: false };
const CTL_LOC_ICO = {
  speed: ctlIco('<path d="M5 17a8 8 0 1 1 14 0"/><path d="m12 13 4-4"/>'),
  fsd: ctlIco('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 4v6M5.5 15.5 10 13M18.5 15.5 14 13"/>'),
  brake: ctlIco('<circle cx="12" cy="12" r="5"/><path d="M5.6 6a9 9 0 0 0 0 12M18.4 6a9 9 0 0 1 0 12"/>'),
  heading: ctlIco('<circle cx="12" cy="12" r="8"/><path d="m12 7 3 8-3-2-3 2z"/>'),
  pin: ctlIco('<path d="M12 21s-6-5.7-6-11a6 6 0 0 1 12 0c0 5.3-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/>')
};
async function ctlLiveName(){
  if (CTLLOC.name) return CTLLOC.name;
  if (typeof S === 'undefined' || !S.key) return null;
  const k = await crypto.subtle.importKey('raw', S.key, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode('happytruck-live-v1')));
  CTLLOC.name = Array.from(sig).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32) + '.json';
  return CTLLOC.name;
}
function ctlLocLive(d){ return !!(d && d.moving && Date.now() / 1000 - (d.gen || d.ts || 0) < 120); }
function ctlLocWhen(ts){
  if (!ts) return '—';
  const d = new Date(ts * 1000), now = new Date();
  const t = d.toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});
  if (d.toDateString() === now.toDateString()) return t;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday ' + t;
  return d.toLocaleDateString('en-US', {month: 'short', day: 'numeric'}) + ', ' + t;
}
function ctlLocAgo(ts){
  const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
  return s < 60 ? s + ' s ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : '';
}
function ensureCtlLocWrap(){
  if (CTLLOC.wrap) return CTLLOC.wrap;
  const w = document.createElement('div');
  w.className = 'ctl-loc';
  w.innerHTML = `<div class="ctl-map" id="ctlmap"></div>
    <div class="ctl-loc-info"><span class="ic">${CTL_LOC_ICO.pin}</span><div class="grow"><div class="pl"></div><div class="sb"></div></div></div>
    <div class="ctl-loc-live hidden"></div>
    <p class="ctl-loc-note hidden"></p>`;
  CTLLOC.wrap = w;
  return w;
}
function mountCtlLoc(){
  const slot = document.getElementById('ctl-loc-slot');
  if (!slot) return;
  const w = ensureCtlLocWrap();
  slot.replaceWith(w);
  paintCtlLoc();
  if (CTLLOC.map) setTimeout(() => { try { CTLLOC.map.resize(); } catch (e) {} }, 0);
  scheduleCtlLoc(CTLLOC.loaded ? null : 0);
}
function ctlLocOnScreen(){
  return typeof S !== 'undefined' && S.mode === 'control' && CONTROL.view === 'home' && !document.hidden && CTLLOC.wrap && CTLLOC.wrap.isConnected;
}
function scheduleCtlLoc(ms){
  if (ms == null) { if (CTLLOC.timer) return; ms = ctlLocLive(CTLLOC.data) ? 5000 : 60000; }
  clearTimeout(CTLLOC.timer);
  CTLLOC.timer = setTimeout(async () => {
    CTLLOC.timer = null;
    if (!ctlLocOnScreen()) return;          // resumes when Control is shown again
    await fetchCtlLoc();
    scheduleCtlLoc(ctlLocLive(CTLLOC.data) ? 5000 : 60000);
  }, ms);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && ctlLocOnScreen()) scheduleCtlLoc(0); });
async function fetchCtlLoc(){
  try {
    const name = await ctlLiveName();
    if (!name) throw new Error('locked');
    const r = await fetch(CTL_LIVE_BASE + name + '?t=' + Date.now(), {cache: 'no-store'});
    if (!r.ok) throw new Error('http ' + r.status);
    CTLLOC.data = await decrypt(await r.json(), S.key);
    CTLLOC.err = '';
  } catch (e) {
    CTLLOC.err = 'Location unavailable · couldn’t read the droplet’s location snapshot.';
  }
  CTLLOC.loaded = true;
  paintCtlLoc();
}
function ctlTrailFeatures(d){
  const tr = (d.trail || []).map(p => ({c: [p[1], p[0]], f: p[2]}));
  if (d.moving && d.lat != null) tr.push({c: [d.lon, d.lat], f: tr.length ? tr[tr.length - 1].f : null});
  const feats = [];
  if (tr.length < 2) return feats;
  const cls = f => f === 1 ? 1 : f === 0 ? 0 : 2;
  let seg = [tr[0].c], cur = cls(tr[1].f);
  for (let i = 1; i < tr.length; i++) {
    const k = cls(tr[i].f);
    if (k !== cur) { feats.push({type: 'Feature', properties: {fsd: cur}, geometry: {type: 'LineString', coordinates: seg}}); seg = [tr[i - 1].c]; cur = k; }
    seg.push(tr[i].c);
  }
  feats.push({type: 'Feature', properties: {fsd: cur}, geometry: {type: 'LineString', coordinates: seg}});
  return feats;
}
function paintCtlLoc(){
  const w = CTLLOC.wrap; if (!w) return;
  const d = CTLLOC.data;
  const mapEl = w.querySelector('.ctl-map'), pl = w.querySelector('.pl'), sb = w.querySelector('.sb');
  const liveEl = w.querySelector('.ctl-loc-live'), note = w.querySelector('.ctl-loc-note');
  if (!d) {
    mapEl.classList.add('empty');
    pl.textContent = CTLLOC.loaded ? 'Location unavailable' : 'Loading location…';
    sb.textContent = CTLLOC.loaded ? (CTLLOC.err || '') : 'From streamed telemetry · never wakes the truck';
    liveEl.classList.add('hidden'); note.classList.add('hidden');
    return;
  }
  mapEl.classList.remove('empty');
  const live = ctlLocLive(d);
  if (d.moving) {
    pl.textContent = live ? 'Driving' + (d.from ? ' · from ' + d.from : '') : 'Last seen driving' + (d.from ? ' · from ' + d.from : '');
  } else {
    pl.textContent = d.place || `${(+d.lat).toFixed(4)}, ${(+d.lon).toFixed(4)}`;
  }
  const ago = ctlLocAgo(d.ts);
  sb.textContent = (d.moving ? (live ? 'Live' : 'Signal stale') : 'Parked') + ' · updated ' + ctlLocWhen(d.ts) + (ago && d.moving ? ' (' + ago + ')' : '');
  if (d.moving) {
    const na = '<span class="na">Unavailable</span>';
    const spd = live && d.speed_mph != null ? `${d.speed_mph}<small> mph</small>` : na;
    liveEl.innerHTML = `
      <div class="ctl-lr"><span class="ic">${CTL_LOC_ICO.speed}</span><span class="k">Speed</span><span class="v">${spd}</span></div>
      <div class="ctl-lr"><span class="ic">${CTL_LOC_ICO.fsd}</span><span class="k">FSD</span><span class="v">${d.fsd_now == null ? na : (d.fsd_now ? 'On' : 'Off')}</span></div>
      <div class="ctl-lr"><span class="ic">${CTL_LOC_ICO.brake}</span><span class="k">Brake</span><span class="v">${d.brake == null ? na : (d.brake ? 'On' : 'Off')}</span></div>
      <div class="ctl-lr"><span class="ic">${CTL_LOC_ICO.heading}</span><span class="k">Heading</span><span class="v">${d.heading == null ? na : Math.round(d.heading) + '°'}</span></div>`;
    liveEl.classList.remove('hidden');
    note.innerHTML = '<span class="lg fsd">━ FSD</span><span class="lg man">━ manual</span><span class="lg unk">━ not known yet</span><br>Trail colors lag about 1 mile. FSD, brake and heading aren’t streamed in real time.';
    note.classList.remove('hidden');
  } else {
    liveEl.classList.add('hidden'); note.classList.add('hidden');
  }
  paintCtlMap(d);
}
/* v97: heading isn't streamed, so the marker faces the direction between the last two trail points
   (≥3 m apart) while moving; parked keeps the last orientation we saw, or north if there's none. */
function ctlBearing(d) {
  let brg = null;
  try { const v = localStorage.getItem('ht-ctl-brg'); if (v !== null && isFinite(+v)) brg = +v; } catch (e) {}
  if (d.moving || brg === null) {
    const pts = (d.trail || []).map(p => [p[1], p[0]]);
    const last = pts.length ? pts[pts.length - 1] : null;
    if (d.moving && (!last || distM(last, [d.lon, d.lat]) > 3)) pts.push([d.lon, d.lat]);
    for (let i = pts.length - 1; i > 0; i--) {
      for (let j = i - 1; j >= 0; j--) if (distM(pts[j], pts[i]) > 3) { brg = bearingDeg(pts[j], pts[i]); i = 0; break; }
    }
    if (brg !== null) { try { localStorage.setItem('ht-ctl-brg', String(Math.round(brg))); } catch (e) {} }
  }
  return brg === null ? 0 : brg;
}
function paintCtlMap(d){
  if (typeof maplibregl === 'undefined') return;
  const el = CTLLOC.wrap.querySelector('.ctl-map');
  const pos = [d.lon, d.lat];
  const feats = ctlTrailFeatures(d);
  if (!CTLLOC.map) {
    const m = new maplibregl.Map({container: el, style: 'https://tiles.openfreemap.org/styles/dark', center: pos, zoom: d.moving ? 14 : 15,
      attributionControl: {compact: true}, cooperativeGestures: true, dragRotate: false, pitchWithRotate: false});
    CTLLOC.map = m;
    const pin = document.createElement('div'); pin.className = 'truck ctl-truck'; pin.innerHTML = TRUCK_SVG;   // v97: same Cybertruck marker as trip playback
    CTLLOC.marker = new maplibregl.Marker({element: pin, rotationAlignment: 'map', pitchAlignment: 'map', rotation: ctlBearing(d)}).setLngLat(pos).addTo(m);
    m.on('load', () => {
      const at = el.querySelector('.maplibregl-ctrl-attrib'); if (at) at.classList.remove('maplibregl-compact-show');
      m.addSource('ctltrail', {type: 'geojson', data: {type: 'FeatureCollection', features: ctlTrailFeatures(CTLLOC.data || d)}});
      m.addLayer({id: 'ctltrail', type: 'line', source: 'ctltrail', layout: {'line-cap': 'round', 'line-join': 'round'},
        paint: {'line-color': ['match', ['get', 'fsd'], 1, '#3e8bff', 0, '#34c759', '#6b7380'], 'line-width': 5, 'line-opacity': .95}});
    });
  } else {
    const src = CTLLOC.map.getSource && CTLLOC.map.getSource('ctltrail');
    if (src) src.setData({type: 'FeatureCollection', features: feats});
    CTLLOC.marker.setLngLat(pos);
    CTLLOC.marker.setRotation(ctlBearing(d));
  }
  const m = CTLLOC.map;
  if (d.moving && !CTLLOC.fitted && (d.trail || []).length > 1) {   // first moving view: show the whole recent trail
    const b = new maplibregl.LngLatBounds(pos, pos);
    d.trail.forEach(p => b.extend([p[1], p[0]]));
    m.fitBounds(b, {padding: 28, maxZoom: 15, duration: 0});
    CTLLOC.fitted = true;
  } else if (d.moving) {
    if (!m.getBounds().contains(pos)) m.easeTo({center: pos, duration: 800});   // keep the truck in view without fighting the user
  } else {
    if (CTLLOC.fitted) m.jumpTo({center: pos, zoom: 15});
    else m.jumpTo({center: pos});
    CTLLOC.fitted = false;
  }
  CTLLOC.marker.getElement().classList.toggle('live', ctlLocLive(d));
}

/* v150 test hook: intercept /control fetch only. Production never enables this. */
function installCtlMock(opts){
  const prev = window._ctlFetchReal || window.fetch.bind(window);
  window._ctlFetchReal = prev;
  const mock = Object.assign({
    enabled: true,
    asleep: true,
    wakeMs: 400,
    hangWake: false,
    failWake: false,
    failCmd: null,
    status: {
      present: true, source: 'cache', vehicle_state: 'asleep',
      climate_on: true, set_temp_f: 70, cabin_f: 48, locked: true, sentry: true,
      charge_limit_pct: 83, charging_state: 'Disconnected', plugged_in: false,
      battery_pct: 61, rated_range_mi: 198, last_seen_ts: Math.floor(Date.now()/1000) - 3600,
      last_seen_et: '6:31 PM ET'
    },
    log: []
  }, opts || {});
  if (opts && opts.asleep === false) {
    mock.asleep = false;
    mock.status.vehicle_state = 'online';
  } else if (mock.asleep) {
    mock.status.vehicle_state = mock.status.vehicle_state || 'asleep';
  }
  CONTROL.mock = mock;
  CONTROL.queue = [];
  CONTROL.opt = {};
  CONTROL.debounce = {};
  CONTROL.pinGate = false;
  CONTROL.drainRunning = false;
  CONTROL.busy = false;
  CONTROL.waking = false;
  CONTROL.wake = {phase: 'idle', detail: '', startedAt: 0};
  CONTROL.st = Object.assign({}, mock.status);
  applyLiveState(mock.status, 'mock');
  function jsonRes(status, obj, delay){
    return new Promise((resolve, reject) => {
      const wait = delay == null ? (mock.cmdMs || 50) : delay;
      setTimeout(() => {
        resolve(new Response(JSON.stringify(obj), {status: status, headers: {'Content-Type': 'application/json'}}));
      }, wait);
    });
  }
  window.fetch = function(url, init){
    const u = String(url);
    if (!mock.enabled || u.indexOf('/control') === -1) return prev(url, init);
    const path = u.split('/control')[1] || '';
    const method = ((init && init.method) || 'GET').toUpperCase();
    if (method === 'GET' && path.indexOf('/status') === 0) {
      return jsonRes(200, Object.assign({}, mock.status), 10);
    }
    if (method === 'POST' && path.indexOf('/session') === 0) {
      return jsonRes(200, {ok: true, token: 'mock-token', expires_in: 3600}, 10);
    }
    if (method === 'POST' && path.indexOf('/command') === 0) {
      let body = {};
      try { body = JSON.parse((init && init.body) || '{}'); } catch (e) { body = {}; }
      const rec = {cmd: body.cmd, temp_f: body.temp_f, percent: body.percent, hasPin: !!body.pin};
      mock.log.push(rec);
      if (body.cmd === 'wake') {
        if (mock.hangWake) {
          return new Promise((resolve, reject) => {
            const sig = init && init.signal;
            if (!sig) return; // never resolves, and no abort hook
            const fail = () => {
              const err = new Error('timeout');
              err.name = 'AbortError';
              reject(err);
            };
            if (sig.aborted) { fail(); return; }
            sig.addEventListener('abort', fail, {once: true});
          });
        }
        if (mock.failWake) return jsonRes(502, {ok: false, cmd: 'wake', error: 'wake timeout'}, mock.wakeMs);
        mock.asleep = false;
        mock.status.vehicle_state = 'online';
        return jsonRes(200, {ok: true, cmd: 'wake', detail: 'woke', confirmed: true, state: Object.assign({}, mock.status, {vehicle_state: 'online'})}, mock.wakeMs);
      }
      if (mock.failCmd && (mock.failCmd === body.cmd || mock.failCmd === true)) {
        return jsonRes(502, {ok: false, cmd: body.cmd, error: 'command failed'}, 40);
      }
      mock.asleep = false;
      mock.status.vehicle_state = 'online';
      if (body.cmd === 'climate-set-temp' && body.temp_f != null) mock.status.set_temp_f = body.temp_f;
      if (body.cmd === 'climate-on') mock.status.climate_on = true;
      if (body.cmd === 'climate-off') mock.status.climate_on = false;
      if (body.cmd === 'charging-set-limit' && body.percent != null) mock.status.charge_limit_pct = body.percent;
      if (body.cmd === 'lock') mock.status.locked = true;
      if (body.cmd === 'unlock' || body.cmd === 'door-unlock') mock.status.locked = false;
      return jsonRes(200, {ok: true, cmd: body.cmd, detail: 'ok', confirmed: true, state: Object.assign({}, mock.status)}, mock.cmdMs || 40);
    }
    return prev(url, init);
  };
  return mock;
}
function uninstallCtlMock(){
  if (window._ctlFetchReal) { window.fetch = window._ctlFetchReal; delete window._ctlFetchReal; }
  if (CONTROL) CONTROL.mock = null;
}
window.installCtlMock = installCtlMock;
window.uninstallCtlMock = uninstallCtlMock;

/* v176: status-card notes (Control > status card). At most two short lines:
   1) weather (rain / snow heads-up, cold overnight lowering range -> plug in) from Open-Meteo, free, no key;
   2) weekend: DTE D1.11 has no 3-7 PM peak on Sat/Sun (the app's rates.py also treats only Mon-Fri as peak; D1.11 has no holiday exception).
   Real forecast data only; a note is hidden when it does not apply, and weather failures are silent. Cached in localStorage for 1 h. */
const CTLWX = { data: null, at: 0, busy: false, failAt: 0 };
const CTLWX_KEY = 'ht_ctl_wx_v1', CTLWX_TTL = 3600e3, CTLWX_STALE = 6 * 3600e3, CTLWX_BACKOFF = 600e3;
const CTLWX_HOME = { lat: 42.7, lon: -83.2 };   /* metro Detroit, 0.1° grid */
const CTLWX_AWAY_KM = 60;                       /* truck farther than this from home: hide weather notes */
const CTLWX_COLD_F = 25;                        /* overnight low at or below this trims range enough to mention */
const CTLWX_POP = 50;                           /* hourly precipitation probability needed */
const CTLNOTE_IC = {
  rain: '<path d="M7.5 14.5a4 4 0 0 1-.6-7.9A5.5 5.5 0 0 1 17.6 8a3.3 3.3 0 0 1 .2 6.5"/><path d="m9 17-1 2.4M13 17l-1 2.4M17 17l-1 2.4"/>',
  snow: '<path d="M12 3v18M4.6 7.5l14.8 9M19.4 7.5l-14.8 9"/><path d="m9.5 4.5 2.5 2 2.5-2M9.5 19.5l2.5-2 2.5 2"/>',
  cold: '<path d="M10 14.5V5.5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0z"/><path d="M12 9v6.5"/>',
  cal: '<rect x="4" y="5.5" width="16" height="14.5" rx="2.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>'
};
function ctlDetNow() {
  try {
    const m = window.HT_NOTES_MOCK && window.HT_NOTES_MOCK.now;   /* 'YYYY-MM-DDTHH' (test hook; unset in normal use) */
    let date, hour;
    if (m) { date = m.slice(0, 10); hour = +m.slice(11, 13); }
    else {
      const p = {};
      new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Detroit', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
      date = p.year + '-' + p.month + '-' + p.day; hour = +p.hour % 24;
    }
    const d = new Date(date + 'T12:00:00Z');
    const tom = new Date(d.getTime() + 864e5).toISOString().slice(0, 10);
    return { date, hour, dow: d.getUTCDay(), tom };
  } catch (e) { return null; }
}
function ctlWxRead() {
  try {
    const j = JSON.parse(localStorage.getItem(CTLWX_KEY) || 'null');
    if (j && j.at && Array.isArray(j.hours) && Date.now() - j.at < CTLWX_STALE) return j;
  } catch (e) {}
  return null;
}
function ctlWxHours() {
  const mk = window.HT_NOTES_MOCK && window.HT_NOTES_MOCK.hours;
  if (mk) return mk;
  return CTLWX.data && Date.now() - CTLWX.at < CTLWX_STALE ? CTLWX.data : null;
}
async function ctlWxLoad() {
  try {
    if (window.HT_NOTES_MOCK || CTLWX.busy || typeof S === 'undefined' || S.mode !== 'control' || document.hidden) return;
    if (!CTLWX.data) { const c = ctlWxRead(); if (c) { CTLWX.data = c.hours; CTLWX.at = c.at; } }
    const now = Date.now();
    if (CTLWX.data && now - CTLWX.at < CTLWX_TTL) return;
    if (CTLWX.failAt && now - CTLWX.failAt < CTLWX_BACKOFF) return;
    CTLWX.busy = true;
    const url = 'https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
      latitude: CTLWX_HOME.lat, longitude: CTLWX_HOME.lon, hourly: 'temperature_2m,precipitation_probability,weather_code',
      temperature_unit: 'fahrenheit', timezone: 'America/Detroit', forecast_days: '2'
    });
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json(), h = j && j.hourly;
    if (!h || !Array.isArray(h.time) || !h.time.length) throw new Error('bad weather');
    const hours = h.time.map((t, i) => ({ t, temp: h.temperature_2m && h.temperature_2m[i], pop: h.precipitation_probability && h.precipitation_probability[i], code: h.weather_code && h.weather_code[i] }));
    CTLWX.data = hours; CTLWX.at = Date.now(); CTLWX.failAt = 0;
    try { localStorage.setItem(CTLWX_KEY, JSON.stringify({ at: CTLWX.at, hours })); } catch (e) {}
  } catch (e) {
    CTLWX.failAt = Date.now();
  } finally {
    CTLWX.busy = false;
    try { ctlNotesRefreshDom(); } catch (e) {}
  }
}
function ctlWxAway() {
  const d = (typeof CTLLOC !== 'undefined') && CTLLOC.data;
  if (!d || d.lat == null || d.lon == null || isNaN(+d.lat) || isNaN(+d.lon)) return false;
  const rad = Math.PI / 180, dLat = (d.lat - CTLWX_HOME.lat) * rad, dLon = (d.lon - CTLWX_HOME.lon) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(CTLWX_HOME.lat * rad) * Math.cos(d.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a)) > CTLWX_AWAY_KM;
}
function ctlPrecipKind(code) {
  if (code == null) return null;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code === 56 || code === 57 || code === 66 || code === 67) return 'ice';
  if (code >= 95 && code <= 99) return 'storm';
  if ((code >= 51 && code <= 65) || (code >= 80 && code <= 82)) return 'rain';
  return null;
}
const CTLWX_RANK = { snow: 4, ice: 3, storm: 2, rain: 1 };
function ctlPrecip(hours, from, to) {
  let kind = null, pop = 0;
  hours.forEach(h => {
    if (h.t < from || h.t > to || h.pop == null || h.pop < CTLWX_POP) return;
    const k = ctlPrecipKind(h.code); if (!k) return;
    if (!kind || CTLWX_RANK[k] > CTLWX_RANK[kind]) kind = k;
    if (h.pop > pop) pop = h.pop;
  });
  return kind ? { kind, pop } : null;
}
function ctlWxNote(st, now, hours) {
  const p2 = n => String(n).padStart(2, '0');
  const nowKey = now.date + 'T' + p2(now.hour) + ':00';
  /* precipitation: rest of today (until 10 PM), else tomorrow's waking hours */
  let pr = null, when = '';
  if (now.hour < 21) { pr = ctlPrecip(hours, nowKey, now.date + 'T22:00'); when = 'later today'; }
  if (!pr) { pr = ctlPrecip(hours, now.tom + 'T06:00', now.tom + 'T22:00'); when = 'tomorrow'; }
  /* overnight low: 8 PM tonight to 8 AM */
  const early = now.hour < 8;
  const from = (early || now.hour >= 20) ? nowKey : now.date + 'T20:00';
  const to = (early ? now.date : now.tom) + 'T08:00';
  let low = null;
  hours.forEach(h => { if (h.t >= from && h.t <= to && h.temp != null && !isNaN(+h.temp)) low = low == null ? +h.temp : Math.min(low, +h.temp); });
  low = low == null ? null : Math.round(low);
  const plugged = st && st.plugged_in;
  let cold = low != null && low <= CTLWX_COLD_F && plugged !== true;
  const plug = cold && plugged === false;
  const lbl = { snow: 'Snow', ice: 'Freezing rain', storm: 'Storms', rain: 'Rain' };
  let text = '', ic = 'cold';
  if (pr) {
    ic = pr.kind === 'snow' || pr.kind === 'ice' ? 'snow' : 'rain';
    const P = `${lbl[pr.kind]} ${when}, ${Math.round(pr.pop)}% chance`;
    if (cold) text = `${P}. Low of ${low}°F overnight cuts range${plug ? ': plug in tonight.' : '.'}`;
    else text = `${P}.` + (pr.kind === 'snow' || pr.kind === 'ice' ? ' Allow extra drive time.' : '');
  } else if (cold) {
    text = `Low of ${low}°F overnight cuts range${plug ? '. Plug in tonight.' : '.'}`;
  }
  return text ? { ic, text } : null;
}
function ctlNotes(st) {
  const out = [];
  try {
    const now = ctlDetNow(); if (!now) return out;
    const hours = ctlWxHours();
    if (hours && !ctlWxAway()) { const w = ctlWxNote(st, now, hours); if (w) out.push(w); }
    if (now.dow === 0 || now.dow === 6) out.push({ ic: 'cal', text: 'Weekend: no 3–7 PM peak rate, so any charge time costs the same.' });
  } catch (e) {}
  return out.slice(0, 2);
}
function ctlNotesHtml(st) {
  try {
    const n = ctlNotes(st); if (!n.length) return '';
    return `<div class="ctl-notes" id="ctl-notes">${n.map(x => `<div class="ctl-note"><span class="ic">${ctlIco(CTLNOTE_IC[x.ic] || '')}</span><span class="t">${ctlEsc(x.text)}</span></div>`).join('')}</div>`;
  } catch (e) { return ''; }
}
function ctlNotesRefreshDom() {
  if (typeof S === 'undefined' || S.mode !== 'control' || CONTROL.view !== 'home') return;
  const st = ctlView(CONTROL.st || {}), html = ctlNotesHtml(st), cur = document.getElementById('ctl-notes');
  if (cur) { if (html) cur.outerHTML = html; else cur.remove(); return; }
  if (!html) return;
  const row = document.querySelector('.ctl-status .ctl-refresh');
  if (row) row.insertAdjacentHTML('beforebegin', html);
}
window.ctlNotesRefreshDom = ctlNotesRefreshDom;
