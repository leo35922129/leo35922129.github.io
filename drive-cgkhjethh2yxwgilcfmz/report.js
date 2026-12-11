'use strict';

const PLAY_ICO = '<svg viewBox="0 0 24 24"><path d="M8 5.2v13.6l11-6.8z"/></svg>';
const PAUSE_ICO = '<svg viewBox="0 0 24 24"><path d="M6.5 5h4v14h-4zm7 0h4v14h-4z"/></svg>';
const CHEV_ICO = '<svg viewBox="0 0 24 24"><path d="M6.4 9.2 12 14.8l5.6-5.6 1.4 1.4L12 17.6 5 10.6z"/></svg>';
const CAL_ICO = '<svg viewBox="0 0 24 24"><path d="M8 3.2h1.8v1.6H8zm6.2 0H16v1.6h-1.8zM5.2 5.6h1.8V4.8h1.8v.8h6.2V4.8H17v.8h1.8A1.6 1.6 0 0 1 20.4 7.2v11.6a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V7.2A1.6 1.6 0 0 1 5.2 5.6zm0 5.2V18.8h13.6V10.8z"/></svg>';
const CLOCK_ICO = '<svg viewBox="0 0 24 24"><path d="M12 3.2A8.8 8.8 0 1 1 3.2 12 8.8 8.8 0 0 1 12 3.2zm0 1.8A7 7 0 1 0 19 12a7 7 0 0 0-7-7zm.8 3.2v4.15l3.1 1.85-.9 1.5L11 12.4V8.2z"/></svg>';
const RATES = [1, 1.5, 2];

const REPORT = {
  weeks: [],
  groups: [],
  idx: 0,
  gidx: 0,
  week: null,
  archive: false,
  side: (['cio', 'chatgpt'].includes(localStorage.getItem('ht_news_src')) ? localStorage.getItem('ht_news_src') : 'cio'),
  pos: {},
  ready: false,
  error: null,
  players: {},
  open: { summary: false, deep: false }
};

function fmtTime(s) {
  s = Math.max(0, s | 0);
  return (s / 60 | 0) + ':' + String(s % 60).padStart(2, '0');
}

function wordCount(t) {
  return (String(t || '').trim().match(/\S+/g) || []).length;
}

function splitScript(text) {
  const joined = String(text || '').split(/\n+/).map(s => s.trim()).filter(Boolean).join(' ');
  if (!joined) return [];
  return joined.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
}

function estimateCues(lines, duration) {
  const words = lines.map(wordCount);
  const total = words.reduce((a, b) => a + b, 0) || 1;
  const dur = duration > 0 ? duration : 0;
  let t = 0;
  return lines.map((text, i) => {
    const start = t;
    const end = dur ? (i === lines.length - 1 ? dur : t + dur * words[i] / total) : 0;
    t = end;
    return { t: text, start, end, words: words[i] };
  });
}

function applyOfficialCues(lines, cues, duration) {
  const n = Math.max(lines.length, (cues || []).length);
  const out = [];
  for (let i = 0; i < n; i++) {
    const c = (cues && cues[i]) || {};
    const t = (c.t != null && String(c.t).trim()) ? String(c.t).trim() : (lines[i] || '');
    if (!t) continue;
    const start = (c.start != null && isFinite(+c.start)) ? +c.start : null;
    const end = (c.end != null && isFinite(+c.end)) ? +c.end : null;
    out.push({ t, start, end, words: wordCount(t) });
  }
  for (let i = 0; i < out.length; i++) {
    if (out[i].start == null) out[i].start = i === 0 ? 0 : (out[i - 1].end != null ? out[i - 1].end : 0);
  }
  for (let i = 0; i < out.length; i++) {
    if (out[i].end == null) {
      out[i].end = (i < out.length - 1 && out[i + 1].start != null)
        ? out[i + 1].start
        : (duration || out[i].start);
    }
  }
  return out;
}

function buildAudio(kind, folder, report, scriptText, cueList) {
  const defaults = kind === 'summary'
    ? { file: 'summary.mp3', title: '3-min summary' }
    : { file: 'deep-dive.mp3', title: '10-min deep dive' };
  const a = (report.audio && report.audio[kind]) || {};
  if (a.unavailable) {
    const lines = splitScript(scriptText);
    return {
      unavailable: true,
      file: '',
      duration_s: 0,
      label: 'Audio coming',
      title: a.title || defaults.title,
      timing: 'none',
      script: estimateCues(lines, 0)
    };
  }
  const file = 'report/' + folder + '/' + (a.file || defaults.file);
  const lines = splitScript(scriptText);
  let official = Array.isArray(cueList) && cueList.length > 0;
  if (official && cueList.length !== lines.length) {
    console.warn('report cues: ' + kind + ' cue count (' + cueList.length + ') != script lines (' + lines.length + '); falling back to word-count timing');
    official = false;
  }
  const duration = (a.duration_s != null && isFinite(+a.duration_s)) ? +a.duration_s : 0;
  const script = official ? applyOfficialCues(lines, cueList, duration) : estimateCues(lines, duration);
  const label = a.label || (duration ? fmtTime(duration) : '–');
  return {
    file,
    duration_s: duration,
    label,
    title: a.title || defaults.title,
    timing: official ? 'cues' : 'word-count',
    script
  };
}

function pickCues(cuesFile, kind) {
  if (!cuesFile || typeof cuesFile !== 'object') return null;
  if (kind === 'summary') return cuesFile.summary || cuesFile['summary.mp3'] || null;
  return cuesFile.deep || cuesFile['deep-dive'] || cuesFile['deep-dive.mp3'] || cuesFile.deep_dive || null;
}

async function fetchText(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(url + ' ' + r.status);
  return r.text();
}

