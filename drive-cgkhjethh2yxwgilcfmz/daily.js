/* Team Daily Reports tab (v81). Data: S.meta.daily_reports (encrypted payload), newest first.
   Mirrors News: one day at a time, ‹ date › in the top row, Archive pill lists past days by month.
   Audio: r.audio.file = d/a-<date>-<hash>.bin = iv(12) + AES-GCM(mp3) with the payload key (S.key); decrypted to a blob URL. */
(function () {
  const DAILY = window.DAILY = { date: null, archive: false, blobs: {}, loading: {},
    view: localStorage.getItem('ht_rview') === 'reports' ? 'reports' : 'summary' };   // v84: Report = Summary | Team Daily Reports
  const e = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const hrs = v => (Math.round(v * 10) / 10).toString();
  const L = a => Array.isArray(a) ? a.filter(x => typeof x === 'string' && x.trim()) : [];
  const svg = (p, cls) => `<svg class="${cls || 'dr-ico'}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const ICO = {
    overview: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h4"/>',
    blocker: '<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.4v.1"/>',
    question: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.6v.3M12 17.3v.1"/>',
    bulb: '<path d="M9.5 18h5M10.5 21h3"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>',
    wrench: '<path d="M14.5 6.5a4 4 0 0 0-5.2 5.2L3.5 17.5l3 3 5.8-5.8a4 4 0 0 0 5.2-5.2l-2.4 2.4-2.6-.6-.6-2.6z"/>',
    sparkle: '<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/><path d="M18.5 16v4M16.5 18h4"/>',
    request: '<path d="M4 5h16v11H9.5L5 20v-4H4z"/><path d="M8 9.5h8M8 12.5h5"/>',
    team: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9.5" r="2.4"/><path d="M15.8 14.2A4.5 4.5 0 0 1 21 18.5"/>',
    audio: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 9.5a3.5 3.5 0 0 1 0 5"/>',
    flag: '<path d="M5 20.5V4h10.5l-1.35 4.2L16.5 12.5H5"/>',
    flagOn: '<path d="M5 20.5V4h10.5l-1.35 4.2L16.5 12.5H5" fill="currentColor"/>',
    checkOff: '<circle cx="12" cy="12" r="7.25"/>',
    checkOn: '<circle cx="12" cy="12" r="7.25"/><path d="m8.2 12.2 2.5 2.5 5.1-5.2"/>',
    /* v163: icon-only item actions: approve (check), ignore (X), flag */
    approve: '<path d="m5.5 12.5 4.4 4.4L18.8 7.6"/>',
    ignore: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'
  };
  // Per-bot glyph + color (original palette families; never teal). Matched by name; unknown bots get the generic robot.
  const BOTS = [
    { re: /\bcso\b|chief\s+(of\s+)?staff/i, c: '#a98bff', g: '<circle cx="12" cy="12" r="9"/><path d="m15.6 8.4-2.2 5-5 2.2 2.2-5z"/>' },
    { re: /builder|\bcdo\b/i, c: 'var(--acc)', g: '<path d="M14 6 4.5 15.5l4 4L18 10"/><path d="M12.5 4.5 15 2l7 7-2.5 2.5z"/>' },
    { re: /operator|\bcoo\b/i, c: 'var(--grn)', g: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.2"/><path d="M3.4 10.6 9.9 12M20.6 10.6 14.1 12M12 14.2V21"/>' },
    { re: /research/i, c: '#f07ab0', g: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 6 6"/>' },
    { re: /home/i, c: 'var(--eff-lab)', g: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-5.5h4V20"/>' },
    { re: /inbox|triage/i, c: 'var(--lime)', g: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5.5 5h13l2.5 8v6H3v-6z"/>' }
  ];
  const GENERIC = { c: 'var(--mut)', g: '<rect x="5" y="8.5" width="14" height="10.5" rx="3"/><path d="M12 4.5v4M9.5 13.2v.6M14.5 13.2v.6"/>' };
  const botStyle = name => BOTS.find(b => b.re.test(name || '')) || GENERIC;

  /* v151: per-item done / flag. Id = sha256(date|section|normalized text) hex[:16],
     so a nightly rebuild with the same wording keeps the mark. State lives on the
     droplet behind the Control device token, with localStorage as an offline cache. */
  const MARKS_LS = 'ht_daily_marks';
  const MARKS_API = 'https://146-190-255-1.sslip.io/api/daily';
  DAILY.flaggedOnly = localStorage.getItem('ht_daily_flagged') === '1';
  DAILY.marks = {};
  try { DAILY.marks = JSON.parse(localStorage.getItem(MARKS_LS) || '{}') || {}; } catch (x) { DAILY.marks = {}; }
  /* v172: approval work status from the droplet ({id: {status, note, owner, updated_at}}), cached offline. */
  const APPR_LS = 'ht_daily_appr';
  DAILY.appr = {};
  try { DAILY.appr = JSON.parse(localStorage.getItem(APPR_LS) || '{}') || {}; } catch (x) { DAILY.appr = {}; }
  const APPR_WORD = { picked_up: 'Picked up', in_progress: 'Started', done: 'Done', declined: 'Declined' };
  function apprLabel(id) {
    const a = DAILY.appr[id], st = markOf(id);
    if (!a || !APPR_WORD[a.status]) return null;
    const own = a.owner && a.status !== 'done' && a.status !== 'declined' ? ` · ${a.owner}` : '';
    const off = !st.done ? ' · un-approved' : '';
    return { text: APPR_WORD[a.status] + own + off, cls: a.status, note: a.note || '' };
  }
  function normText(t) {
    return String(t == null ? '' : t).normalize('NFC').replace(/[ \t\n\r\f\v]+/g, ' ').trim();
  }
  function htSha256hex(str) {
    const enc = new TextEncoder().encode(str);
    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
    const K = [
      0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    ];
    const len = enc.length, bit = len * 8, pad = ((len + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(pad); buf.set(enc); buf[len] = 0x80;
    const view = new DataView(buf.buffer); view.setUint32(pad - 4, bit, false);
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    for (let i = 0; i < pad; i += 64) {
      for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + j * 4, false);
      for (let j = 16; j < 64; j++) {
        const s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
        const s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let j = 0; j < 64; j++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[j] + w[j]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map(x => ('00000000' + x.toString(16)).slice(-8)).join('');
  }
  function itemId(date, section, text) {
    return htSha256hex(`${date}|${section}|${normText(text)}`).slice(0, 16);
  }
  const markOf = id => DAILY.marks[id] || { done: false, ignored: false, flagged: false, updated: 0 };
  const saveMarks = () => { try { localStorage.setItem(MARKS_LS, JSON.stringify(DAILY.marks)); } catch (x) {} };
  const ctlTok = () => { try { return localStorage.getItem('ht_control_token') || ''; } catch (x) { return ''; } };
  let _syncTimer = 0, _syncing = false, _syncAgain = false;
  function stashMark(id, patch) {
    const cur = markOf(id);
    DAILY.marks[id] = {
      done: 'done' in patch ? !!patch.done : !!cur.done,
      ignored: 'ignored' in patch ? !!patch.ignored : !!cur.ignored,
      flagged: 'flagged' in patch ? !!patch.flagged : !!cur.flagged,
      updated: Date.now()
    };
    saveMarks();
    return DAILY.marks[id];
  }
  function applyRow(id) {
    const st = markOf(id);
    document.querySelectorAll(`.dr-irow[data-id="${id}"]`).forEach(row => {
      row.classList.toggle('done', !!st.done);
      row.classList.toggle('ignored', !!st.ignored && !st.done);
      row.classList.toggle('flagged', !!st.flagged);
      const d = row.querySelector('.dr-donebtn'), g = row.querySelector('.dr-ignbtn'), f = row.querySelector('.dr-flagbtn');
      if (d) d.setAttribute('aria-pressed', st.done ? 'true' : 'false');
      if (g) g.setAttribute('aria-pressed', st.ignored && !st.done ? 'true' : 'false');
      if (f) f.setAttribute('aria-pressed', st.flagged ? 'true' : 'false');
      const lab = apprLabel(id), el = row.querySelector('.dr-ast');
      if (el) {
        el.hidden = !lab;
        el.className = 'dr-ast' + (lab ? ' ' + lab.cls : '');
        el.textContent = lab ? lab.text : '';
        if (lab && lab.note) el.title = lab.note; else el.removeAttribute('title');
      }
    });
  }
  function dayActionItems(r) {
    const s = r.suggestions || {};
    return [
      ...L(r.blockers).map(t => [r.date, 'blockers', t]),
      ...L(r.open_questions).map(t => [r.date, 'open_questions', t]),
      ...L(s.improvements).map(t => [r.date, 'improvements', t]),
      ...L(s.ideas).map(t => [r.date, 'ideas', t])
    ];
  }
  function countFlagged(r) {
    return dayActionItems(r).filter(([d, sec, t]) => markOf(itemId(d, sec, t)).flagged).length;
  }
  function applyFilterDom() {
    const on = !!DAILY.flaggedOnly;
    const wrap = document.querySelector('#main .dr-wrap');
    if (!wrap) return;
    wrap.classList.toggle('dr-flagview', on);
    wrap.querySelectorAll('.dr-irow').forEach(row => {
      const hide = on && !row.classList.contains('flagged');
      row.hidden = hide;
    });
    wrap.querySelectorAll('.dr-card').forEach(card => {
      if (!card.querySelector('.dr-irow')) return;
      const vis = [...card.querySelectorAll('.dr-irow')].some(x => !x.hidden);
      card.hidden = on && !vis;
      const subHeads = card.querySelectorAll('.dr-sub');
      subHeads.forEach(h => {
        let n = h.nextElementSibling, any = false;
        while (n && !n.classList.contains('dr-sub')) {
          if (n.classList.contains('dr-irow') && !n.hidden) any = true;
          n = n.nextElementSibling;
        }
        h.hidden = on && !any;
      });
    });
    wrap.querySelectorAll('.dr-secblock').forEach(block => {
      const card = block.querySelector('.dr-card');
      block.hidden = !!(on && card && card.hidden);
    });
    wrap.querySelectorAll('.dr-plain').forEach(el => { el.hidden = on; });
    let empty = wrap.querySelector('.dr-flagempty');
    const any = [...wrap.querySelectorAll('.dr-irow')].some(x => !x.hidden);
    if (on && !any) {
      if (!empty) {
        empty = document.createElement('div');
        empty.className = 'dr-flagempty';
        empty.textContent = 'No flagged items on this day.';
        const bar = wrap.querySelector('.dr-ifilter');
        if (bar && bar.nextSibling) wrap.insertBefore(empty, bar.nextSibling);
        else wrap.appendChild(empty);
      }
      empty.hidden = false;
    } else if (empty) empty.hidden = true;
    const chip = wrap.querySelector('.dr-fchip');
    if (chip) {
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
      const n = wrap.querySelectorAll('.dr-irow.flagged').length;
      const lab = chip.querySelector('.dr-fchip-l');
      if (lab) lab.textContent = n ? `Flagged · ${n}` : 'Flagged';
    }
  }
  function applyAllRows() {
    document.querySelectorAll('.dr-irow[data-id]').forEach(row => applyRow(row.dataset.id));
    applyFilterDom();
  }
  async function syncMarks() {
    const tok = ctlTok();
    if (!tok) return;
    if (_syncing) { _syncAgain = true; return; }
    _syncing = true;
    try {
      const res = await fetch(MARKS_API + '/marks', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ marks: DAILY.marks }),
        cache: 'no-store'
      });
      if (res.status === 401 || !res.ok) return;
      const data = await res.json();
      if (data && data.ok && data.marks && typeof data.marks === 'object') {
        /* Last-write-wins vs any toggles that happened after this request was sent.
           Also keeps optimistic local marks if a flaky response comes back empty. */
        const merged = Object.assign({}, data.marks);
        Object.keys(DAILY.marks).forEach(id => {
          const loc = DAILY.marks[id], srv = merged[id];
          if (!srv || (loc.updated || 0) > (srv.updated || 0)) merged[id] = loc;
        });
        DAILY.marks = merged;
        if (data.approvals && typeof data.approvals === 'object') {
          DAILY.appr = data.approvals;
          try { localStorage.setItem(APPR_LS, JSON.stringify(DAILY.appr)); } catch (x) {}
        }
        saveMarks();
        applyAllRows();
      }
    } catch (x) {
      /* offline: local cache already has the optimistic state */
    } finally {
      _syncing = false;
      if (_syncAgain) { _syncAgain = false; syncMarks(); }
    }
  }
  function scheduleSync() {
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(syncMarks, 250);
  }
  function toggleMark(id, field) {
    if (!id) return;
    const cur = markOf(id);
    /* v163: approve (done) and ignore are mutually exclusive; tapping the active one again undoes it. */
    const on = !cur[field];
    const patch = { [field]: on };
    if (on && field === 'done') patch.ignored = false;
    if (on && field === 'ignored') patch.done = false;
    stashMark(id, patch);
    applyRow(id);
    applyFilterDom();
    scheduleSync();
  }
  function flagBar(r) {
    const n = countFlagged(r);
    const on = !!DAILY.flaggedOnly;
    const tok = ctlTok();
    return `<div class="dr-ifilter">
      <button type="button" class="dr-fchip${on ? ' on' : ''}" aria-pressed="${on ? 'true' : 'false'}">${svg(ICO.flag, 'dr-ico')}<span class="dr-fchip-l">${n ? `Flagged · ${n}` : 'Flagged'}</span></button>
      ${tok ? '' : '<span class="dr-syncnote">Saved on this device. Enable Control to sync across phones.</span>'}
    </div>`;
  }
  function itemRow(date, section, text, ico, color) {
    const id = itemId(date, section, text);
    const st = markOf(id);
    const ign = !!st.ignored && !st.done;
    const cls = `dr-irow${st.done ? ' done' : ''}${ign ? ' ignored' : ''}${st.flagged ? ' flagged' : ''}`;
    const left = ico ? badge(ico, color, 'sm') : '';
    return `<div class="${cls}" data-id="${e(id)}" data-sec="${e(section)}">
      ${left}<span class="dr-itxt">${e(text)}${(() => { const l = apprLabel(id); return `<span class="dr-ast${l ? ' ' + l.cls : ''}"${l ? '' : ' hidden'}${l && l.note ? ` title="${e(l.note)}"` : ''}>${l ? e(l.text) : ''}</span>`; })()}</span>
      <div class="dr-iact">
        <button type="button" class="dr-donebtn" data-id="${e(id)}" data-field="done" aria-pressed="${st.done ? 'true' : 'false'}" aria-label="Approve" title="Approve">${svg(ICO.approve)}</button>
        <button type="button" class="dr-ignbtn" data-id="${e(id)}" data-field="ignored" aria-pressed="${ign ? 'true' : 'false'}" aria-label="Ignore" title="Ignore">${svg(ICO.ignore)}</button>
        <button type="button" class="dr-flagbtn" data-id="${e(id)}" data-field="flagged" aria-pressed="${st.flagged ? 'true' : 'false'}" aria-label="Flag" title="Flag">${svg(ICO.flag)}<span class="on">${svg(ICO.flagOn)}</span></button>
      </div>
    </div>`;
  }
  DAILY.normText = normText;
  DAILY.itemId = itemId;
  DAILY.sha256 = htSha256hex;
  DAILY.syncMarks = syncMarks;
  DAILY.toggleMark = toggleMark;


  function reports() {
    const r = (typeof S !== 'undefined' && S.meta && Array.isArray(S.meta.daily_reports)) ? S.meta.daily_reports : [];
    return r.filter(x => x && /^\d{4}-\d{2}-\d{2}$/.test(x.date || '')).slice().sort((a, b) => b.date < a.date ? -1 : b.date > a.date ? 1 : 0);
  }
  function cur(reps) {
    let i = reps.findIndex(r => r.date === DAILY.date);
    if (i < 0) { i = 0; DAILY.date = reps.length ? reps[0].date : null; }
    return i;
  }
  const dparts = d => { const [y, m, dd] = d.split('-').map(Number); return { y, m, dd, dow: new Date(y, m - 1, dd).getDay() }; };
  const longDate = d => { const p = dparts(d); return `${DOW[p.dow]}, ${MON[p.m - 1].slice(0, 3)} ${p.dd}, ${p.y}`; };
  function dayHours(r) {
    if (typeof r.total_hours === 'number') return { v: r.total_hours, est: false };
    const k = (r.team || []).filter(t => typeof t.hours === 'number');
    return k.length ? { v: k.reduce((s, t) => s + t.hours, 0), est: true } : null;
  }
  const items = (a, cls) => `<ul class="dr-ul${cls ? ' ' + cls : ''}">${a.map(x => `<li>${e(x)}</li>`).join('')}</ul>`;
  const head = (ico, title, extra) => `<div class="dr-shd">${svg(ICO[ico])}<span class="dr-stitle">${title}</span>${extra || ''}</div>`;

  /* ---------- audio ---------- */
  function stopDailyAudio() {
    const p = window.REPORT && REPORT.players && REPORT.players.daily;
    if (p) { try { p.el.pause(); } catch (x) {} delete REPORT.players.daily; }
  }
  window.stopDailyAudio = stopDailyAudio;
  async function loadAudio(r) {
    if (DAILY.blobs[r.date]) return DAILY.blobs[r.date];
    if (!DAILY.loading[r.date]) DAILY.loading[r.date] = (async () => {
      const res = await fetch(r.audio.file, { cache: 'force-cache' });
      if (!res.ok) throw new Error('audio ' + res.status);
      const buf = await res.arrayBuffer();
      const k = await crypto.subtle.importKey('raw', S.key, 'AES-GCM', false, ['decrypt']);
      const mp3 = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(buf, 0, 12) }, k, new Uint8Array(buf, 12));
      return (DAILY.blobs[r.date] = URL.createObjectURL(new Blob([mp3], { type: 'audio/mpeg' })));
    })().finally(() => { delete DAILY.loading[r.date]; });
    return DAILY.loading[r.date];
  }
  function playerAudio(r) {
    const a = r.audio || {};
    const dur = a.duration_s || 0;
    const label = dur && typeof fmtTime === 'function' ? fmtTime(dur) : '';
    return { title: 'Daily briefing', file: DAILY.blobs[r.date] || '', label, duration_s: dur, script: a.script || [], timing: 'cues' };
  }
  function playerHtml(r) {
    if (typeof rpPlayer !== 'function') return '';
    if (!r.audio || !(r.audio.script || []).length) return `<div class="dr-player">${rpPlayer('daily', { title: 'Daily briefing', unavailable: true, script: [] })}</div>`;
    let h = rpPlayer('daily', playerAudio(r));
    if (!DAILY.blobs[r.date]) h = h.replace(' src=""', '');
    return `<div class="dr-player">${h}</div>`;
  }
  function bindDailyPlayer(main, r) {
    const root = main.querySelector('.rp-player[data-audio="daily"]');
    if (!root || !r.audio || root.classList.contains('rp-player-off') || typeof bindPlayer !== 'function') return;
    const audio = playerAudio(r);
    bindPlayer(root, audio);
    if (audio.file) return;
    const btn = root.querySelector('.rp-play'); btn.disabled = true; root.classList.add('dr-loading');
    loadAudio(r).then(url => {
      if (!root.isConnected) return;
      audio.file = url; root.querySelector('audio').src = url;
      btn.disabled = false; root.classList.remove('dr-loading');
    }).catch(err => {
      console.warn('daily audio', err);
      root.classList.remove('dr-loading'); root.classList.add('rp-player-off');
      const t = root.querySelector('.rp-total'); if (t) t.textContent = 'Audio unavailable';
    });
  }

  /* ---------- day view (v79: filled cards, Automation-style icon badges, grey uppercase labels) ---------- */
  const badge = (ico, color, cls) => `<span class="dr-badge${cls ? ' ' + cls : ''}" style="background:${color}">${svg(ICO[ico] || ico)}</span>`;
  const cardHd = (ico, color, title, right, cls) => `<div class="dr-chd">${badge(ico, color, cls)}<span class="dr-ctitle">${title}</span>${right ? `<span class="dr-cright">${right}</span>` : ''}</div>`;
  const lab = (t, note) => `<div class="dr-lab"><span>${t}</span>${note ? `<span class="dr-labnote">${note}</span>` : ''}</div>`;
  function overview(r) {
    const h = dayHours(r), bots = (r.team || []).filter(t => t && t.bot).length, nr = L(r.requested).length;
    const chips = [bots ? `<span class="dr-chip">${bots} bot${bots > 1 ? 's' : ''}</span>` : '',
      nr ? `<span class="dr-chip">${nr} request${nr > 1 ? 's' : ''}</span>` : '',
      r.sample ? '<span class="dr-chip">Sample</span>' : ''].join('');
    return `<section class="dr-card">
      ${cardHd('overview', 'var(--acc)', 'Overview', h ? `${h.est ? 'est. ' : ''}${hrs(h.v)} h` : '')}
      <p class="dr-sum">${e(r.summary || 'No activity recorded')}</p>
      ${chips ? `<div class="dr-chips">${chips}</div>` : ''}
    </section>`;
  }
  /* v125: blockers / open questions moved out of the glow card into their own sections (News "Top stories" style headers) */
  const secHd = (t, note) => `<div class="rp-sec dr-sec"><b>${t}</b>${note ? `<span class="dr-labnote">${note}</span>` : ''}</div>`;
  function issues(r) {
    const b = L(r.blockers), q = L(r.open_questions);
    const card = (arr, sec, ico, color) => `<section class="dr-card dr-issues">${arr.map(x =>
      itemRow(r.date, sec, x, ico, color)).join('')}</section>`;
    return (b.length ? `<div class="dr-secblock">${secHd(b.length > 1 ? `Blockers · ${b.length}` : 'Blocker')}${card(b, 'blockers', 'blocker', 'var(--red)')}</div>` : '') +
      (q.length ? `<div class="dr-secblock">${secHd(`Open question${q.length > 1 ? 's' : ''} for you`)}${card(q, 'open_questions', 'question', 'var(--amb)')}</div>` : '');
  }
  function suggestions(r) {
    const s = r.suggestions || {}, im = L(s.improvements), idd = L(s.ideas);
    if (!im.length && !idd.length) return '';
    return `<div class="dr-secblock">${secHd('Improvements &amp; Suggestions')}<section class="dr-card">
      ${im.length ? `<div class="dr-sub">Improvements</div>${im.map(x => itemRow(r.date, 'improvements', x)).join('')}` : ''}
      ${idd.length ? `<div class="dr-sub">New ideas</div>${idd.map(x => itemRow(r.date, 'ideas', x)).join('')}` : ''}
    </section></div>`;
  }
  function team(r) {
    const t = (r.team || []).filter(x => x && x.bot);
    if (!t.length) return '';
    return `<div class="dr-plain">` + secHd('Team') + t.map(x => {
      const st = botStyle(x.bot), done = L(x.done);
      return `<section class="dr-card">
        ${cardHd(st.g, st.c, e(x.bot), typeof x.hours === 'number' ? `${hrs(x.hours)} h` : '', 'bot')}
        ${done.length ? items(done, 'dr-done') : ''}
      </section>`;
    }).join('') + `</div>`;
  }
  function requests(r) {
    const q = L(r.requested);
    if (!q.length) return '';
    return `<div class="dr-plain">` + secHd('My Requests', 'Not in audio') + `<section class="dr-card">
      <ol class="dr-ol">${q.map(x => `<li>${e(x)}</li>`).join('')}</ol>
    </section></div>`;
  }

  window.DR = { e, svg, ICO, botStyle, badge, cardHd, lab };   // shared with summary.js
  const isSum = () => DAILY.view === 'summary';

  /* ---------- archive ---------- */
  function archive(reps) {
    const months = [];
    for (const r of reps) { const k = r.date.slice(0, 7); let g = months[months.length - 1]; if (!g || g.k !== k) months.push(g = { k, items: [] }); g.items.push(r); }
    return `<div class="rp-sec"><b>Archive</b></div>` + months.map(g => {
      const [y, m] = g.k.split('-').map(Number);
      const tot = g.items.reduce((s, r) => { const h = dayHours(r); return s + (h ? h.v : 0); }, 0);
      return `<div class="dr-amon"><span>${MON[m - 1]} ${y}</span><span class="dr-amonmeta">${g.items.length} day${g.items.length > 1 ? 's' : ''}${tot ? ` · ${hrs(tot)} h` : ''}</span></div>` +
        g.items.map(r => {
          const p = dparts(r.date), h = dayHours(r);
          return `<button type="button" class="rp-wk dr-arow${r.date === DAILY.date ? ' cur' : ''}" data-date="${e(r.date)}">
            <div><b>${DOW[p.dow]}, ${MON[p.m - 1].slice(0, 3)} ${p.dd}</b><span class="dr-asum">${e(r.summary || 'No activity recorded')}</span></div>
            <div class="dr-aright">${h ? `<span class="dr-hrs">${h.est ? 'est. ' : ''}${hrs(h.v)} h</span>` : ''}${r.audio ? svg(ICO.audio, 'dr-ico dr-aud') : ''}</div>
          </button>`;
        }).join('');
    }).join('');
  }

  window.renderDaily = function () {
    const main = document.getElementById('main');
    if (!main) return;
    setDailyChrome(); setDailyTitle();
    if (isSum()) { stopDailyAudio(); if (window.renderUsageSummary) renderUsageSummary(main); return; }
    const reps = reports();
    if (!reps.length) {
      main.innerHTML = `<div class="dr-empty"><div class="dr-empty-t">No reports yet</div><p>Each evening's team report will appear here: an audio briefing, what each bot did, blockers, open questions, suggestions and your requests.</p></div>`;
      return;
    }
    if (DAILY.archive) { stopDailyAudio(); main.innerHTML = `<div class="dr-wrap">${archive(reps)}</div>`; return; }
    const r = reps[cur(reps)];
    main.innerHTML = `<div class="dr-wrap"><div class="glowbot glow-indigo">${playerHtml(r)}${overview(r)}</div>${flagBar(r)}${issues(r)}${suggestions(r)}${team(r)}${requests(r)}</div>`;
    bindDailyPlayer(main, r);
    applyAllRows();
    scheduleSync();
    if (window.syncPCard) syncPCard();   // v123: date row + briefing + Overview = one slate glow card
  };
  window.setDailyTitle = function () {
    const reps = reports(), i = cur(reps), prev = document.getElementById('prev'), next = document.getElementById('next');
    const t = document.getElementById('title');
    if (isSum()) { if (t) t.textContent = ''; if (prev) prev.disabled = true; if (next) next.disabled = true; return; }
    if (t) t.textContent = reps.length ? longDate(reps[i].date) : '';
    if (prev) prev.disabled = !reps.length || DAILY.archive || i >= reps.length - 1;   // ‹ = older
    if (next) next.disabled = !reps.length || DAILY.archive || i <= 0;                  // › = newer
  };
  window.moveDaily = function (dir) {
    if (DAILY.archive || isSum()) return;
    const reps = reports(), n = cur(reps) - dir;
    if (n < 0 || n >= reps.length) return;
    stopDailyAudio(); DAILY.date = reps[n].date; renderDaily(); htScrollTo(0, 0);
  };
  window.handleDailyClick = function (ev) {
    if (isSum()) { if (window.handleSummaryClick) handleSummaryClick(ev); return; }
    const btn = ev.target.closest('.dr-donebtn, .dr-ignbtn, .dr-flagbtn');
    if (btn) {
      ev.preventDefault(); ev.stopPropagation();
      toggleMark(btn.dataset.id, btn.dataset.field);
      return;
    }
    const chip = ev.target.closest('.dr-fchip');
    if (chip) {
      ev.preventDefault();
      DAILY.flaggedOnly = !DAILY.flaggedOnly;
      try { localStorage.setItem('ht_daily_flagged', DAILY.flaggedOnly ? '1' : '0'); } catch (x) {}
      applyFilterDom();
      return;
    }
    const row = ev.target.closest('.dr-arow');
    if (row) { stopDailyAudio(); DAILY.date = row.dataset.date; DAILY.archive = false; renderDaily(); htScrollTo(0, 0); }
  };
  window.setDailyChrome = function () {
    const app = document.getElementById('app'), on = (typeof S !== 'undefined' && S.mode === 'daily');
    const sum = isSum(), sd = sum && window.SUMMARY && SUMMARY.daily;
    if (app) { app.classList.toggle('mode-daily', on); app.classList.toggle('dr-arch', on && !sum && DAILY.archive); app.classList.toggle('dr-summ', on && sum); }
    const h = document.getElementById('dailyhead');
    if (h) h.classList.toggle('hidden', !on || !sd); // v87: no page title under the switch; header only for the Daily time back view
    const ht = document.getElementById('dailytitle');
    if (ht) ht.textContent = sum ? (sd ? 'Daily time' : 'Summary') : 'Team Daily Reports';
    const bk = document.getElementById('dailyback');
    if (bk) {
      bk.classList.toggle('hidden', !sd);
      if (!bk.dataset.bound) { bk.dataset.bound = '1'; bk.addEventListener('click', () => { if (window.SUMMARY) SUMMARY.daily = false; renderDaily(); htScrollTo(0, 0); }); }
    }
    const vs = document.getElementById('rviewseg');
    if (vs) {
      vs.querySelectorAll('button[data-rview]').forEach(b => { const o = b.dataset.rview === DAILY.view; b.classList.toggle('on', o); b.setAttribute('aria-selected', o ? 'true' : 'false'); });
      if (!vs.dataset.bound) {
        vs.dataset.bound = '1';
        vs.addEventListener('click', ev => {
          const b = ev.target.closest('button[data-rview]'); if (!b || S.mode !== 'daily' || b.dataset.rview === DAILY.view) return;
          stopDailyAudio(); DAILY.view = b.dataset.rview; localStorage.setItem('ht_rview', DAILY.view);
          if (window.SUMMARY) SUMMARY.daily = false; DAILY.archive = false; renderDaily(); htScrollTo(0, 0);
        });
      }
    }
    const a = document.getElementById('dailyarchive');
    if (a) {
      a.classList.toggle('on', DAILY.archive);
      if (!a.dataset.bound) {
        a.dataset.bound = '1';
        a.addEventListener('click', () => { if (S.mode !== 'daily') return; DAILY.archive = !DAILY.archive; renderDaily(); htScrollTo(0, 0); });
      }
    }
    if (typeof placeArchive === 'function') placeArchive();   // v143: the Archive pill moves onto the date row when you switch Summary -> Team Daily Reports (it only moved on a tab change before)
    const sub = document.getElementById('dailysub');
    if (sub) sub.textContent = ''; // v85: no subtitle under the page titles
  };
})();
