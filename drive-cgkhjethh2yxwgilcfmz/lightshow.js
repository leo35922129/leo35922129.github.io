/* v148 Cybertruck Light Show — all processing stays in the browser. Song never leaves the device. */
(function(){
  'use strict';

  const CH = 200;
  const STEP = 20; // ms, Tesla recommended
  const MAX_S = 20 * 60; // cap long songs so a phone can hold the frames
  const TARGET_SR = 44100;

  // 0-based channels from teslamotors/light-show xLights project (StartChannel N → index N-1).
  const C = {
    lo:0, ro:1, li:2, ri:3,
    lFt:12, rFt:13,
    lFog:14, rFog:15,
    lAux:16, rAux:17,          // 16 is also CT Frunk Light
    lFsm:18, rFsm:19,          // front side markers (ramping on CT)
    lRsm:20, rRsm:21,          // rear side markers via side-repeater remap
    lRt:22, rRt:23,            // rear turn: official remap says CT rear turns are disabled
    brake:24,
    lTail:25, rTail:26,        // also drive CT reverse lights
    bed:27,                    // Reverse Lights → CT bed lights
    rFogR:28, plate:29,
    lMir:34, rMir:35,
    lFwin:36, lRwin:37, rFwin:38, rRwin:39,
    frunk:40,                  // Liftgate → Powered Frunk
    charge:45,
    fl:46, flN:60,             // front light bar, 60 LEDs
    rl:110, rlN:52,            // rear light bar, 52 LEDs (center of bed door)
    off:166, offN:6
  };

  // Ramping-channel command values (xLights brightness % × 255/100), from the official README.
  const RAMP = { off:0, off500:26, off1000:51, off2000:77, on500:179, on1000:204, on2000:230, on:255 };
  // Closure commands (Q/A/Z/F → 25/50/75/100 %).
  const CL = { idle:0, open:64, dance:128, close:191, stop:255 };

  const PRESETS = [
    {id:'auto', label:'Auto'},
    {id:'beats', label:'Beat patterns'},
    {id:'club', label:'Club / EDM'},
    {id:'mellow', label:'Mellow'},
    {id:'energetic', label:'Energetic'}
  ];

  const LS = {
    file:null, fileName:'', fileBuf:null, buffer:null,
    analysis:null, frames:null, frameCount:0, presetUsed:'auto',
    preset:'auto', sensitivity:0.55, closures:false,
    playing:false, ctx:null, src:null, startedAt:0, offset:0,
    raf:0, view:'front', err:'', status:'', zipUrl:'', zipName:''
  };

  function audioCtx(){
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!LS._ac) LS._ac = new AC();
    return LS._ac;
  }
  function resumeCtx(){
    const c = audioCtx();
    if (c.state === 'suspended') return c.resume();
    return Promise.resolve();
  }

  /* ---------- beat + BPM (energy flux, in-browser) ---------- */
  function detectBeats(buffer, sensitivity){
    const sr = buffer.sampleRate;
    const nCh = buffer.numberOfChannels;
    const L = buffer.length;
    const a = buffer.getChannelData(0);
    const b = nCh > 1 ? buffer.getChannelData(1) : a;
    const hop = 512, win = 1024;
    const n = Math.max(1, Math.floor((L - win) / hop));
    const flux = new Float32Array(n);
    let prev = 0;
    for (let i = 0; i < n; i++){
      let e = 0;
      const off = i * hop;
      // emphasize transients with a simple first-difference energy
      let prevS = 0;
      for (let j = 0; j < win; j++){
        const s = 0.5 * (a[off + j] + b[off + j]);
        const d = s - prevS;
        e += d * d;
        prevS = s;
      }
      const up = e - prev;
      flux[i] = up > 0 ? up : 0;
      prev = e;
    }
    // normalize
    let mx = 0;
    for (let i = 0; i < n; i++) if (flux[i] > mx) mx = flux[i];
    if (mx > 0) for (let i = 0; i < n; i++) flux[i] /= mx;

    const sens = Math.max(0, Math.min(1, sensitivity));
    const winT = 20;
    const minGap = 0.12; // s
    const beats = [];
    const threshMul = 1.15 + (1 - sens) * 1.35;
    for (let i = 2; i < n - 2; i++){
      let mean = 0, c = 0;
      const lo = Math.max(0, i - winT), hi = Math.min(n, i + winT);
      for (let k = lo; k < hi; k++){ mean += flux[k]; c++; }
      mean /= c;
      const thr = Math.max(0.08, mean * threshMul);
      if (flux[i] > thr && flux[i] >= flux[i-1] && flux[i] >= flux[i+1] && flux[i] >= flux[i-2]){
        const t = (i * hop + win / 2) / sr;
        if (!beats.length || t - beats[beats.length - 1] >= minGap) beats.push(t);
      }
    }

    const bpm = estimateBpm(beats, flux, hop, sr, buffer.duration);
    // modest envelope at 20ms for fades
    const envHop = Math.max(1, Math.round(sr * STEP / 1000));
    const envN = Math.max(1, Math.ceil(L / envHop));
    const env = new Float32Array(envN);
    for (let i = 0; i < envN; i++){
      const off = i * envHop;
      let e = 0, cnt = 0;
      for (let j = 0; j < envHop && off + j < L; j += 8){
        const s = 0.5 * (a[off + j] + b[off + j]);
        e += s * s; cnt++;
      }
      env[i] = cnt ? Math.sqrt(e / cnt) : 0;
    }
    let emax = 0;
    for (let i = 0; i < envN; i++) if (env[i] > emax) emax = env[i];
    if (emax > 0) for (let i = 0; i < envN; i++) env[i] /= emax;

    return { beats, bpm, duration: buffer.duration, envelope: env, sampleRate: sr };
  }

  function estimateBpm(beats, flux, hop, sr, duration){
    const iois = [];
    for (let i = 1; i < beats.length; i++){
      const d = beats[i] - beats[i-1];
      if (d >= 60/180 && d <= 60/70) iois.push(d);
    }
    let bpmIoi = 0;
    if (iois.length >= 4){
      const bins = new Float32Array(111); // 70-180
      for (const d of iois){
        const b = Math.round(60 / d);
        if (b >= 70 && b <= 180) bins[b - 70] += 1;
      }
      let best = 0, bi = 0;
      for (let i = 0; i < bins.length; i++) if (bins[i] > best){ best = bins[i]; bi = i; }
      bpmIoi = bi + 70;
    }
    // autocorrelation of flux as a fallback / confirmation
    const minP = Math.round((60 / 180) * sr / hop);
    const maxP = Math.round((60 / 70) * sr / hop);
    let bestC = 0, bestP = 0;
    const n = flux.length;
    const maxLagN = Math.min(maxP, n - 1);
    for (let p = minP; p <= maxLagN; p++){
      let s = 0, c = 0;
      for (let i = 0; i + p < n; i += 2){ s += flux[i] * flux[i + p]; c++; }
      const v = c ? s / c : 0;
      if (v > bestC){ bestC = v; bestP = p; }
    }
    const bpmAc = bestP ? (60 * sr / (bestP * hop)) : 0;
    let bpm = bpmIoi || bpmAc;
    if (bpmIoi && bpmAc && Math.abs(bpmIoi - bpmAc) > 8){
      // prefer the one closer to a multiple
      bpm = Math.abs(bpmIoi * 2 - bpmAc) < 8 || Math.abs(bpmIoi / 2 - bpmAc) < 8 ? bpmAc : bpmIoi;
    }
    if (!bpm || !isFinite(bpm)) bpm = 120;
    // fold into 70-180
    while (bpm < 70) bpm *= 2;
    while (bpm > 180) bpm /= 2;
    return Math.round(bpm);
  }

  function pickAuto(an){
    if (an.bpm >= 128) return 'club';
    if (an.bpm <= 92) return 'mellow';
    // energy variance
    const env = an.envelope; let m = 0;
    for (let i = 0; i < env.length; i++) m += env[i];
    m /= Math.max(1, env.length);
    let v = 0;
    for (let i = 0; i < env.length; i++){ const d = env[i] - m; v += d * d; }
    v = Math.sqrt(v / Math.max(1, env.length));
    if (v > 0.22 && an.bpm >= 110) return 'energetic';
    return 'beats';
  }

  /* ---------- show builder ---------- */
  function setCh(data, f, ch, val){
    if (ch < 0 || ch >= CH) return;
    data[f * CH + ch] = val;
  }
  function lerp(a,b,t){ return a + (b - a) * t; }
  function clamp(v,a,b){ return v < a ? a : v > b ? b : v; }

  function buildShow(an, opts){
    const duration = Math.min(an.duration, MAX_S);
    const frames = Math.max(1, Math.round(duration * 1000 / STEP));
    const data = new Uint8Array(frames * CH);
    const preset = opts.preset === 'auto' ? pickAuto(an) : opts.preset;
    const beats = an.beats.filter(t => t < duration);
    const beatAt = new Uint8Array(frames);
    for (const t of beats){
      const f = Math.round(t * 1000 / STEP);
      if (f >= 0 && f < frames) beatAt[f] = 1;
    }
    // phrase: every 4 beats ≈ downbeat
    const down = new Uint8Array(frames);
    let bi = 0;
    for (let i = 0; i < beats.length; i++){
      if (i % 4 === 0){
        const f = Math.round(beats[i] * 1000 / STEP);
        if (f >= 0 && f < frames){ down[f] = 1; bi++; }
      }
    }
    const env = an.envelope;
    const envAt = f => {
      const i = Math.min(env.length - 1, Math.max(0, Math.round(f * env.length / frames)));
      return env[i] || 0;
    };
    const fade = preset === 'mellow' ? 12 : preset === 'club' || preset === 'energetic' ? 4 : 7; // frames

    // light-bar brightness tracks
    const front = new Float32Array(C.flN);
    const rear = new Float32Array(C.rlN);

    function pulseBar(arr, center, width, amount){
      for (let i = 0; i < arr.length; i++){
        const d = Math.abs(i - center);
        if (d <= width) arr[i] = Math.max(arr[i], amount * (1 - d / (width + 0.01)));
      }
    }

    for (let f = 0; f < frames; f++){
      // decay bars (smooth fades)
      const decay = 1 - 1 / fade;
      for (let i = 0; i < front.length; i++) front[i] *= decay;
      for (let i = 0; i < rear.length; i++) rear[i] *= decay;

      const e = envAt(f);
      const isBeat = beatAt[f];
      const isDown = down[f];
      const t = f * STEP / 1000;
      const period = Math.max(8, Math.round(60000 / Math.max(70, an.bpm) / STEP)); // frames per beat

      if (preset === 'mellow'){
        const breath = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * Math.PI * 2 * (an.bpm / 60) / 4));
        const lvl = clamp(breath * (0.5 + 0.5 * e), 0, 1);
        for (let i = 0; i < front.length; i++) front[i] = Math.max(front[i], lvl * (0.7 + 0.3 * Math.sin(i / front.length * Math.PI)));
        for (let i = 0; i < rear.length; i++) rear[i] = Math.max(rear[i], lvl * 0.85);
        if (isDown) pulseBar(front, front.length / 2, 18, 1);
      } else if (preset === 'club'){
        if (isBeat){
          pulseBar(front, front.length / 2, isDown ? 30 : 14, 1);
          pulseBar(rear, rear.length / 2, isDown ? 26 : 12, 1);
        }
        // moving chase
        const pos = (f % Math.max(10, period)) / Math.max(10, period);
        pulseBar(front, pos * (front.length - 1), 6, 0.85);
        pulseBar(rear, (1 - pos) * (rear.length - 1), 5, 0.85);
      } else if (preset === 'energetic'){
        if (isBeat){
          const side = (Math.round(t * an.bpm / 60) % 2);
          pulseBar(front, side ? 8 : front.length - 9, 16, 1);
          pulseBar(rear, side ? rear.length - 8 : 8, 14, 1);
        }
        if (isDown){
          for (let i = 0; i < front.length; i++) front[i] = 1;
          for (let i = 0; i < rear.length; i++) rear[i] = 1;
        }
        const pos = (f * 2 % Math.max(8, period)) / Math.max(8, period);
        pulseBar(front, pos * (front.length - 1), 5, 1);
      } else { // beats + default
        if (isBeat){
          pulseBar(front, front.length / 2, isDown ? 22 : 10, 1);
          pulseBar(rear, rear.length / 2, isDown ? 20 : 10, 1);
        }
        // gentle leftover glow
        const g = 0.12 * e;
        for (let i = 0; i < front.length; i++) front[i] = Math.max(front[i], g);
        for (let i = 0; i < rear.length; i++) rear[i] = Math.max(rear[i], g);
      }

      // write light bars (full brightness 0–255)
      for (let i = 0; i < C.flN; i++) setCh(data, f, C.fl + i, clamp(Math.round(front[i] * 255), 0, 255));
      for (let i = 0; i < C.rlN; i++) setCh(data, f, C.rl + i, clamp(Math.round(rear[i] * 255), 0, 255));

      // headlights / markers — ramping channels use command values
      const wantOn = isBeat || (preset === 'mellow' && e > 0.35) || (preset === 'club' && e > 0.45);
      const head = wantOn ? (preset === 'mellow' ? RAMP.on1000 : isDown ? RAMP.on : RAMP.on500) : (preset === 'mellow' ? RAMP.off1000 : RAMP.off500);
      setCh(data, f, C.lo, head); setCh(data, f, C.ro, head);
      setCh(data, f, C.li, isDown || (wantOn && preset !== 'mellow') ? RAMP.on : (wantOn ? RAMP.on500 : RAMP.off500));
      setCh(data, f, C.ri, isDown || (wantOn && preset !== 'mellow') ? RAMP.on : (wantOn ? RAMP.on500 : RAMP.off500));
      // front turns flash on off-beats in club/energetic
      const turn = (preset === 'club' || preset === 'energetic') && isBeat && !isDown ? RAMP.on : (wantOn ? RAMP.on500 : 0);
      setCh(data, f, C.lFt, turn); setCh(data, f, C.rFt, turn);
      setCh(data, f, C.lFsm, wantOn ? RAMP.on500 : 0);
      setCh(data, f, C.rFsm, wantOn ? RAMP.on500 : 0);

      // tails / brake / bed — brake and (CT) rear turn have full brightness; tails boolean-ish
      const rearLvl = clamp(Math.round(Math.max(...rear) * 255), 0, 255);
      setCh(data, f, C.brake, rearLvl);
      setCh(data, f, C.lTail, rearLvl >= 80 ? 255 : 0);
      setCh(data, f, C.rTail, rearLvl >= 80 ? 255 : 0);
      setCh(data, f, C.bed, isDown ? 255 : (isBeat ? 255 : 0));
      setCh(data, f, C.plate, rearLvl >= 40 ? 255 : 0);
      setCh(data, f, C.lRsm, isBeat ? 255 : 0);
      setCh(data, f, C.rRsm, isBeat ? 255 : 0);
      // rear turns are listed as disabled on CT; leave off so we don't waste a remap
    }

    if (opts.closures) writeClosures(data, frames, beats, preset, duration);

    return { data, frames, step: STEP, channels: CH, presetUsed: preset, duration };
  }

  function writeClosures(data, frames, beats, preset, duration){
    // Conservative: charge port open once, brief dance in energetic/club, then close.
    // Mirrors: a couple of open/close pairs. No windows (keeps cabin audio). No frunk (safety).
    // Tonneau is not in the official channel map — skipped.
    function hold(ch, startS, endS, val){
      const a = Math.max(0, Math.round(startS * 1000 / STEP));
      const b = Math.min(frames, Math.round(endS * 1000 / STEP));
      for (let f = a; f < b; f++) setCh(data, f, ch, val);
    }
    if (duration < 8) return;
    hold(C.charge, 1.0, 2.5, CL.open);
    if ((preset === 'club' || preset === 'energetic') && duration > 16){
      hold(C.charge, 4.0, Math.min(12, duration - 6), CL.dance);
      hold(C.charge, Math.min(12, duration - 6), Math.min(14, duration - 3), CL.close);
    } else {
      hold(C.charge, Math.max(3, duration - 6), Math.max(5, duration - 4), CL.close);
    }
    // a few mirror nods on early downbeats
    const downs = beats.filter((_, i) => i % 4 === 0).slice(1, 4);
    downs.forEach((t, i) => {
      if (t + 2 < duration - 2){
        hold(C.lMir, t, t + 1.6, i % 2 ? CL.close : CL.open);
        hold(C.rMir, t, t + 1.6, i % 2 ? CL.close : CL.open);
      }
    });
  }

  /* ---------- FSEQ v2 uncompressed (matches teslamotors/light-show validator.py) ---------- */
  function encodeFseq(show){
    const { data, frames, step, channels } = show;
    const headerLen = 32;
    const buf = new ArrayBuffer(headerLen + frames * channels);
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    u8[0] = 0x50; u8[1] = 0x53; u8[2] = 0x45; u8[3] = 0x51; // PSEQ
    dv.setUint16(4, headerLen, true);
    u8[6] = 0; // minor
    u8[7] = 2; // major
    dv.setUint16(8, headerLen, true);
    dv.setUint32(10, channels, true);
    dv.setUint32(14, frames, true);
    u8[18] = step;
    u8[19] = 0;
    u8[20] = 0; // uncompressed
    u8.set(data, headerLen);
    return u8;
  }

  /* ---------- 44.1 kHz 16-bit WAV (Tesla recommends wav, 44.1 kHz) ---------- */
  function resampleMonoOrStereo(buffer, destRate){
    const srcRate = buffer.sampleRate;
    const nCh = Math.min(2, buffer.numberOfChannels);
    if (srcRate === destRate){
      const chans = [];
      for (let c = 0; c < nCh; c++) chans.push(buffer.getChannelData(c));
      return { chans, length: buffer.length, sampleRate: destRate };
    }
    const destLen = Math.max(1, Math.round(buffer.length * destRate / srcRate));
    const chans = [];
    for (let c = 0; c < nCh; c++){
      const src = buffer.getChannelData(c);
      const out = new Float32Array(destLen);
      const ratio = src.length / destLen;
      for (let i = 0; i < destLen; i++){
        const x = i * ratio;
        const i0 = Math.floor(x);
        const i1 = Math.min(src.length - 1, i0 + 1);
        const t = x - i0;
        out[i] = src[i0] * (1 - t) + src[i1] * t;
      }
      chans.push(out);
    }
    return { chans, length: destLen, sampleRate: destRate };
  }

  function encodeWav(buffer, maxSeconds){
    let cut = buffer;
    if (buffer.duration > maxSeconds){
      // We only write PCM for the same span as the fseq.
      const keep = Math.floor(buffer.sampleRate * maxSeconds);
      const AC = window.AudioContext || window.webkitAudioContext;
      // Build a sliced AudioBuffer without a real context destination.
      const tmp = audioCtx();
      const nb = tmp.createBuffer(buffer.numberOfChannels, keep, buffer.sampleRate);
      for (let c = 0; c < buffer.numberOfChannels; c++){
        nb.getChannelData(c).set(buffer.getChannelData(c).subarray(0, keep));
      }
      cut = nb;
    }
    const rs = resampleMonoOrStereo(cut, TARGET_SR);
    const nCh = rs.chans.length;
    const length = rs.length;
    const dataBytes = length * nCh * 2;
    const buf = new ArrayBuffer(44 + dataBytes);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    function four(off, s){ for (let i = 0; i < 4; i++) u8[off + i] = s.charCodeAt(i); }
    four(0, 'RIFF');
    dv.setUint32(4, 36 + dataBytes, true);
    four(8, 'WAVE');
    four(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, nCh, true);
    dv.setUint32(24, TARGET_SR, true);
    dv.setUint32(28, TARGET_SR * nCh * 2, true);
    dv.setUint16(32, nCh * 2, true);
    dv.setUint16(34, 16, true);
    four(36, 'data');
    dv.setUint32(40, dataBytes, true);
    let p = 44;
    for (let i = 0; i < length; i++){
      for (let c = 0; c < nCh; c++){
        let s = rs.chans[c][i];
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        dv.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        p += 2;
      }
    }
    return u8;
  }

  /* ---------- store-only ZIP (own writer, no third-party library) ---------- */
  const CRC_TABLE = (function(){
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++){
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8){
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function encodeUtf8(s){
    return new TextEncoder().encode(s);
  }
  function makeZip(files){
    // files: [{name, data:Uint8Array}]
    const locals = [];
    const centrals = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() / 2)) & 0xFFFF;
    const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
    for (const f of files){
      const name = encodeUtf8(f.name);
      const data = f.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length + data.length);
      const dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0, true);
      dv.setUint16(8, 0, true); // store
      dv.setUint16(10, dosTime, true);
      dv.setUint16(12, dosDate, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, name.length, true);
      dv.setUint16(28, 0, true);
      local.set(name, 30);
      local.set(data, 30 + name.length);
      locals.push(local);
      const central = new Uint8Array(46 + name.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      central.set(name, 46);
      centrals.push(central);
      offset += local.length;
    }
    const cdStart = offset;
    let cdLen = 0;
    for (const c of centrals) cdLen += c.length;
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdLen, true);
    ev.setUint32(16, cdStart, true);
    ev.setUint16(20, 0, true);
    const out = new Uint8Array(offset + cdLen + 22);
    let p = 0;
    for (const l of locals){ out.set(l, p); p += l.length; }
    for (const c of centrals){ out.set(c, p); p += c.length; }
    out.set(eocd, p);
    return out;
  }

  /* ---------- preview SVG (original Cybertruck drawing) ---------- */
  function truckSvg(){
    // Three views in one SVG; visibility toggled by [data-view]
    return `<svg class="ls-stage" viewBox="0 0 320 180" aria-label="Cybertruck light-show preview">
      <g class="ls-v" data-view="front">
        <rect x="40" y="48" width="240" height="86" rx="4" fill="#2a2e34" stroke="#8a93a0" stroke-width="1.5"/>
        <polygon points="58,48 262,48 248,18 72,18" fill="#3a4048" stroke="#9aa3b0" stroke-width="1.2"/>
        <rect x="86" y="26" width="148" height="16" rx="1" fill="#111318"/>
        <g id="ls-flbar"></g>
        <rect class="ls-hl ls-hl-l" x="52" y="58" width="42" height="16" rx="2" fill="#1a1d22"/>
        <rect class="ls-hl ls-hl-r" x="226" y="58" width="42" height="16" rx="2" fill="#1a1d22"/>
        <rect class="ls-ts ls-ts-l" x="46" y="78" width="16" height="10" rx="1" fill="#2a2010"/>
        <rect class="ls-ts ls-ts-r" x="258" y="78" width="16" height="10" rx="1" fill="#2a2010"/>
        <rect class="ls-sm ls-sm-l" x="44" y="94" width="8" height="8" rx="1" fill="#222"/>
        <rect class="ls-sm ls-sm-r" x="268" y="94" width="8" height="8" rx="1" fill="#222"/>
        <rect x="70" y="128" width="50" height="14" rx="2" fill="#1a1c20"/>
        <rect x="200" y="128" width="50" height="14" rx="2" fill="#1a1c20"/>
      </g>
      <g class="ls-v" data-view="rear" style="display:none">
        <rect x="48" y="40" width="224" height="96" rx="3" fill="#2a2e34" stroke="#8a93a0" stroke-width="1.5"/>
        <rect x="60" y="52" width="200" height="44" fill="#1c2026"/>
        <g id="ls-rlbar"></g>
        <rect class="ls-brk" x="132" y="108" width="56" height="10" rx="1" fill="#2a1010"/>
        <rect class="ls-tail ls-tail-l" x="58" y="106" width="28" height="14" rx="1" fill="#2a1010"/>
        <rect class="ls-tail ls-tail-r" x="234" y="106" width="28" height="14" rx="1" fill="#2a1010"/>
        <rect class="ls-bed" x="100" y="128" width="120" height="6" rx="1" fill="#1a1c20"/>
        <rect x="70" y="140" width="50" height="14" rx="2" fill="#1a1c20"/>
        <rect x="200" y="140" width="50" height="14" rx="2" fill="#1a1c20"/>
      </g>
      <g class="ls-v" data-view="side" style="display:none">
        <polygon points="28,118 48,62 210,62 292,96 292,128 28,128" fill="#2a2e34" stroke="#9aa3b0" stroke-width="1.4"/>
        <polygon points="70,62 200,62 200,86 64,86" fill="#15181c"/>
        <rect class="ls-fl-side" x="48" y="70" width="18" height="8" fill="#1a1d22"/>
        <rect class="ls-hl-side" x="36" y="90" width="16" height="10" fill="#1a1d22"/>
        <rect class="ls-rl-side" x="274" y="92" width="14" height="18" fill="#2a1010"/>
        <circle cx="78" cy="132" r="18" fill="#15171b" stroke="#4a5058" stroke-width="3"/>
        <circle cx="236" cy="132" r="18" fill="#15171b" stroke="#4a5058" stroke-width="3"/>
        <rect class="ls-sm-side" x="120" y="88" width="8" height="6" fill="#222"/>
      </g>
    </svg>`;
  }
  function ensureBarNodes(root){
    const fl = root.querySelector('#ls-flbar');
    const rl = root.querySelector('#ls-rlbar');
    if (fl && !fl.childElementCount){
      const n = 30; // preview groups of 2 LEDs
      const x0 = 86, w = 148, h = 16, y = 26;
      for (let i = 0; i < n; i++){
        const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        r.setAttribute('x', (x0 + i * (w / n) + 0.4).toFixed(2));
        r.setAttribute('y', y);
        r.setAttribute('width', (w / n - 0.8).toFixed(2));
        r.setAttribute('height', h);
        r.setAttribute('fill', '#111318');
        r.dataset.i = String(i);
        fl.appendChild(r);
      }
    }
    if (rl && !rl.childElementCount){
      const n = 26;
      const x0 = 60, w = 200, h = 18, y = 58;
      for (let i = 0; i < n; i++){
        const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        r.setAttribute('x', (x0 + i * (w / n) + 0.4).toFixed(2));
        r.setAttribute('y', y);
        r.setAttribute('width', (w / n - 0.8).toFixed(2));
        r.setAttribute('height', h);
        r.setAttribute('fill', '#1c2026');
        r.dataset.i = String(i);
        rl.appendChild(r);
      }
    }
  }
  function glow(el, on, color){
    if (!el) return;
    el.style.fill = on ? color : el.dataset.base || '';
    if (!el.dataset.base) el.dataset.base = el.getAttribute('fill') || '#1a1d22';
    el.style.fill = on ? color : el.dataset.base;
    el.style.filter = on ? `url(#)` : 'none';
    el.style.fill = on ? color : el.dataset.base;
  }
  function paintFrame(root, data, f, frames){
    if (!root || !data || f < 0) return;
    const fi = Math.min(frames - 1, f);
    const o = fi * CH;
    const at = i => data[o + i] || 0;
    const bar = (start, n, group, kids) => {
      const g = Math.max(1, Math.round(n / kids.length));
      for (let k = 0; k < kids.length; k++){
        let s = 0, c = 0;
        const a = k * g, b = Math.min(n, a + g);
        for (let i = a; i < b; i++){ s += at(start + i); c++; }
        const v = c ? s / c / 255 : 0;
        const el = kids[k];
        const gch = Math.round(40 + v * 215);
        const bch = Math.round(50 + v * 205);
        el.style.fill = v < 0.04 ? (el.dataset.dark || '#15181c') : `rgb(${gch},${gch},${Math.max(gch, bch)})`;
      }
    };
    const fl = root.querySelectorAll('#ls-flbar rect');
    const rl = root.querySelectorAll('#ls-rlbar rect');
    if (fl.length) bar(C.fl, C.flN, 2, fl);
    if (rl.length) bar(C.rl, C.rlN, 2, rl);
    const hl = Math.max(at(C.lo), at(C.li), at(C.ro), at(C.ri));
    const onHl = hl >= 127;
    root.querySelectorAll('.ls-hl, .ls-hl-side').forEach(el => {
      if (!el.dataset.base) el.dataset.base = '#1a1d22';
      el.style.fill = onHl ? '#f2f4ff' : el.dataset.base;
    });
    const ts = Math.max(at(C.lFt), at(C.rFt)) >= 127;
    root.querySelectorAll('.ls-ts').forEach(el => {
      if (!el.dataset.base) el.dataset.base = '#2a2010';
      el.style.fill = ts ? '#ffb24a' : el.dataset.base;
    });
    const sm = Math.max(at(C.lFsm), at(C.rFsm), at(C.lRsm), at(C.rRsm)) >= 127;
    root.querySelectorAll('.ls-sm, .ls-sm-side').forEach(el => {
      if (!el.dataset.base) el.dataset.base = '#222';
      el.style.fill = sm ? '#ffd36a' : el.dataset.base;
    });
    const br = at(C.brake) / 255;
    root.querySelectorAll('.ls-brk').forEach(el => {
      if (!el.dataset.base) el.dataset.base = '#2a1010';
      const r = Math.round(42 + br * 213);
      el.style.fill = br < 0.05 ? el.dataset.base : `rgb(${r},20,20)`;
    });
    const tail = Math.max(at(C.lTail), at(C.rTail), at(C.brake)) >= 80;
    root.querySelectorAll('.ls-tail, .ls-rl-side').forEach(el => {
      if (!el.dataset.base) el.dataset.base = '#2a1010';
      el.style.fill = tail ? '#ff3b30' : el.dataset.base;
    });
    const bed = at(C.bed) >= 127;
    root.querySelectorAll('.ls-bed').forEach(el => {
      if (!el.dataset.base) el.dataset.base = '#1a1c20';
      el.style.fill = bed ? '#d8c48a' : el.dataset.base;
    });
    const fls = at(C.fl + 2) / 255;
    root.querySelectorAll('.ls-fl-side').forEach(el => {
      if (!el.dataset.base) el.dataset.base = '#1a1d22';
      const g = Math.round(30 + fls * 220);
      el.style.fill = fls < 0.05 ? el.dataset.base : `rgb(${g},${g},${g})`;
    });
  }

  /* ---------- page ---------- */
  function previewFrameIndex(){
    if (!LS.frames || !LS.frameCount) return 0;
    if ((LS.offset || 0) > 0.05) return Math.min(LS.frameCount - 1, Math.floor(LS.offset * 1000 / STEP));
    const beats = LS.analysis && LS.analysis.beats;
    if (beats && beats.length){
      return Math.min(LS.frameCount - 1, Math.max(0, Math.floor(beats[0] * 1000 / STEP)));
    }
    for (let f = 0; f < Math.min(LS.frameCount, 80); f++){
      const o = f * CH;
      for (let i = 0; i < CH; i++) if (LS.frames[o + i] > 40) return f;
    }
    return 0;
  }
  function fmtTime(s){
    s = Math.max(0, s || 0);
    const m = Math.floor(s / 60), r = Math.floor(s % 60);
    return m + ':' + String(r).padStart(2, '0');
  }
  function stopPlay(){
    if (LS.src){ try { LS.src.stop(); } catch (e) {} LS.src = null; }
    LS.playing = false;
    if (LS.raf){ cancelAnimationFrame(LS.raf); LS.raf = 0; }
    const btn = document.querySelector('#ls-play');
    if (btn) btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
  }
  function currentTime(){
    if (!LS.playing || !LS._ac) return LS.offset;
    return Math.min(LS.analysis ? LS.analysis.duration : 0, LS.offset + (LS._ac.currentTime - LS.startedAt));
  }
  function tick(){
    if (!LS.playing) return;
    const t = currentTime();
    const dur = LS.analysis ? Math.min(LS.analysis.duration, MAX_S) : 0;
    if (t >= dur - 0.02){ LS.offset = 0; stopPlay(); paintNow(0); updateTime(0); return; }
    const f = Math.floor(t * 1000 / STEP);
    paintNow(f);
    updateTime(t);
    LS.raf = requestAnimationFrame(tick);
  }
  function paintNow(f){
    const root = document.querySelector('.ls-stage');
    if (root && LS.frames) paintFrame(root, LS.frames, f, LS.frameCount);
  }
  function updateTime(t){
    const el = document.querySelector('.ls-time');
    const dur = LS.analysis ? Math.min(LS.analysis.duration, MAX_S) : 0;
    if (el) el.textContent = fmtTime(t) + ' / ' + fmtTime(dur);
  }
  async function togglePlay(){
    if (!LS.buffer) return;
    await resumeCtx();
    if (LS.playing){
      LS.offset = currentTime();
      stopPlay();
      return;
    }
    const ctx = audioCtx();
    const src = ctx.createBufferSource();
    src.buffer = LS.buffer;
    src.connect(ctx.destination);
    const off = LS.offset || 0;
    src.start(0, off);
    src.onended = () => { if (LS.src === src){ LS.offset = 0; stopPlay(); paintNow(0); updateTime(0); } };
    LS.src = src;
    LS.startedAt = ctx.currentTime;
    LS.playing = true;
    const btn = document.querySelector('#ls-play');
    if (btn) btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
    LS.raf = requestAnimationFrame(tick);
  }

  function setView(v){
    LS.view = v;
    document.querySelectorAll('.ls-views button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    document.querySelectorAll('.ls-v').forEach(g => { g.style.display = g.dataset.view === v ? '' : 'none'; });
  }

  async function loadFile(file){
    stopPlay();
    LS.err = ''; LS.status = 'Reading song…'; LS.zipUrl = ''; LS.file = file; LS.fileName = file.name;
    paintPage();
    try {
      const buf = await file.arrayBuffer();
      LS.fileBuf = buf.slice(0); // keep a copy; decodeAudioData may detach
      await resumeCtx();
      const ctx = audioCtx();
      let decoded;
      try {
        decoded = await ctx.decodeAudioData(buf.slice(0));
      } catch (e){
        throw new Error('This phone could not decode that file. Try a 44.1 kHz WAV or a different MP3.');
      }
      LS.buffer = decoded;
      LS.status = 'Finding the beat…';
      paintPage();
      await new Promise(r => setTimeout(r, 20));
      LS.analysis = detectBeats(decoded, LS.sensitivity);
      rebuildShow();
      LS.status = '';
      paintPage();
    } catch (e){
      LS.err = (e && e.message) ? e.message : 'Could not load that song.';
      LS.analysis = null; LS.frames = null;
      paintPage();
    }
  }

  function rebuildShow(){
    if (!LS.analysis) return;
    const show = buildShow(LS.analysis, { preset: LS.preset, sensitivity: LS.sensitivity, closures: LS.closures });
    LS.frames = show.data;
    LS.frameCount = show.frames;
    LS.presetUsed = show.presetUsed;
    LS.zipUrl = '';
  }

  async function exportZip(){
    if (!LS.buffer || !LS.frames) return;
    stopPlay();
    LS.err = ''; LS.status = 'Building LightShow.zip…';
    paintPage();
    await new Promise(r => setTimeout(r, 20));
    try {
      const show = { data: LS.frames, frames: LS.frameCount, step: STEP, channels: CH,
        presetUsed: LS.presetUsed, duration: Math.min(LS.analysis.duration, MAX_S) };
      const fseq = encodeFseq(show);
      const wav = encodeWav(LS.buffer, show.duration);
      const zip = makeZip([
        { name: 'LightShow/lightshow.fseq', data: fseq },
        { name: 'LightShow/lightshow.wav', data: wav }
      ]);
      const blob = new Blob([zip], { type: 'application/zip' });
      const file = new File([blob], 'LightShow.zip', { type: 'application/zip' });
      if (LS.zipUrl) try { URL.revokeObjectURL(LS.zipUrl); } catch (e) {}
      LS.zipUrl = URL.createObjectURL(blob);
      LS.zipName = 'LightShow.zip';
      LS.status = '';
      LS.lastExport = { frames: show.frames, step: STEP, duration: show.duration, preset: show.presetUsed, bytes: zip.length };
      paintPage();
      await offerDownload(file, LS.zipUrl);
    } catch (e){
      LS.err = (e && e.message) ? e.message : 'Could not build the zip.';
      paintPage();
    }
  }

  async function offerDownload(file, url){
    // iOS Safari / Home Screen often ignore <a download>. Prefer share when it can take a file.
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share){
        await navigator.share({ files: [file], title: 'LightShow.zip' });
        return;
      }
    } catch (e){
      if (e && e.name === 'AbortError') return;
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = 'LightShow.zip';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function html(){
    const loaded = !!(LS.analysis && LS.buffer);
    const bpm = loaded ? LS.analysis.bpm : '—';
    const beats = loaded ? LS.analysis.beats.length : '—';
    const dur = loaded ? fmtTime(Math.min(LS.analysis.duration, MAX_S)) : '—';
    const used = loaded && LS.presetUsed && LS.preset === 'auto' ? `Auto chose ${labelOf(LS.presetUsed)}.` : '';
    const pres = PRESETS.map(p => `<button type="button" data-ls="preset" data-id="${p.id}" class="${LS.preset===p.id?'on':''}">${p.label}</button>`).join('');
    const fileLab = LS.fileName ? `<strong>${esc(LS.fileName)}</strong>` : `<strong>Choose a song</strong>`;
    const exportNote = LS.lastExport
      ? `<p class="ls-ok">Ready · ${LS.lastExport.frames} frames · ${LS.lastExport.step} ms · ${fmtTime(LS.lastExport.duration)} · ${labelOf(LS.lastExport.preset)}</p>
         <a class="ls-link" id="ls-dl" href="${LS.zipUrl}" download="LightShow.zip">Save LightShow.zip</a>`
      : '';
    return `<div class="ls-page" id="ls-page">
      <p class="ls-lead">Build a Cybertruck light show from a song on this phone. The song is decoded and packaged here — it is never uploaded.</p>
      <section class="ls-card">
        <h2 class="ls-title">Song</h2>
        <label class="ls-file">
          <input type="file" id="ls-input" accept="audio/*,.mp3,.wav,audio/mpeg,audio/wav,audio/x-wav,audio/wave">
          ${fileLab}
          <span>MP3 or WAV from Files. 44.1 kHz syncs best.</span>
        </label>
        ${loaded ? `<div class="ls-meta"><span class="ls-val ls-num">${bpm}</span> BPM · ${beats} beats · ${dur}${LS.analysis.duration > MAX_S ? ' (first 20 minutes)' : ''}</div>` : ''}
        ${LS.status ? `<p class="ls-busy">${esc(LS.status)}</p>` : ''}
        ${LS.err ? `<p class="ls-err">${esc(LS.err)}</p>` : ''}
      </section>
      <section class="ls-card">
        <h2 class="ls-title">Style</h2>
        <div class="ls-presets">${pres}</div>
        <label class="ls-lab" for="ls-sens">Beat sensitivity</label>
        <div class="ls-row">
          <input id="ls-sens" type="range" min="0" max="100" value="${Math.round(LS.sensitivity*100)}" ${loaded?'':'disabled'}>
          <span class="ls-val">${Math.round(LS.sensitivity*100)}</span>
        </div>
        <label class="ls-tog"><input type="checkbox" id="ls-clos" ${LS.closures?'checked':''} ${loaded?'':'disabled'}>
          <span>Move the charge port and mirrors. Off by default. Tonneau isn’t in Tesla’s light-show map, so it isn’t commanded. Windows stay closed so the music stays audible.</span></label>
        ${used ? `<p class="ls-meta">${esc(used)}</p>` : ''}
      </section>
      <section class="ls-card">
        <h2 class="ls-title">Preview</h2>
        <div class="ls-views">
          <button type="button" data-ls="view" data-view="front" class="${LS.view==='front'?'on':''}">Front</button>
          <button type="button" data-ls="view" data-view="rear" class="${LS.view==='rear'?'on':''}">Rear</button>
          <button type="button" data-ls="view" data-view="side" class="${LS.view==='side'?'on':''}">Side</button>
        </div>
        <div class="ls-preview">${truckSvg()}</div>
        <div class="ls-transport">
          <button type="button" id="ls-play" data-ls="play" aria-label="Play preview" ${loaded?'':'disabled'}>
            <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
          </button>
          <div class="ls-time">${fmtTime(LS.offset)} / ${dur}</div>
        </div>
      </section>
      <section class="ls-card">
        <h2 class="ls-title">Save to USB</h2>
        <button type="button" class="ls-go" data-ls="export" ${loaded?'':'disabled'}>Download LightShow.zip</button>
        ${exportNote}
        <ol class="ls-steps">
          <li>Format a USB flash drive as exFAT or FAT32. Do not add a TeslaCam folder.</li>
          <li>Unzip so a folder named <b>LightShow</b> sits at the root, with <b>lightshow.fseq</b> and <b>lightshow.wav</b> inside. Names must match.</li>
          <li>Plug the drive into a front USB-C port or the glovebox USB, wait a few seconds, then open <b>Toybox → Light Show → Schedule Show</b>.</li>
        </ol>
      </section>
    </div>`;
  }
  function labelOf(id){
    const p = PRESETS.find(x => x.id === id);
    return p ? p.label : id;
  }
  function esc(s){
    return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  function paintPage(){
    const main = document.getElementById('main');
    if (!main) return;
    const keepT = currentTime();
    const wasPlaying = LS.playing;
    if (wasPlaying) stopPlay();
    main.innerHTML = html();
    const stage = main.querySelector('.ls-stage');
    if (stage){
      ensureBarNodes(stage);
      setView(LS.view);
      if (LS.frames) paintFrame(stage, LS.frames, previewFrameIndex(), LS.frameCount);
    }
    bindPage(main);
    if (wasPlaying){ LS.offset = keepT; togglePlay(); }
  }

  function bindPage(main){
    const input = main.querySelector('#ls-input');
    if (input) input.addEventListener('change', ev => {
      const f = ev.target.files && ev.target.files[0];
      if (f) loadFile(f);
    });
    if (!main._lsClick){
      main._lsClick = ev => {
        const btn = ev.target.closest('[data-ls]');
        if (!btn || !main.contains(btn)) return;
        const act = btn.dataset.ls;
        if (act === 'preset'){
          LS.preset = btn.dataset.id;
          if (LS.analysis){ rebuildShow(); }
          paintPage();
        } else if (act === 'view'){
          setView(btn.dataset.view);
        } else if (act === 'play'){
          togglePlay();
        } else if (act === 'export'){
          exportZip();
        }
      };
      main.addEventListener('click', main._lsClick);
    }
    const sens = main.querySelector('#ls-sens');
    if (sens){
      sens.addEventListener('input', () => {
        const lab = sens.parentElement.querySelector('.ls-val');
        if (lab) lab.textContent = sens.value;
      });
      sens.addEventListener('change', () => {
        LS.sensitivity = (+sens.value) / 100;
        if (LS.buffer){
          LS.analysis = detectBeats(LS.buffer, LS.sensitivity);
          rebuildShow();
          paintPage();
        }
      });
    }
    const clos = main.querySelector('#ls-clos');
    if (clos) clos.addEventListener('change', () => {
      LS.closures = !!clos.checked;
      if (LS.analysis){ rebuildShow(); paintPage(); }
    });
  }

  function renderLightShow(main){
    if (!main) return;
    paintPage();
  }

  // Test hook used to build a sample zip from a synthesized buffer without touching the truck.
  async function generateFromArrayBuffer(arrayBuffer, opts){
    opts = opts || {};
    await resumeCtx();
    const ctx = audioCtx();
    const buffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const analysis = detectBeats(buffer, opts.sensitivity != null ? opts.sensitivity : 0.55);
    const show = buildShow(analysis, { preset: opts.preset || 'beats', sensitivity: opts.sensitivity, closures: !!opts.closures });
    const fseq = encodeFseq(show);
    const wav = encodeWav(buffer, show.duration);
    const zip = makeZip([
      { name: 'LightShow/lightshow.fseq', data: fseq },
      { name: 'LightShow/lightshow.wav', data: wav }
    ]);
    return {
      zip,
      analysis: { bpm: analysis.bpm, beats: analysis.beats.length, duration: analysis.duration },
      show: { frames: show.frames, step: show.step, channels: show.channels, presetUsed: show.presetUsed, duration: show.duration },
      fseq
    };
  }

  window.renderLightShow = renderLightShow;
  window.LS = {
    state: LS, detectBeats, buildShow, encodeFseq, encodeWav, makeZip,
    generateFromArrayBuffer, stopPlay, CHANNELS: C, STEP, CH
  };
})();