async function fetchJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(url + ' ' + r.status);
  return r.json();
}

async function loadWeekEntry(entry) {
  const folder = entry.folder || entry.date;
  const base = 'report/' + folder + '/';
  const [report, content, summaryTxt, deepTxt, cues] = await Promise.all([
    fetchJSON(base + 'report.json'),
    fetchJSON(base + 'content.json'),
    fetchText(base + 'summary.txt').catch(() => ''),
    fetchText(base + 'deep-dive.txt').catch(() => ''),
    fetchJSON(base + 'cues.json').catch(() => null)
  ]);
  const audioMeta = report.audio || {};
  return {
    date: report.date || entry.date,
    window: report.window || entry.window || '',
    title: report.title || entry.title || '',
    source: report.source || entry.source || 'cio',
    source_label: report.source_label || entry.source_label || '',
    group: entry.group || report.group || report.date || entry.date,
    group_window: entry.group_window || report.group_window || report.window || entry.window || '',
    folder,
    lead: report.lead || '',
    src: report.src || {},
    headlines: content.headlines || [],
    watch: content.watch || [],
    robotaxi_table: content.robotaxi_table || { columns: [], rows: [] },
    adas_table: content.adas_table || { columns: [], rows: [] },
    deep: content.deep || [],
    before: content.before || [],
    analysis: content.analysis || [],
    tags_proposed: !!(content.tags_proposed || report.tags_proposed),
    audio: {
      summary: buildAudio('summary', folder, report, summaryTxt, pickCues(cues, 'summary') || (audioMeta.summary && audioMeta.summary.cues) || null),
      deep: buildAudio('deep', folder, report, deepTxt, pickCues(cues, 'deep') || (audioMeta.deep && audioMeta.deep.cues) || null)
    }
  };
}

function rpChips(ids, src) {
  const bits = [];
  for (const id of ids || []) {
    const rec = src && src[id];
    if (!rec) continue;
    const [label, url] = rec;
    bits.push(`<a class="rp-src" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`);
  }
  return bits.length ? `<div class="rp-srcs">${bits.join('')}</div>` : '';
}

function rpTags(tags) {
  if (!tags || !tags.length) return '';
  return `<div class="rp-tags">${tags.map(t => {
    const cls = t.toLowerCase() === 'tesla' ? 'rp-tag tesla' : 'rp-tag';
    return `<span class="${cls}">${esc(t)}</span>`;
  }).join('')}</div>`;
}

function rpCell(cell, src) {
  if (cell && typeof cell === 'object') {
    return esc(cell.t || '') + rpChips(cell.s, src).replace('class="rp-srcs"', 'class="rp-srcs" style="margin-top:6px"');
  }
  return esc(String(cell ?? ''));
}

function isTeslaRow(row) {
  const first = row && row[0];
  if (first && typeof first === 'object' && first.operator_id != null && String(first.operator_id).trim() !== '') {
    return String(first.operator_id).toLowerCase() === 'tesla';
  }
  const text = first && typeof first === 'object' ? first.t : first;
  return String(text || '').toLowerCase().startsWith('tesla');
}

function rpStacked(table, src) {
  const cols = table.columns || [];
  return (table.rows || []).map(row => {
    const tesla = isTeslaRow(row) ? ' tesla' : '';
    const name = row[0] && typeof row[0] === 'object' ? row[0].t : row[0];
    const kvs = cols.slice(1).map((col, i) =>
      `<div class="rp-kv"><div class="k">${esc(col)}</div><div class="v">${rpCell(row[i + 1], src)}</div></div>`
    ).join('');
    return `<article class="rp-op${tesla}"><div class="oname">${esc(name)}</div><div class="kvs">${kvs}</div></article>`;
  }).join('');
}

function rpTable(table, src) {
  const cols = table.columns || [];
  const thead = '<tr>' + cols.map(c => `<th>${esc(c)}</th>`).join('') + '</tr>';
  const body = (table.rows || []).map(row => {
    const tesla = isTeslaRow(row) ? ' class="tesla"' : '';
    return `<tr${tesla}>${row.map(c => `<td>${rpCell(c, src)}</td>`).join('')}</tr>`;
  }).join('');
  return `<div class="rp-tw"><table><thead>${thead}</thead><tbody>${body}</tbody></table></div><p class="rp-hint">Swipe to see more columns</p>`;
}

function hasTable(table) {
  return !!(table && (table.columns || []).length && (table.rows || []).length);
}

function rpCompare(id, title, table, src) {
  return `<div class="rp-sechead">
    <div class="rp-sec"><b>${esc(title)}</b></div>
    <div class="rp-seg" data-rpseg="${esc(id)}" role="tablist">
      <button type="button" class="on" data-view="cards">Cards</button>
      <button type="button" data-view="table">Table</button>
    </div>
  </div>
  <div id="${esc(id)}">
    <div data-view="cards">${rpStacked(table, src)}</div>
    <div data-view="table" class="hidden">${rpTable(table, src)}</div>
  </div>`;
}

function rpPlayer(kind, audio) {
  const lines = (audio.script || []).map((c, i) =>
    `<div class="rp-line" data-i="${i}" data-start="${c.start || 0}">${esc(c.t)}</div>`
  ).join('');
  const open = REPORT.open[kind] ? ' open' : '';
  if (audio && audio.unavailable) {
    return `<article class="rp-player rp-player-off${open}" data-audio="${esc(kind)}">
    <div class="rp-row">
      <button type="button" class="rp-play" disabled aria-label="Audio coming">${PLAY_ICO}</button>
      <div class="rp-mid">
        <div class="rp-name">${esc(audio.title)}</div>
        <div class="rp-bar" aria-hidden="true">
          <div class="rp-track"><div class="rp-fill"></div></div>
        </div>
        <div class="rp-times">
          <span class="rp-elapsed">0:00</span>
          <button type="button" class="rp-speed" disabled>1x</button>
          <span class="rp-total">Audio coming</span>
        </div>
      </div>
      <button type="button" class="rp-chev" aria-label="Show script" aria-expanded="${REPORT.open[kind] ? 'true' : 'false'}">${CHEV_ICO}</button>
    </div>
    <div class="rp-script">${lines}</div>
  </article>`;
  }
  return `<article class="rp-player${open}" data-audio="${esc(kind)}">
    <audio preload="metadata" src="${esc(audio.file)}"></audio>
    <div class="rp-row">
      <button type="button" class="rp-play" aria-label="Play">${PLAY_ICO}</button>
      <div class="rp-mid">
        <div class="rp-name">${esc(audio.title)}</div>
        <div class="rp-bar" role="slider" aria-label="Seek" aria-valuemin="0" aria-valuemax="${audio.duration_s}">
          <div class="rp-track"><div class="rp-fill"></div></div>
        </div>
        <div class="rp-times">
          <span class="rp-elapsed">0:00</span>
          <button type="button" class="rp-speed" data-rate="1">1x</button>
          <span class="rp-total">${esc(audio.label)}</span>
        </div>
      </div>
      <button type="button" class="rp-chev" aria-label="Show script" aria-expanded="${REPORT.open[kind] ? 'true' : 'false'}">${CHEV_ICO}</button>
    </div>
    <div class="rp-script">${lines}</div>
  </article>`;
}

function sourceDisplayName(source) {
  if (source === 'cio') return 'Grok';
  if (source === 'chatgpt') return 'ChatGPT';
  return source || '';
}

function visibleSourceLabel(w) {
  if (!w) return '';
  const raw = w.source_label || '';
  if (w.source === 'cio') return raw ? raw.replace(/\bCIO\b/g, 'Grok') : 'Grok';
  return raw || sourceDisplayName(w.source);
}

function defaultWeek(g) {
  if (!g || !g.weeks || !g.weeks.length) return null;
  return g.weeks.find(w => w.source === 'cio') || g.weeks[0];
}

function selectGroup(i, source) {
  if (i < 0 || i >= (REPORT.groups || []).length) return;
  REPORT.gidx = i;
  const g = REPORT.groups[i];
  REPORT.week = (source && g.weeks.find(w => w.source === source)) || defaultWeek(g);
  REPORT.idx = Math.max(0, REPORT.weeks.indexOf(REPORT.week));
}

/* v85: News has a Grok | ChatGPT switch. Each side keeps its own week list, position, archive and players. */
function buildSideGroups() {
  const side = REPORT.side;
  const list = (REPORT.weeks || []).filter(w => (w.source || 'cio') === side)
    .slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  REPORT.groups = list.map(w => ({ id: w.date, weeks: [w], group_window: w.window || '' }));
  const n = REPORT.groups.length;
  const want = REPORT.pos[side];
  REPORT.gidx = (want != null && want >= 0 && want < n) ? want : Math.max(0, n - 1);
  REPORT.week = null;
  if (n) selectGroup(REPORT.gidx);
}
function setNewsSide(side) {
  if (!['cio', 'chatgpt'].includes(side)) return;
  if (side === REPORT.side) { if (REPORT.archive) { REPORT.archive = false; renderReport(); } return; }
  stopReportAudio();
  REPORT.pos[REPORT.side] = REPORT.gidx;
  REPORT.side = side;
  localStorage.setItem('ht_news_src', side);
  REPORT.archive = false;
  REPORT.open = { summary: false, deep: false };
  buildSideGroups();
  renderReport();
  htScrollTo(0, 0);
}
window.setNewsSide = setNewsSide;

function weekOf() {
  if (!(REPORT.groups || []).length) return null;
  if (REPORT.week) return REPORT.week;
  const g = (REPORT.groups || [])[REPORT.gidx];
  return defaultWeek(g) || REPORT.weeks[REPORT.idx] || REPORT.weeks[0];
}

function syncReportChrome() {
  const origin = document.getElementById('rptorigin');
  const row = document.getElementById('rptsrcrow');
  const w = weekOf();
  const onNews = typeof S !== 'undefined' && S.mode === 'report';
  if (origin) {
    const showLabel = false; // v85: the Grok | ChatGPT switch names the source
    origin.textContent = showLabel ? w.source_label : '';
    origin.hidden = !showLabel;
    origin.classList.toggle('hidden', !showLabel);
  }
  const g = (REPORT.groups || [])[REPORT.gidx];
  const multi = false; // v85: replaced by the full-width Grok | ChatGPT switch
  if (row) {
    row.hidden = !multi;
    row.classList.toggle('hidden', !multi);
    if (multi) {
      row.querySelectorAll('button[data-source]').forEach(b => {
        const present = g.weeks.some(x => x.source === b.dataset.source);
        b.hidden = !present;
        b.classList.toggle('on', !!(w && w.source === b.dataset.source));
      });
    }
  }
}

function switchReportSource(source) {
  const g = (REPORT.groups || [])[REPORT.gidx];
  if (!g || !g.weeks.some(w => w.source === source)) return;
  if (REPORT.week && REPORT.week.source === source) return;
  stopReportAudio();
  REPORT.open = { summary: false, deep: false };
  selectGroup(REPORT.gidx, source);
  renderReport();
}
window.switchReportSource = switchReportSource;
window.syncReportChrome = syncReportChrome;
window.weekOf = weekOf;

function renderReportArchive() {
  setModeClass();
  setTitle();
  const main = $('#main');
  const items = (REPORT.groups || []).map((g, i) => {
    const latest = i === REPORT.groups.length - 1;
    const window = g.group_window || (g.weeks[0] && (g.weeks[0].group_window || g.weeks[0].window)) || '';
    const bySrc = (s) => g.weeks.find(w => w.source === s);
    const ordered = [bySrc('cio'), bySrc('chatgpt')].filter(Boolean);
    const rest = g.weeks.filter(w => !ordered.includes(w));
    const sources = ordered.concat(rest);
    const sub = ((sources[0] && sources[0].title) || '') + (latest ? ' · latest' : '');
    const chips = sources.length > 1
      ? `<div class="rp-seg" data-archive-src="${i}" role="group" aria-label="Choose source">
          ${sources.map(w =>
            `<button type="button" data-source="${esc(w.source)}">${esc(sourceDisplayName(w.source))}</button>`
          ).join('')}
        </div>`
      : '';
    return `<div class="rp-wk" role="button" tabindex="0" data-group="${i}">
      <div><b>${esc(window)}</b><span>${esc(sub)}</span></div>
      ${chips}
    </div>`;
  }).join('');
  main.innerHTML = `<div class="rp-sec"><b>${esc(sourceDisplayName(REPORT.side))} archive</b></div>${items || `<div class="rp-empty">No ${esc(sourceDisplayName(REPORT.side))} reports yet.</div>`}`;
}

function renderReportBody(w) {
  const src = w.src || {};
  const heads = (w.headlines || []).map((h, i) => {
    const num = String(i + 1).padStart(2, '0');
    return `<article class="rp-hcard">
      <div class="hd"><div class="num">${num}</div><h2>${esc(h.h)}</h2></div>
      ${rpTags(h.tags)}
      <p class="body">${esc(h.t)}</p>
      <div class="rp-why"><span class="lab">Why it matters.</span> ${esc(h.why)}</div>
      ${rpChips(h.s, src)}
    </article>`;
  }).join('');

  const watch = (w.watch || []).map(it =>
    `<article class="rp-witem"><div class="rp-lico" aria-hidden="true">${CAL_ICO}</div><div>
      <div class="t">${esc(it.t)}</div>${rpTags(it.tags)}${rpChips(it.s, src)}
    </div></article>`
  ).join('');

  const before = (w.before || []).map(it =>
    `<article class="rp-bitem"><div class="rp-lico" aria-hidden="true">${CLOCK_ICO}</div><div>
      <div class="t">${esc(it.t)}</div>${rpTags(it.tags)}${rpChips(it.s, src)}
    </div></article>`
  ).join('');

  const deep = (w.deep || []).map((th, i) => {
    const items = (th.items || []).map(it =>
      `<div class="rp-ditem">${esc(it.t)}${rpChips(it.s, src)}</div>`
    ).join('');
    const open = i === 0 ? ' open' : '';
    return `<section class="rp-dbox${open}">
      <button type="button" class="rp-dtog" aria-expanded="${i === 0 ? 'true' : 'false'}">
        <span class="ml">${esc(th.h)}</span>
        <span class="chev">${CHEV_ICO}</span>
      </button>
      <div class="rp-dbody">${rpTags(th.tags)}${items}</div>
    </section>`;
  }).join('');

  const analysis = (w.analysis || []).map((p, i) =>
    `<div class="rp-apara"><div class="rp-anum">${i + 1}</div><p>${esc(typeof p === 'string' ? p : (p.t || ''))}</p></div>`
  ).join('');

  const sources = Object.values(src).map(([label, url]) =>
    `<a class="rp-src" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`
  ).join('');

  return `
    <div class="glowbot glow-umber">
    ${rpPlayer('summary', w.audio.summary)}
    ${rpPlayer('deep', w.audio.deep)}
    <article class="rp-lead">${esc(w.lead)}</article>
    </div>
    <div class="rp-sec"><b>Top stories</b></div>
    ${heads}
    ${hasTable(w.robotaxi_table) ? rpCompare('rp-robotaxi', 'Robotaxi comparison', w.robotaxi_table, src) : ''}
    ${hasTable(w.adas_table) ? rpCompare('rp-adas', 'Consumer ADAS', w.adas_table, src) : ''}
    ${watch ? '<div class="rp-sec"><b>What to watch</b></div>' + watch : ''}
    ${deep ? '<div class="rp-sec"><b>Deep dive</b></div>' + deep : ''}
    ${before ? '<div class="rp-sec"><b>Just before this week</b></div>' + before : ''}
    ${analysis ? '<div class="rp-sec"><b>Analysis</b></div>' + analysis : ''}
    <div class="rp-sec"><b>Sources</b></div>
    <div class="rp-srclist">${sources}</div>
  `;
}

function cueAt(script, t) {
  if (!script || !script.length) return -1;
  for (let i = 0; i < script.length; i++) {
    if (t >= script[i].start && t < script[i].end) return i;
  }
  if (t >= script[script.length - 1].start) return script.length - 1;
  return 0;
}

function bindPlayer(root, audio) {
  const kind = root.dataset.audio;
  const el = root.querySelector('audio');
  const playBtn = root.querySelector('.rp-play');
  const fill = root.querySelector('.rp-fill');
  const elapsed = root.querySelector('.rp-elapsed');
  const totalEl = root.querySelector('.rp-total');
  const bar = root.querySelector('.rp-bar');
  const speedBtn = root.querySelector('.rp-speed');
  const chev = root.querySelector('.rp-chev');
  let dur = audio.duration_s || 0;
  let lastCue = -1;

  const prev = REPORT.players[kind];
  const same = prev && prev.audio && prev.audio.file === audio.file;
  const savedTime = same && prev.el ? prev.el.currentTime : 0;
  const savedRate = same && prev.el ? prev.el.playbackRate : 1;
  const wasPlaying = same && prev.el && !prev.el.paused && !prev.el.ended;

  function setIcon(playing) {
    playBtn.innerHTML = playing ? PAUSE_ICO : PLAY_ICO;
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  function retargetLines() {
    root.querySelectorAll('.rp-line').forEach((n, i) => {
      if (audio.script[i]) n.dataset.start = audio.script[i].start;
    });
  }

  function highlight(t) {
    const i = cueAt(audio.script, t);
    if (i === lastCue) return;
    lastCue = i;
    root.querySelectorAll('.rp-line').forEach((n, j) => {
      const on = j === i;
      n.classList.toggle('on', on);
      if (on && root.classList.contains('open')) {
        const box = root.querySelector('.rp-script');
        const top = n.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
          - box.clientHeight / 2 + n.offsetHeight / 2;
        box.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
      }
    });
  }

  function tick() {
    const t = el.currentTime || 0;
    const d = (el.duration && isFinite(el.duration) && el.duration > 0) ? el.duration : dur;
    elapsed.textContent = fmtTime(t);
    fill.style.width = (d ? (t / d * 100) : 0) + '%';
    highlight(t);
  }

  el.addEventListener('loadedmetadata', () => {
    if (el.duration && isFinite(el.duration) && el.duration > 0) {
      dur = el.duration;
      audio.duration_s = dur;
      totalEl.textContent = fmtTime(dur);
      if (audio.timing !== 'cues') {
        audio.script = estimateCues(audio.script.map(s => s.t), dur);
        retargetLines();
        lastCue = -1;
      }
      tick();
    }
  });
  el.addEventListener('timeupdate', tick);
  el.addEventListener('play', () => {
    document.querySelectorAll('.rp-player audio').forEach(a => { if (a !== el) a.pause(); });
    setIcon(true);
  });
  el.addEventListener('pause', () => setIcon(false));
  el.addEventListener('ended', () => { setIcon(false); tick(); });

  playBtn.addEventListener('click', () => { el.paused ? el.play() : el.pause(); });

  function seek(ev) {
    const r = bar.getBoundingClientRect();
    const x = (('touches' in ev && ev.touches[0]) ? ev.touches[0].clientX : ev.clientX) - r.left;
    const p = Math.min(1, Math.max(0, x / r.width));
    const d = (el.duration && isFinite(el.duration) && el.duration > 0) ? el.duration : dur;
    el.currentTime = p * d;
    tick();
  }
  let drag = false;
  bar.addEventListener('click', seek);
  bar.addEventListener('pointerdown', ev => { drag = true; seek(ev); bar.setPointerCapture(ev.pointerId); });
  bar.addEventListener('pointermove', ev => { if (drag) seek(ev); });
  bar.addEventListener('pointerup', () => { drag = false; });
  bar.addEventListener('pointercancel', () => { drag = false; });

  speedBtn.addEventListener('click', ev => {
    ev.stopPropagation();
    const cur = parseFloat(speedBtn.dataset.rate) || 1;
    const i = (RATES.indexOf(cur) + 1) % RATES.length;
    const rate = RATES[i];
    speedBtn.dataset.rate = String(rate);
    speedBtn.textContent = rate + 'x';
    el.playbackRate = rate;
  });

  chev.addEventListener('click', () => {
    const open = !root.classList.contains('open');
    root.classList.toggle('open', open);
    chev.setAttribute('aria-expanded', open ? 'true' : 'false');
    REPORT.open[kind] = open;
    if (open) highlight(el.currentTime || 0);
  });

  root.querySelectorAll('.rp-line').forEach(n => {
    n.addEventListener('click', () => {
      el.currentTime = parseFloat(n.dataset.start) || 0;
      tick();
      if (el.paused) el.play();
    });
  });

  if (savedRate && savedRate !== 1) {
    el.playbackRate = savedRate;
    speedBtn.dataset.rate = String(savedRate);
    speedBtn.textContent = savedRate + 'x';
  }
  if (savedTime) el.currentTime = savedTime;
  setIcon(false);
  tick();
  if (wasPlaying) el.play();

  REPORT.players[kind] = { el, tick, highlight, audio, root };
}

function bindReportClicks(main) {
  main.querySelectorAll('[data-rpseg]').forEach(seg => {
    const box = document.getElementById(seg.dataset.rpseg);
    if (!box) return;
    seg.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      box.querySelectorAll('[data-view]').forEach(v => v.classList.toggle('hidden', v.dataset.view !== b.dataset.view));
    }));
  });
  main.querySelectorAll('.rp-dtog').forEach(btn => {
    btn.addEventListener('click', () => {
      const box = btn.closest('.rp-dbox');
      const open = !box.classList.contains('open');
      box.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  });
  main.querySelectorAll('.rp-wk').forEach(b => {
    const open = ev => {
      if (ev.target.closest('[data-archive-src]')) return;
      const i = +b.dataset.group;
      REPORT.archive = false;
      stopReportAudio();
      REPORT.open = { summary: false, deep: false };
      selectGroup(i);
      renderReport();
    };
    b.addEventListener('click', open);
    b.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(ev); }
    });
  });
  main.querySelectorAll('[data-archive-src] button[data-source]').forEach(btn => {
    btn.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      const i = +btn.closest('[data-archive-src]').dataset.archiveSrc;
      REPORT.archive = false;
      stopReportAudio();
      REPORT.open = { summary: false, deep: false };
      selectGroup(i, btn.dataset.source);
      renderReport();
    });
  });
}

function stopReportAudio() {
  Object.values(REPORT.players).forEach(p => {
    try { p.el.pause(); } catch (e) {}
  });
  REPORT.players = {};
}

function moveReport(dir) {
  if (REPORT.archive) return;
  const n = REPORT.gidx + dir;
  if (n < 0 || n >= (REPORT.groups || []).length) return;
  stopReportAudio();
  REPORT.open = { summary: false, deep: false };
  selectGroup(n);
  renderReport();
}

function renderReport() {
  if (REPORT.ready || REPORT.error) refreshReportData(false);   // v175: throttled; re-renders itself if the index changed
  setModeClass();
  setTitle();
  const main = $('#main');
  const note = document.getElementById('effnote');
  if (note) { note.hidden = true; note.textContent = ''; }
  if (!REPORT.ready) {
    main.innerHTML = `<div class="rp-empty">${REPORT.error ? 'Could not load this week’s report.' : 'Loading report…'}</div>`;
    return;
  }
  if (REPORT.archive) {
    renderReportArchive();
    bindReportClicks(main);
    syncReportChrome();
    return;
  }
  const w = weekOf();
  if (!w) {
    main.innerHTML = `<div class="rp-empty">No ${esc(sourceDisplayName(REPORT.side))} report for this week yet.</div>`;
    syncReportChrome();
    return;
  }
  main.innerHTML = renderReportBody(w);
  bindMaybePlayer(main.querySelector('.rp-player[data-audio="summary"]'), w.audio && w.audio.summary);
  bindMaybePlayer(main.querySelector('.rp-player[data-audio="deep"]'), w.audio && w.audio.deep);
  bindReportClicks(main);
  syncReportChrome();
  if (window.syncPCard) syncPCard();   // v123: date row + players + summary = one umber glow card
}

window.renderReport = renderReport;

async function seekReport(kind, t) {
  const p = REPORT.players[kind];
  if (!p) return 0;
  const el = p.el;
  if (el.readyState < 1) {
    await new Promise(res => el.addEventListener('loadedmetadata', res, { once: true }));
  }
  try { await el.play(); el.pause(); } catch (e) {}
  el.currentTime = t;
  await new Promise(res => {
    const done = () => { el.removeEventListener('seeked', done); res(); };
    el.addEventListener('seeked', done);
    setTimeout(done, 1200);
  });
  p.tick();
  return el.currentTime;
}
window.seekReport = seekReport;
window.moveReport = moveReport;
window.stopReportAudio = stopReportAudio;
window.REPORT = REPORT;

/* v175: the weeks index is re-read whenever the app comes back to the foreground, when the News tab is opened and
   every few minutes while it stays open, because an iPhone home-screen app is suspended and resumed with its JS state
   intact (no page load), so a list fetched once at launch kept showing old weeks. Only new or changed entries are
   downloaded, existing week objects (and any playing audio) are kept. One bad entry no longer hides the whole tab. */
const REPORT_REFRESH_MS = 20000;
let reportRefreshing = null;
async function loadReportData(opts) {
  opts = opts || {};
  const r = await fetch('report/weeks.json?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('weeks.json ' + r.status);
  const data = await r.json();
  const entries = data.weeks || [];
  const old = {};
  for (const w of REPORT.weeks || []) if (w._sig) old[w._sig] = w;
  const sigOf = e => JSON.stringify(e);
  const settled = await Promise.allSettled(entries.map(e => {
    const sig = sigOf(e);
    if (old[sig]) return Promise.resolve(old[sig]);
    return loadWeekEntry(e).then(w => { w._sig = sig; return w; });
  }));
  const weeks = [];
  settled.forEach((x, i) => {
    if (x.status === 'fulfilled') weeks.push(x.value);
    else console.warn('report week', entries[i] && (entries[i].folder || entries[i].date), x.reason);
  });
  if (!weeks.length && entries.length) throw new Error('no report week loaded');
  const changed = weeks.length !== (REPORT.weeks || []).length || weeks.some((w, i) => REPORT.weeks[i] !== w);
  const prevWeek = REPORT.week, prevSide = REPORT.side;
  const prevLatest = (REPORT.groups || []).length - 1, prevGidx = REPORT.gidx;
  REPORT.weeks = weeks;
  const order = [];
  const map = {};
  for (const w of REPORT.weeks) {
    const id = w.group || w.date;
    if (!map[id]) { map[id] = []; order.push(id); }
    map[id].push(w);
  }
  REPORT.groups = order.map(id => ({
    id,
    weeks: map[id],
    group_window: (map[id][0] && map[id][0].group_window) || (map[id][0] && map[id][0].window) || ''
  }));
  buildSideGroups();
  if (opts.keepPosition && prevWeek && REPORT.groups.length) {
    // stay on the week being read; if that was the newest one, move on to a newly published newest week
    const same = REPORT.weeks.find(w => w.folder === prevWeek.folder && w.source === prevWeek.source);
    const wasLatest = prevGidx >= prevLatest;
    const target = REPORT.groups.length - 1;
    if (wasLatest && target > prevGidx) selectGroup(target);
    else if (same) {
      const gi = REPORT.groups.findIndex(g => g.weeks.includes(same));
      if (gi >= 0) { REPORT.gidx = gi; REPORT.week = same; REPORT.idx = Math.max(0, REPORT.weeks.indexOf(same)); }
    }
  }
  REPORT.loadedAt = Date.now();
  REPORT.ready = true;
  REPORT.error = null;
  return changed;
}

function reportAudioBusy() {
  return Object.values(REPORT.players || {}).some(p => p && p.el && !p.el.paused && !p.el.ended);
}

function refreshReportData(force) {
  if (!force && Date.now() - (REPORT.loadedAt || 0) < REPORT_REFRESH_MS) return reportRefreshing;
  if (reportRefreshing) return reportRefreshing;
  if (!REPORT.ready && !force && !REPORT.error) return null;   // the first load is still running
  reportRefreshing = (async () => {
    try {
      REPORT.loadedAt = Date.now();   // throttle first, so a failure does not retry in a tight loop
      const changed = await loadReportData({ keepPosition: REPORT.ready });
      const onNews = typeof S !== 'undefined' && S.mode === 'report';
      if (changed && onNews && !reportAudioBusy()) renderReport();
    } catch (e) {
      console.warn('report refresh', e);
      if (!REPORT.ready) { REPORT.error = String(e && e.message || e); const onNews = typeof S !== 'undefined' && S.mode === 'report'; if (onNews) renderReport(); }
    } finally { reportRefreshing = null; }
  })();
  return reportRefreshing;
}
window.refreshReportData = refreshReportData;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshReportData(false); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshSwNotes(false); });   // v181
window.addEventListener('pageshow', () => refreshReportData(false));
window.addEventListener('pageshow', () => refreshSwNotes(false));   // v181
window.addEventListener('online', () => refreshReportData(true));
window.addEventListener('online', () => refreshSwNotes(true));   // v181
setInterval(() => { if (document.visibilityState === 'visible' && typeof S !== 'undefined' && S.mode === 'report') refreshReportData(false); }, 5 * 60 * 1000);
setInterval(() => { if (document.visibilityState === 'visible' && typeof S !== 'undefined' && (S.mode === 'report' || S.mode === 'control')) refreshSwNotes(false); }, 5 * 60 * 1000);   // v181; moved to Control

function bindMaybePlayer(root, audio) {
  if (!root || !audio) return;
  if (audio.unavailable) {
    const chev = root.querySelector('.rp-chev');
    if (chev && !root.dataset.chevBound) {
      root.dataset.chevBound = '1';
      chev.addEventListener('click', () => {
        const open = !root.classList.contains('open');
        root.classList.toggle('open', open);
        chev.setAttribute('aria-expanded', open ? 'true' : 'false');
        REPORT.open[root.dataset.audio] = open;
      });
    }
    return;
  }
  bindPlayer(root, audio);
}

function wireReport() {
  const arch = $('#rptarchive');
  if (arch && !arch.dataset.bound) {
    arch.dataset.bound = '1';
    arch.addEventListener('click', () => {
      if (S.mode !== 'report') return;
      REPORT.archive = !REPORT.archive;
      if (REPORT.archive) stopReportAudio();
      renderReport();
    });
  }
  const row = document.getElementById('rptsrcrow');
  if (row && !row.dataset.bound) {
    row.dataset.bound = '1';
    row.addEventListener('click', ev => {
      const b = ev.target.closest('button[data-source]');
      if (!b) return;
      if (typeof S !== 'undefined' && S.mode !== 'report') return;
      switchReportSource(b.dataset.source);
    });
  }
}

/* v181: "Software update notes" cards in the News tab (approval 675064c2f4767695). Content comes only from
   report/notes/index.json (a list of notes, each with its markdown inline or in report/notes/<file>.json), so new
   notes need only a data change. The markdown is rendered by a small allow-list renderer: every character is
   HTML-escaped first, then only headings, paragraphs, bullet lists, **bold**, *italic* and [text](https://…) links
   are turned into tags. Links open in a new tab with rel="noopener noreferrer"; other URL schemes stay plain text.
   The card sits above the weekly audio card, is collapsed by default, and is separate from the weekly weeks
   (weeks.json is not read or changed). It is re-fetched on the same triggers as the v175 weeks refresh. */
const SW_NOTES = { list: null, sig: null, loadedAt: 0, open: {}, loading: null };
const SW_NOTES_URL = 'report/notes/index.json';

function swEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function swSafeUrl(u) {
  u = String(u || '').trim();
  if (!/^https?:\/\/[^\s"'<>`]+$/i.test(u)) return null;
  return u;
}

function swLinkAt(s, i) {
  // markdown link starting at s[i] === '[': [label](url). The URL may contain balanced parentheses.
  const close = s.indexOf(']', i + 1);
  if (close < 0 || s[close + 1] !== '(' || s.slice(i + 1, close).includes('\n')) return null;
  let depth = 1, j = close + 2;
  for (; j < s.length; j++) {
    const c = s[j];
    if (c === '\n' || /\s/.test(c)) return null;
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) break; }
  }
  if (j >= s.length || depth !== 0) return null;
  return { label: s.slice(i + 1, close), url: s.slice(close + 2, j), end: j + 1 };
}

function swInline(src) {
  // src is raw markdown for one block; output is safe HTML
  let out = '';
  let i = 0;
  let plain = '';
  const s = String(src ?? '');
  const flush = () => { if (plain) { out += swInlineNoLink(plain); plain = ''; } };
  while (i < s.length) {
    if (s[i] === '[') {
      const m = swLinkAt(s, i);
      if (m) {
        flush();
        const url = swSafeUrl(m.url);
        const label = swInlineNoLink(m.label);
        out += url ? `<a href="${swEsc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
        i = m.end;
        continue;
      }
    }
    plain += s[i];
    i++;
  }
  flush();
  return out;
}

function swInlineNoLink(src) {
  let t = swEsc(src);
  t = t.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  return t;
}

function swMarkdown(md) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const html = [];
  let para = [];
  let list = [];
  const flushPara = () => { if (para.length) { html.push(`<p>${swInline(para.join(' '))}</p>`); para = []; } };
  const flushList = () => { if (list.length) { html.push(`<ul>${list.map(x => `<li>${swInline(x)}</li>`).join('')}</ul>`); list = []; } };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { flushPara(); flushList(); continue; }
    let m;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) {
      flushPara(); flushList();
      const lvl = m[1].length === 1 ? 3 : 4;   // card title is the h-level above; keep document order modest
      html.push(`<h${lvl} class="swn-h${m[1].length}">${swInline(m[2])}</h${lvl}>`);
      continue;
    }
    if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) {
      flushPara();
      list.push(m[1]);
      continue;
    }
    if (list.length && /^\s{2,}\S/.test(raw)) { list[list.length - 1] += ' ' + line.trim(); continue; }
    flushList();
    para.push(line.trim());
  }
  flushPara(); flushList();
  return html.join('');
}

function swNotesCardHtml() {
  const notes = SW_NOTES.list || [];
  if (!notes.length) return '';
  return notes.map(n => {
    const open = !!SW_NOTES.open[n.id];
    const sub = n.subtitle ? `<span class="swn-sub">${swEsc(n.subtitle)}</span>` : '';
    return `<section class="swn-card${open ? ' open' : ''}" data-swn="${swEsc(n.id)}">
      <button type="button" class="swn-tog" aria-expanded="${open ? 'true' : 'false'}">
        <span class="swn-txt"><span class="swn-title">${swEsc(n.title || 'Software update notes')}</span>${sub}</span>
        <span class="swn-more">${open ? 'Show less' : 'Read more'}</span>
        <span class="chev" aria-hidden="true">${CHEV_ICO}</span>
      </button>
      <div class="swn-body"${open ? '' : ' hidden'}>${n._html}</div>
    </section>`;
  }).join('');
}

/* Moved from News to the bottom of the Control tab, right under the "Needs confirm" section (Lei via Chief of
   Staff). Same data (report/notes/index.json), same sanitized markdown, collapsed by default with "Read more".
   The toggle is a plain button with no data-act, so the Control click handler ignores it: read-only, no truck command. */
function placeSwNotes(main) {
  if (!main) return;
  main.querySelectorAll(':scope > .swn-card').forEach(el => el.remove());
  refreshSwNotes(false);
  const html = swNotesCardHtml();
  if (!html) return;
  const risk = main.querySelector(':scope > .ctl-risk');
  if (!risk) return;   // only the Control home view has the "Needs confirm" section
  risk.insertAdjacentHTML('afterend', html);
  bindSwNotes(main);
}

function placeControlSwNotes() {
  if (typeof S === 'undefined' || S.mode !== 'control') return;
  if (window.CONTROL && CONTROL.view && CONTROL.view !== 'home') return;
  placeSwNotes(document.getElementById('main'));
}

function hookControlSwNotes() {
  if (typeof window.renderControl !== 'function' || window.renderControl._swn) return;
  const orig = window.renderControl;
  const wrapped = function () {
    const out = orig.apply(this, arguments);
    try { placeControlSwNotes(); } catch (e) { console.warn('software notes', e); }
    return out;
  };
  wrapped._swn = true;
  window.renderControl = wrapped;
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hookControlSwNotes);
else hookControlSwNotes();

function bindSwNotes(main) {
  main.querySelectorAll('.swn-card > .swn-tog').forEach(btn => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.swn-card');
      const id = card.dataset.swn;
      const open = !card.classList.contains('open');
      SW_NOTES.open[id] = open;
      card.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      const more = btn.querySelector('.swn-more');
      if (more) more.textContent = open ? 'Show less' : 'Read more';
      const body = card.querySelector('.swn-body');
      if (body) body.hidden = !open;
    });
  });
}

function swNoteFileOk(f) {
  return typeof f === 'string' && /^[A-Za-z0-9._-]+\.json$/.test(f) && !f.includes('..');
}

async function loadSwNotes() {
  const idx = await fetchJSON(SW_NOTES_URL + '?t=' + Date.now());
  const entries = Array.isArray(idx) ? idx : (Array.isArray(idx.notes) ? idx.notes : []);
  const out = [];
  for (const e of entries.slice(0, 10)) {
    if (!e || typeof e !== 'object') continue;
    let md = typeof e.markdown === 'string' ? e.markdown : null;
    if (md == null && swNoteFileOk(e.file)) {
      try {
        const d = await fetchJSON('report/notes/' + e.file + '?t=' + Date.now());
        md = typeof d.markdown === 'string' ? d.markdown : null;
      } catch (err) { console.warn('software note', e.file, err); }
    }
    if (!md || !md.trim()) continue;
    const id = String(e.id || e.file || out.length);
    out.push({ id, title: e.title, subtitle: e.subtitle, _html: swMarkdown(md), _md: md });
  }
  const sig = JSON.stringify(out.map(n => [n.id, n.title, n.subtitle, n._md]));
  const changed = sig !== SW_NOTES.sig;
  SW_NOTES.list = out;
  SW_NOTES.sig = sig;
  SW_NOTES.loadedAt = Date.now();
  return changed;
}

function refreshSwNotes(force) {
  if (!force && Date.now() - SW_NOTES.loadedAt < REPORT_REFRESH_MS) return SW_NOTES.loading;
  if (SW_NOTES.loading) return SW_NOTES.loading;
  SW_NOTES.loading = (async () => {
    try {
      SW_NOTES.loadedAt = Date.now();
      const changed = await loadSwNotes();
      if (changed) placeControlSwNotes();   // moved to Control: refresh the card in place
    } catch (e) {
      console.warn('software notes', e);   // keep whatever was shown before; no card if never loaded
    } finally { SW_NOTES.loading = null; }
  })();
  return SW_NOTES.loading;
}

(async function initReport() {
  refreshSwNotes(true);   // v181: software update notes (independent of the weeks index)
  try { await loadReportData(); }
  catch (e) {
    console.warn('report data', e);
    REPORT.ready = false;
    REPORT.error = String(e && e.message || e);
  }
  wireReport();
  const app = document.getElementById('app');
  if (typeof S !== 'undefined' && S.mode === 'report' && app && !app.classList.contains('hidden')) {
    renderReport();
  }
})();
