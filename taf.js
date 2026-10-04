/* ==========================================================================
   MOSAIC — DRAF TAF WADB (Bandara Sultan Muhammad Salahuddin, Bima)
   Mengikuti: Peraturan BMKG No. 6/2024 + SOP Aerodrome Forecast BMKG 2025
     • validitas 12/24/30 jam, siklus 00/06/12/18 UTC, dikirim 1 jam sebelum validitas (maks. +15 menit)
     • angin (VRB <3 kt; hembusan bila ≥10 kt di atas rata²; perubahan: arah ≥60° dgn ≥10 kt, kecepatan ≥10 kt, variasi hembusan ≥10 kt dgn rata² ≥15 kt), visibilitas (pembulatan SOP), cuaca signifikan (RA/+RA/TS…), awan <5000 ft + CB/TCU
     • BECMG 1–4 jam, TEMPO (<1 jam tiap kejadian, total < setengah jendela), PROB30/40 hanya bersama TEMPO, ambang perubahan signifikan SOP
   Bahan: konsensus 4 model deterministik (ECMWF·GFS·JMA·AIFS; JMA tanpa hembusan & CAPE -> rata² 3 model lain) titik bandara + peluang ensemble gabungan + METAR WADB yang ditempel.
   Sumber "Ensemble": hujan/petir sepenuhnya dari peluang ensemble (lihat buildEnsTaf).
   INI DRAF berbasis model — wajib diperiksa/diubah senior forecaster sebelum diterbitkan.  Ekspor: window.initTaf()
   ========================================================================== */
(function(){
'use strict';
const ICAO = 'WADB', KEY_METAR = 'mosaic-metar', KEY_OUT = 'mosaic-taf-edit';
const $ = id => document.getElementById(id);
const pad = (n,w=2) => String(n).padStart(w,'0');
const KT = 1/1.852, H = 3600e3;
const avg = a => { const v = a.filter(x=>x!=null && !isNaN(x)); return v.length ? v.reduce((s,x)=>s+x,0)/v.length : null; };
const load = (k,d)=>{ try{ const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; }catch(e){ return d; } };
const save = (k,v)=>{ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} };
const esc = s => String(s).replace(/[&<>"]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const ddhh = ms => { const d = new Date(ms); return pad(d.getUTCDate()) + pad(d.getUTCHours()); };
const ddhhmm = ms => { const d = new Date(ms); return pad(d.getUTCDate()) + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + 'Z'; };
const hhmmUTC = ms => { const d = new Date(ms); return `${pad(d.getUTCDate())}/${pad(d.getUTCHours())}Z`; };
const witaStr = ms => { const d = new Date(ms + 8*H); return `${pad(d.getUTCDate())}/${pad(d.getUTCHours())}.00 WITA`; };

/* ---------------- data bandara ---------------- */
const MODEL_LABEL = { ecmwf_ifs025:'ECMWF', gfs_seamless:'GFS', jma_gsm:'JMA', icon_seamless:'ICON', ecmwf_aifs025_single:'AIFS' };
const ENSKEY = { ecmwf_ifs025:'ecmwf', ecmwf_aifs025_single:'aifs', gfs_seamless:'gefs', icon_seamless:'icon' };
let ACTIVE = null;                                // model yang dipakai (null = semua / kesepakatan)
const ACT = () => ACTIVE || AP.models;
function withModels(list, fn){ const old = ACTIVE; ACTIVE = list; try{ return fn(); } finally { ACTIVE = old; } }
let AP = null;                                   // { t:[epoch UTC ms], idx:Map, models:[...] }
function loadAirport(){
  const D = window.DET_DATA && window.DET_DATA.airport;
  if(!D || !D.time) return null;
  const t = D.time.map(s=> Date.parse(s.slice(0,16)+':00Z') - 8*H);          // waktu data = WITA -> UTC
  const idx = new Map(); t.forEach((v,i)=>idx.set(v,i));
  return { t, idx, h:D.hourly, models: window.DET_DATA.models };
}
// koreksi bias SYNOP Bima (synop_bias.js) untuk suhu, RH, kecepatan angin (km/jam) — jam WITA dari waktu data
const SB_VAR = { temperature_2m:'T', relative_humidity_2m:'RH', wind_speed_10m:'W' };
const col = (v, m, i) => {
  const a = AP.h[`${v}_${m}`]; if(!a) return null; const x = a[i]; if(x==null) return x;
  if(SB_VAR[v] && window.sbBias){ const b = window.sbBias(m, new Date(AP.t[i] + 8*H).getUTCHours()); if(b){ const c = x - b[SB_VAR[v]]; return v==='relative_humidity_2m' ? Math.max(0, Math.min(100, c)) : (v==='wind_speed_10m' ? Math.max(0, c) : c); } }
  return x;
};
const meanVar = (v, i) => avg(ACT().map(m=>col(v,m,i)));
function windAt(i){                               // vektor rata² model (kt), hembusan
  let sx=0, sy=0, n=0, s=0;
  ACT().forEach(m=>{ const sp = col('wind_speed_10m',m,i), d = col('wind_direction_10m',m,i); if(sp==null||d==null) return;
    const r = d*Math.PI/180; sx += sp*Math.sin(r); sy += sp*Math.cos(r); s += sp; n++; });
  if(!n) return null;
  const spd = Math.hypot(sx/n, sy/n)*KT, mean = s/n*KT, dir = (Math.atan2(sx,sy)*180/Math.PI+360)%360;
  const R = Math.hypot(sx/n, sy/n)/(s/n || 1);                         // konsistensi arah (0..1)
  return { dir, spd: Math.max(spd, mean*0.6), mean, R, gust: (()=>{ const g = meanVar('wind_gusts_10m', i); return g==null ? null : g*KT; })() };
}
function ensPoe(ms){                              // peluang ≥1/5/10/20 mm per 3 jam untuk slot 3-jam UTC yang memuat jam ini (gabungan, atau per model bila satu model dipilih)
  if(!window.ENS_MULTI) return null;
  const d = new Date(ms), h = d.getUTCHours(), start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h - h%3);
  const w = new Date(start + 8*H), key = `${w.getUTCFullYear()}-${pad(w.getUTCMonth()+1)}-${pad(w.getUTCDate())}T${pad(w.getUTCHours())}:00`;
  const act = ACT();
  if(act.length === 1 && typeof ensModelAt === 'function'){
    const e = ensModelAt(ENSKEY[act[0]], 'bandara', key), po = e && e.precip && e.precip.poe;
    return po && po['1']!=null ? { p1:po['1'], p5:po['5'], p10:po['10'], p20:po['20'], slot:start } : null;
  }
  if(typeof ensPooledAt !== 'function') return null;
  const p = ensPooledAt('bandara', key);
  return p && p.nm>=2 && p.poe ? { p1:p.poe['1'], p5:p.poe['5'], p10:p.poe['10'], p20:p.poe['20'], slot:start } : null;
}

// Strip "Peluang ensemble di Bandara" per slot 3 jam selama masa berlaku TAF (gabungan ±170 skenario; ⚡ = potensi petir halaman)
function ensStripHTML(start, hours){
  if(typeof ensPooledAt !== 'function' || !window.ENS_MULTI) return '';
  const bi = typeof STATION_POINTS!=='undefined' ? STATION_POINTS.findIndex(p=>p.id==='bandara') : -1;
  const hidx = typeof buildHourIndex==='function' ? buildHourIndex() : null;
  const cells = [];
  for(let ms = start - (start % (3*H)); ms < start + hours*H; ms += 3*H){
    const w = new Date(ms + 8*H), sh = w.getUTCHours();
    if(sh % 3 !== 2) continue;                                 // slot WITA 02,05,…,23
    const date = `${w.getUTCFullYear()}-${pad(w.getUTCMonth()+1)}-${pad(w.getUTCDate())}`;
    const p = ensPooledAt('bandara', `${date}T${pad(sh)}:00`);
    let ts = false;
    if(bi>=0 && hidx && typeof slotAgg==='function'){ const a = slotAgg(bi, hidx, date, sh, 'ana'); ts = !!(a && a.tsPot); }
    cells.push({ ms, sh, p, ts });
  }
  if(!cells.length) return '';
  const col = v => v==null ? 'var(--text-faint)' : (v>=0.7 ? 'var(--bad)' : (v>=0.5 ? 'var(--warn)' : (v>=0.2 ? 'var(--text-dim)' : 'var(--text-faint)')));
  const pc = v => v==null ? '—' : Math.round(v*100)+'%';
  const head = cells.map(c=>`<th style="padding:2px 6px">${pad(new Date(c.ms).getUTCHours())}Z<br><span style="font-weight:400;color:var(--text-faint)">${pad(c.sh)} WITA</span></th>`).join('');
  const row = (lab, f, tip) => `<tr><td style="text-align:left;padding:2px 6px" title="${tip}">${lab}</td>${cells.map(c=>{ const v = c.p ? f(c.p) : null; return `<td style="padding:2px 6px;color:${col(v)};${v!=null&&v>=0.5?'font-weight:700':''}">${pc(v)}</td>`; }).join('')}</tr>`;
  return `<details open><summary style="cursor:pointer;font-size:12px;color:var(--text-dim)"><b>Peluang ensemble di Bandara</b> (±170 skenario: ECMWF, AIFS, GEFS, ICON-EPS) selama masa berlaku TAF</summary>`
    + `<div class="produk-wrap"><table class="an-tbl" style="margin-top:4px;font-size:11.5px"><thead><tr><th style="text-align:left">slot 3 jam mulai</th>${head}</tr></thead><tbody>`
    + row('Hujan ≥1 mm (RA)', p=>p.poe['1'], 'peluang hujan ≥1 mm dalam 3 jam')
    + row('Hujan ≥5 mm (sedang)', p=>p.poe['5'], 'peluang hujan ≥5 mm dalam 3 jam — tanda hujan sedang/+RA')
    + row('±3 jam (≥1 mm)', p=>p.poe1w, 'peluang hujan di slot ini atau 3 jam sebelum/sesudahnya — model sering meleset beberapa jam')
    + `<tr><td style="text-align:left;padding:2px 6px" title="potensi petir: CAPE ECMWF & GFS ≥1000 J/kg + hujan model ≥2 mm/3 jam, siang–sore">⚡ potensi TS</td>${cells.map(c=>`<td style="padding:2px 6px">${c.ts?'⚡':''}</td>`).join('')}</tr>`
    + `</tbody></table></div><div class="si-sub" style="color:var(--text-faint);line-height:1.5">Panduan (sama dengan sumber Ensemble): ≥50% TEMPO, 40–49% PROB40, 30–39% PROB30. Peluang dikalibrasi dengan hujan satelit se-wilayah bila arsipnya cukup; hujan di titik bandara bisa lebih jarang dan jamnya sering meleset beberapa jam. ⚡ ±separuhnya tanpa petir — tetap perlu radar/satelit/METAR.</div></details>`;
}

/* ---------------- keadaan per jam ---------------- */
const roundVis = v => v>=9999 ? 9999 : (v<=800 ? Math.floor(v/50)*50 : (v<5000 ? Math.floor(v/100)*100 : (v<9999 ? Math.floor(v/1000)*1000 : 9999)));
function layerFrom(cover, base){
  const amt = cover>=87.5 ? 'OVC' : (cover>=50 ? 'BKN' : (cover>=25 ? 'SCT' : (cover>=12.5 ? 'FEW' : null)));
  return amt ? { amt, base } : null;
}
/* ---------------- analisis dinamika atmosfer -> syarat cuaca signifikan ----------------
   Memakai skor atmosfer yang sama dengan tabel produk "Hasil analisis" (analisis.js: window.anEnv) untuk hari WITA dari jam tersebut:
     menghambat -> syarat RA/TS diperketat ; mendukung -> dilonggarkan ; netral -> aturan dasar.
   Konvergensi 850 hPa >= 1 (x1e-5/s) di sekitar NTB menurunkan syarat CAPE untuk TS pada hari netral.
   Hanya memengaruhi hujan/petir (RA, TS, +CB/TCU, visibilitas & awan turunannya) — angin & kondisi dasar tidak diubah. */
const _atmCache = {};
function atmFor(ms, opt){
  if(!opt || !opt.atm || !window.anEnv) return { mode:'neutral', pro:0, con:0, conv:null };
  const d = new Date(ms + 8*H).toISOString().slice(0,10);
  if(_atmCache[d] && _atmCache[d].lv === !!window.__anLevels) return _atmCache[d].v;
  let e = { mode:'neutral', pro:0, con:0 }, conv = null;
  try{ e = window.anEnv(d, 'KABUPATEN BIMA') || e; }catch(x){}
  try{ const cs = window.synConvStats && window.synConvStats(d, '850'); conv = cs ? cs.conv : null; }catch(x){}
  const v = { mode:e.mode, pro:e.pro, con:e.con, conv, date:d, note:e.note||'' };
  _atmCache[d] = { lv: !!window.__anLevels, v };
  return v;
}
function atmRules(atm){
  const P = { raMm:2.5, raPoe:0.5, lightMm:0.2, lightPoe:0.5, tsCape:1000, tsMm:1, tsVotes:2, tsPoe:0.35, tsPoeCape:600 };
  if(atm.mode==='dry') Object.assign(P, { raMm:3.5, raPoe:0.6, lightMm:0.5, lightPoe:0.6, tsCape:1000, tsMm:3, tsVotes:3, tsPoe:0.5, tsPoeCape:800 });
  else if(atm.mode==='wet') Object.assign(P, { raMm:2.0, raPoe:0.4, lightMm:0.2, lightPoe:0.4, tsCape:800, tsMm:0.5, tsVotes:2, tsPoe:0.25, tsPoeCape:500 });
  else if(atm.conv!=null && atm.conv>=1) Object.assign(P, { tsCape:800 });         // netral tetapi angin mengumpul di sekitar NTB
  return P;
}
function stateAt(ms, opt, noClim, force){          // force: 0 = tanpa hujan; 0.5/1/2/3 = hujan ditentukan pemanggil (sumber Ensemble)
  const i = AP.idx.get(ms); if(i==null) return null;
  const j = i+1;                                                   // precip Open-Meteo = jam sebelumnya -> jam [i,i+1) = nilai di i+1
  const w = windAt(i) || { dir:0, spd:0, mean:0, R:1, gust:null };
  const rain = meanVar('precipitation', j) ?? 0;
  const cape = meanVar('cape', i) ?? 0, T = meanVar('temperature_2m', i), Td = meanVar('dew_point_2m', i), RH = meanVar('relative_humidity_2m', i) ?? 70;
  const sm = v => avg([i-1,i,i+1].map(k=> (k>=0 && k<AP.t.length) ? meanVar(v,k) : null));      // haluskan 3 jam agar awan tidak berkedip
  const cl = sm('cloud_cover_low') ?? 0, cm = sm('cloud_cover_mid') ?? 0;
  const codes = ACT().map(m=>col('weather_code', m, j)).filter(c=>c!=null);
  const tsVotes = codes.filter(c=>c>=95).length;
  const poe = ensPoe(ms);
  // --- cuaca signifikan ---
  // --- penyesuaian oleh analisis dinamika atmosfer (skor atmosfer hari WITA itu untuk wilayah Bima) ---
  const atm = atmFor(ms, opt);
  const P = atmRules(atm);
  let cls = 0, wx = '';                                           // 0 tidak ada, 0.5 ringan, 1 RA, 2 +RA, 3 TSRA
  if(rain >= 7.6 || (poe && poe.p20>=0.5)) cls = 2;
  else if(rain >= P.raMm || (poe && poe.p5>=P.raPoe)) cls = 1;
  else if(rain >= P.lightMm || (poe && poe.p1>=P.lightPoe)) cls = 0.5;
  let ts = (cape>=P.tsCape && rain>=P.tsMm) || tsVotes>=P.tsVotes || (poe && poe.p10>=P.tsPoe && cape>=P.tsPoeCape);
  if(ts) cls = Math.max(cls, 3);
  if(force!=null){ cls = force; ts = force===3; }
  wx = cls===3 ? 'TSRA' : cls===2 ? '+RA' : cls===1 ? 'RA' : (cls===0.5 && (opt.light || force!=null)) ? '-RA' : '';
  // --- visibilitas ---
  let vis = 9999, br = false;
  if(cls===3) vis = 4000; else if(cls===2) vis = 3000; else if(cls===1) vis = 5000; else if(cls===0.5) vis = 8000;
  if(!cls && RH>=96 && w.spd<4){ vis = 5000; br = true; }
  const gv = (AP.h['visibility_gfs_seamless'] && ACT().includes('gfs_seamless')) ? AP.h['visibility_gfs_seamless'][i] : null;
  if(gv!=null && gv<4500 && force!==0) vis = Math.min(vis, gv);
  vis = roundVis(vis);
  if(br && !wx) wx = 'BR';
  // --- awan ---
  const lclRaw = (T!=null && Td!=null) ? Math.round(125*Math.max(0,T-Td)*3.281/100)*100 : 2000;                       // LCL = 125 m x (T - Td), pembulatan 100 ft
  const lcl = cls>=1 ? Math.min(3500, Math.max(700, lclRaw)) : Math.min(3500, Math.max(1500, lclRaw));              // hujan/TS: dasar awan boleh turun (lantai 700 ft); cuaca baik: min 1500 ft
  let coverLow = cl; if(cls>=1) coverLow = Math.max(coverLow, 60); else if(cls===0.5) coverLow = Math.max(coverLow, 30);
  const layers = [];
  const L1 = layerFrom(coverLow, lcl); if(L1) layers.push(L1);
  let conv = null;
  if(ts) conv = { amt: cls>=2 ? 'SCT' : 'FEW', base: lcl, type:'CB' };
  else if(cape>=800 && rain>=0.5 && force==null) conv = { amt:'FEW', base: lcl, type:'TCU' };
  const ceil = (()=>{ const c = layers.find(l=>l.amt==='BKN'||l.amt==='OVC'); return c ? c.base : 99999; })();
  const st = { ms, w, wx, cls, vis, layers, conv, ceil, cape, rain, poe, T, Td, RH, ts };
  st.atm = atm.mode;
  return noClim ? st : applyClim(st);
}

/* ---------------- METAR ---------------- */
const KEY_DB = 'mosaic-metar-db';
function parseMetarLine(line){
  const ln = line.replace(/=/g,'').trim().split(/\s+/), r = { raw: ln.join(' '), layers:[], wx:[], vis:null, w:null };
  ln.forEach(tk=>{
    let m;
    if((m = tk.match(/^(\d{2})(\d{2})(\d{2})Z$/))) r.t = { d:+m[1], h:+m[2], m:+m[3] };
    else if((m = tk.match(/^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT$/))) r.w = { dir: m[1]==='VRB' ? null : +m[1], spd:+m[2], gust: m[3]?+m[3]:null };
    else if(tk==='CAVOK'){ r.vis = 9999; r.cavok = true; }
    else if(/^\d{4}$/.test(tk) && r.vis==null) r.vis = +tk;
    else if((m = tk.match(/^(FEW|SCT|BKN|OVC)(\d{3})(CB|TCU)?$/))) r.layers.push({ amt:m[1], base:+m[2]*100, type:m[3]||null });
    else if(/^(NSC|SKC|NCD)$/.test(tk)) r.nsc = true;
    else if(/^[+-]?(VC)?(TS|SH|DZ|RA|BR|HZ|FG|FU|SQ|GR)+$/.test(tk)) r.wx.push(tk);
    else if((m = tk.match(/^(M?\d{2})\/(M?\d{2})$/))) r.temp = m[1], r.dew = m[2];
  });
  return r;
}
function inferMs(t, ref){                          // tanggal+jam tanpa bulan -> epoch terdekat (<= ref+2 jam)
  const d = new Date(ref); let best = null;
  [-1,0,1].forEach(dm=>{ const c = Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+dm, t.d, t.h, t.m); if(c <= ref + 2*H && (best==null || c > best)) best = c; });
  return best;
}
function parseMetarAll(txt, ref){                  // semua baris METAR/SPECI WADB di kotak
  const out = [];
  txt.split(/\n+/).map(l=>l.trim()).filter(l=>/\b(METAR|SPECI)\b/.test(l) && new RegExp('\\b'+ICAO+'\\b').test(l)).forEach(l=>{
    const r = parseMetarLine(l); if(!r.t) return;
    r.ms = inferMs(r.t, ref); if(r.ms!=null) out.push(r);
  });
  return out;
}
function parseMetar(txt){ const a = parseMetarAll(txt, Date.now()); return a.length ? a[a.length-1] : null; }
const loadDB = () => load(KEY_DB, []);
function mergeDB(list){
  const db = loadDB(), key = m => m.ms + '|' + m.raw, have = new Set(db.map(key));
  list.forEach(m=>{ if(!have.has(key(m))){ db.push(m); have.add(key(m)); } });
  const cut = Date.now() - 45*24*H, keep = db.filter(m=>m.ms >= cut).sort((a,b)=>a.ms-b.ms);
  save(KEY_DB, keep); return keep;
}
let CLIM = null;                                    // klimatologi lokal dari METAR beberapa hari
function computeClim(db, now){
  const rows = db.filter(m=>m.ms >= now - 14*24*H && m.ms <= now + H);
  const days = new Set(rows.map(m=>Math.floor(m.ms/(24*H))));
  if(days.size < 3) return null;
  const byHour = {};
  rows.forEach(m=>{ const hh = new Date(m.ms).getUTCHours(); (byHour[hh] = byHour[hh] || []).push(m); });
  const out = { days: days.size, n: rows.length, byHour: {}, tsDays: {}, from: rows[0].ms, to: rows[rows.length-1].ms };
  Object.keys(byHour).forEach(hh=>{
    const arr = byHour[hh], nd = new Set(arr.map(m=>Math.floor(m.ms/(24*H)))).size; if(nd < 3) return;
    const ws = arr.filter(m=>m.w), spd = ws.map(m=>m.w.spd).sort((a,b)=>a-b);
    let sx=0, sy=0, sw=0, nd2=0;
    ws.forEach(m=>{ if(m.w.dir!=null){ const r = m.w.dir*Math.PI/180; sx += m.w.spd*Math.sin(r); sy += m.w.spd*Math.cos(r); sw += m.w.spd; nd2++; } });
    const R = sw ? Math.hypot(sx/nd2, sy/nd2)/(sw/nd2) : 0;
    const bad = arr.filter(m=>m.vis!=null && m.vis < 9000), tokens = {};
    bad.forEach(m=>m.wx.forEach(t=>{ const k = /BR|HZ|FG|FU/.exec(t); if(k) tokens[k[0]] = (tokens[k[0]]||0)+1; }));
    const tok = Object.keys(tokens).sort((a,b)=>tokens[b]-tokens[a])[0] || null;
    out.byHour[hh] = { n: nd, spd: spd.length ? spd[Math.floor(spd.length/2)] : 0, dir: nd2 ? (Math.atan2(sx,sy)*180/Math.PI+360)%360 : null, R,
      visShare: bad.length/arr.length, visMed: bad.length ? bad.map(m=>m.vis).sort((a,b)=>a-b)[Math.floor(bad.length/2)] : null, tok };
  });
  for(let slot=0; slot<24; slot+=3){
    const ds = new Set(rows.filter(m=>{ const h = new Date(m.ms).getUTCHours(); return h>=slot && h<slot+3 && m.wx.some(t=>/TS/.test(t)); }).map(m=>Math.floor(m.ms/(24*H))));
    out.tsDays[slot] = ds.size;
  }
  return out;
}
function applyClim(s){
  if(!CLIM) return s;
  const hh = new Date(s.ms).getUTCHours(), c = CLIM.byHour[hh]; if(!c) return s;
  const lam = c.n >= 5 ? 0.5 : 0.35, w = s.w;
  const mv = [w.spd*Math.sin(w.dir*Math.PI/180), w.spd*Math.cos(w.dir*Math.PI/180)];
  let nw;
  if(c.dir!=null && c.R >= 0.5){
    const ov = [c.spd*Math.sin(c.dir*Math.PI/180), c.spd*Math.cos(c.dir*Math.PI/180)];
    const vx = (1-lam)*mv[0] + lam*ov[0], vy = (1-lam)*mv[1] + lam*ov[1];
    nw = { dir:(Math.atan2(vx,vy)*180/Math.PI+360)%360, spd: Math.max(Math.hypot(vx,vy), (1-lam)*w.spd + lam*c.spd*0.8), mean:w.mean, R: Math.max(w.R, 0.5), gust:w.gust };
  } else nw = Object.assign({}, w, { spd: (1-lam)*w.spd + lam*c.spd });
  const o = Object.assign({}, s, { w: nw, climHour: hh });
  if(c.tok && c.visShare >= 0.5 && c.visMed!=null && o.vis >= 9999 && o.cls < 1){ o.vis = roundVis(c.visMed); if(!o.wx) o.wx = c.tok; }
  return o;
}
function metarState(mt, base){                      // METAR -> bentuk keadaan jam yang sama
  const wxs = mt.wx.join(' '); const ts = /TS/.test(wxs);
  const cls = ts ? 3 : /\+RA|\+SHRA/.test(wxs) ? 2 : /(?<![+-])(RA|SHRA)/.test(wxs) ? 1 : /-RA|-SHRA|DZ/.test(wxs) ? 0.5 : 0;
  const conv = mt.layers.find(l=>l.type); const low = mt.layers.filter(l=>!l.type && l.base<5000);
  const w = mt.w ? { dir: mt.w.dir==null ? base.w.dir : mt.w.dir, spd: mt.w.spd, mean: mt.w.spd, R: mt.w.dir==null ? 0 : 1, gust: mt.w.gust } : base.w;
  return Object.assign({}, base, { w, vis: mt.vis!=null ? roundVis(mt.vis) : base.vis,
    cls, wx: ts ? 'TSRA' : cls===2 ? '+RA' : cls===1 ? 'RA' : cls===0.5 ? '-RA' : (/BR/.test(wxs) ? 'BR' : ''),
    layers: low.slice(0,3), conv: conv ? { amt:conv.amt, base:conv.base, type:conv.type } : null,
    ceil: (()=>{ const c = low.find(l=>l.amt==='BKN'||l.amt==='OVC'); return c ? c.base : 99999; })(), fromMetar:true, ts });
}

/* ---------------- kriteria perubahan signifikan (SOP 2025, butir 11.i) ---------------- */
const VIS_T = [150,350,600,800,1500,3000,5000], CIG_T = [100,200,500,1000,1500];
const bucket = (v, T) => T.filter(t=>v>=t).length;
function dirDiff(a,b){ const d = Math.abs(a-b)%360; return d>180 ? 360-d : d; }
function signif(a, b, opt){
  const why = [];
  const as = Math.round(a.w.spd), bs = Math.round(b.w.spd);
  if(dirDiff(a.w.dir, b.w.dir)>=60 && (as>=10 || bs>=10) && a.w.R>0.35 && b.w.R>0.35) why.push('arah angin');
  if(Math.abs(as-bs)>=10) why.push('kecepatan angin');
  // SOP 11.i.1.c: variasi hembusan (gust - rata²) berubah >=10 kt DAN kecepatan rata² sebelum/sesudah >=15 kt
  if(Math.abs(gustVar(a) - gustVar(b)) >= 10 && Math.max(as, bs) >= 15) why.push('hembusan');
  if(bucket(a.vis, VIS_T) !== bucket(b.vis, VIS_T)) why.push('visibilitas');
  const cls = x => opt.light ? x.cls : (x.cls===0.5 ? 0 : x.cls);
  if(cls(a) !== cls(b)) why.push('cuaca');
  if(bucket(a.ceil, CIG_T) !== bucket(b.ceil, CIG_T)) why.push('dasar awan');
  const low = x => x.layers.some(l=>(l.amt==='BKN'||l.amt==='OVC') && l.base<1500);
  if(low(a) !== low(b)) why.push('jumlah awan');
  // SOP 11.i.4.a: tinggi dasar LAPISAN TERENDAH (berapa pun jumlahnya, termasuk CB/TCU) melewati 100/200/500/1000 (1500) ft
  if(bucket(lowBase(a), CIG_T) !== bucket(lowBase(b), CIG_T)) why.push('dasar awan terendah');
  if(!!a.conv !== !!b.conv || (a.conv && b.conv && a.conv.type !== b.conv.type)) why.push('CB/TCU');
  return why;
}
const gustVar = s => (s.w.gust!=null) ? Math.max(0, s.w.gust - s.w.spd) : 0;
const lowBase = s => { const b = s.layers.map(l=>l.base).concat(s.conv ? [s.conv.base] : []); return b.length ? Math.min(...b) : 99999; };
function gustOf(s){ const g = s.w.gust; return (g!=null && g - s.w.spd >= 10 && g >= 15) ? Math.round(g) : null; }

/* ---------------- penyandian ---------------- */
function windCode(w){
  const spd = Math.round(w.spd), g = gustOf({ w });
  if(spd === 0) return '00000KT';
  const vrb = spd < 3 || w.R < 0.25;
  const d = vrb ? 'VRB' : pad(Math.round(w.dir/10)*10 % 360 || 360, 3);
  return d + pad(Math.min(spd,99)) + (g ? 'G' + pad(g) : '') + 'KT';
}
const baseCode = b => pad(Math.round(b/100), 3);
function cloudCodes(s){
  const out = s.layers.slice(0,3).map(l=>l.amt + baseCode(l.base));
  if(s.conv && !(s.layers.some(l=>l.base===s.conv.base && false))) out.push(s.conv.amt + baseCode(s.conv.base) + s.conv.type);
  return out;
}
function wxCodes(s){ return s.wx ? [s.wx] : []; }
function weatherBlock(s, opt, forceFull){
  const cav = s.vis>=9999 && !s.wx && !s.layers.length && !s.conv;
  if(cav) return ['CAVOK'];
  const c = cloudCodes(s);
  const wxs = wxCodes(s);
  const parts = [String(s.vis).padStart(4,'0')];
  if(wxs.length) parts.push(...wxs);
  parts.push(...(c.length ? c : ['NSC']));
  return parts;
}
/* ---------------- susun TAF ---------------- */
/* ---------------- sumber "Ensemble" ----------------
   Angin, visibilitas, awan = kesepakatan 4 model (tanpa hujan) + METAR, disusun dengan aturan yang sama (BECMG/TEMPO).
   Hujan/petir = hanya dari peluang ensemble (>=1 mm/3 jam, terkalibrasi) per slot 3 jam: >=50% TEMPO, 40–49% PROB40 TEMPO,
   30–39% PROB30 TEMPO, di bawah itu tidak ditulis. TS hanya bila CAPE 4 model pada slot itu juga mendukung.
   Cek awal bandara vs SYNOP Bima (27 Nov–13 Des 2026): <30% -> hujan 2%; >=30% -> 33–50% (sampel masih sedikit). */
const ENS_STEPS = [[50,'TEMPO',null], [40,'PROB',40], [30,'PROB',30]];
function ensRainGroups(start, hours, opt){
  const out = [], missing = [], byHour = [];
  for(let k=0;k<hours;){
    const e = ensPoe(start + k*H);
    let n = 1; while(k+n < hours && (start + (k+n)*H) % (3*H) !== 0) n++;       // jam-jam sisa slot 3 jam ini
    if(!e || e.p1==null){ for(let j=k;j<k+n;j++) missing.push(new Date(start + j*H).getUTCHours()); k += n; continue; }
    const pc = Math.round(e.p1*100), step = ENS_STEPS.find(x=>pc >= x[0]);
    if(step){
      const hrs = Array.from({ length:n }, (_,j)=> start + (k+j)*H);
      const cape = Math.max(...hrs.map(ms=>meanVar('cape', AP.idx.get(ms)) ?? 0));
      const ts = cape >= atmRules(atmFor(hrs[0], opt)).tsCape;
      const cls = ts ? 3 : (e.p20>=0.5 ? 2 : ((opt.light && e.p5!=null && e.p5<0.2) ? 0.5 : 1));
      const g = { type:step[1], pct:step[2], from:k, to:k+n, cls, p1:pc };
      const last = out[out.length-1];
      if(last && last.to===g.from && last.type===g.type && last.pct===g.pct && last.cls===g.cls){ last.to = g.to; last.p1 = Math.max(last.p1, pc); }
      else out.push(g);
    }
    for(let j=k;j<k+n;j++) byHour[j] = pc;
    k += n;
  }
  return { groups:out, missing, byHour };
}
// kelompok angin/awan (BECMG) tidak boleh menutupi jendela hujan: dicarikan jam kosong terdekat, bila tidak ada jendela hujan dibelah
function mergeGroups(dry, rain, hours){
  const hit = (a, b, list) => list.some(x=> a < x.to && b > x.from);
  const placed = [];
  dry.forEach(g=>{
    if(hit(g.from, g.to, rain) || hit(g.from, g.to, placed)){
      let found = null;
      for(const d of [0,-1,1,-2,2,-3,3]) for(const len of [2,1]){
        const a = g.from + d, b = a + len;
        if(!found && a >= 0 && b <= hours && !hit(a, b, rain) && !hit(a, b, placed)) found = [a, b];
      }
      if(found){ g.from = found[0]; g.to = found[1]; }
      else {
        g.to = Math.min(hours, g.from + 1);
        rain = rain.flatMap(r=> !hit(g.from, g.to, [r]) ? [r] : [Object.assign({}, r, { to:g.from }), Object.assign({}, r, { from:g.to })].filter(x=>x.to > x.from));
      }
    }
    placed.push(g);
  });
  return placed.concat(rain).sort((a,b)=>a.from-b.from);
}
function buildEnsTaf(start, hours, opt, metar){
  const res = buildTaf(start, hours, opt, metar, 0); if(res.err) return res;
  const E = ensRainGroups(start, hours, opt);
  if(E.missing.length === hours) return { err:'Peluang ensemble bandara belum tersedia untuk masa berlaku ini — tunggu pembaruan data atau pilih sumber lain.' };
  const rain = E.groups.map(g=>{
    const st = repr(Array.from({ length:g.to-g.from }, (_,j)=> stateAt(start + (g.from+j)*H, opt, false, g.cls)));
    return Object.assign(g, { st });
  });
  const groups = mergeGroups(res.groups, rain, hours);
  groups.forEach(g=>{ if(g.p1!=null){ const prev = res.S[g.from]; g.prev = prev; g.st = Object.assign({}, g.st, { w: prev.w }); } });
  res.groups = groups;
  res.ensHour = E.byHour;
  res.notes.push('Hujan/petir dari peluang ensemble (≥50% TEMPO, 40–49% PROB40, 30–39% PROB30); angin, visibilitas, dan awan dari kesepakatan 4 model.');
  if(E.missing.length) res.notes.push(`PERHATIAN: peluang ensemble tidak tersedia pada ${ranges(E.missing)} — hujan pada jam itu belum dinilai.`);
  return res;
}
function buildTaf(start, hours, opt, metar, force){
  const S = [];
  for(let k=0;k<hours;k++){ const s = stateAt(start + k*H, opt, false, force); if(!s) return { err:`Data model bandara tidak mencakup ${witaStr(start + k*H)} — tunggu pembaruan data.` }; S.push(s); }
  const notes = [];
  if(metar){
    const age = (start - metar.ms)/H;
    if(age <= 3.5 && age >= -1){ const ms = metarState(metar, S[0]); S[0] = Object.assign({}, ms, { ms:S[0].ms }); S[1] = Object.assign({}, metarState(metar, S[1]), { ms:S[1].ms });
      notes.push(`Kondisi awal mengikuti ${metar.raw.slice(0,90)} (2 jam pertama), lalu mengikuti konsensus model.`); }
    else notes.push('METAR yang ditempel terlalu lama/di luar jendela penerbitan — tidak dipakai.');
  }
  // keadaan awal = median 3 jam pertama
  const ref0 = S[0].fromMetar ? S[0] : repr(S.slice(0,3));
  const groups = [];
  let ref = ref0, h = 1, lastBecmgTo = 0;
  while(h < hours){
    const why = signif(ref, S[h], opt);
    if(!why.length){ h++; continue; }
    let r = h;                                                         // rentang datar: jam-jam yang mirip S[h] (toleransi celah 1 jam)
    while(r+1 < hours){
      if(!signif(S[h], S[r+1], opt).length) r++;
      else if(r+2 < hours && !signif(S[h], S[r+2], opt).length) r += 2;
      else break;
    }
    const L = r - h + 1, st = repr(S.slice(h, r+1));
    const returns = r+1 < hours && !signif(ref, S[r+1], opt).length;   // kembali ke keadaan semula setelah rentang ini
    // Jenis kejadian menentukan kelompok (bukan hanya durasi):
    //   TEMPO = fluktuasi SEMENTARA yang kembali ke keadaan semula / berakhir sebelum TAF selesai; khas cuaca konvektif (TS, hujan, CB/TCU) yang datang-pergi.
    //   BECMG = perubahan kondisi umum yang BERTAHAN (angin berganti arah, kabut/asap, awan rendah menetap, hujan berkepanjangan >4 jam).
    const convective = st.cls >= 1 || st.ts || (st.conv && st.conv.type);
    const temporary = (returns || r+1 >= hours) && (L <= 2 || (convective && L <= 4));
    if(temporary){                                                     // TEMPO (jendela > 2x durasi agar total < setengah periode, sesuai SOP)
      const win = Math.max(2*L+1, 3);
      let from = Math.max(0, h-1), to = Math.min(hours, from + win);
      if(to - from < win) from = Math.max(0, to - win);
      groups.push({ type:'TEMPO', from, to, st, prev:ref, why, L });
    } else {                                                           // perubahan bertahan -> BECMG 2 jam (1–4 jam menurut SOP)
      let from = Math.max(lastBecmgTo, h-1), to = Math.min(hours, Math.max(from+1, h+1));
      if(from >= hours) break;
      groups.push({ type:'BECMG', from, to, st, prev:ref, why });
      lastBecmgTo = to; ref = st;
    }
    h = r+1;
  }
  // PROB30/40 hanya ditulis pada sumber Ensemble (buildEnsTaf); sumber model deterministik tetap BECMG & TEMPO.
  groups.sort((a,b)=>a.from-b.from || (a.type==='PROB') - (b.type==='PROB'));
  // SOP: hindari periode kelompok perubahan yang tumpang tindih -> rapikan berurutan
  for(let k=1;k<groups.length;k++){
    const pv = groups[k-1], g = groups[k];
    if(g.from < pv.to){
      if(pv.type==='TEMPO' && g.from > pv.from) pv.to = g.from;                       // jendela TEMPO dipotong di awal kelompok berikutnya
      else { g.from = pv.to; if(g.to <= g.from) g.to = Math.min(hours, g.from + 1); }   // kelompok berikutnya digeser
    }
  }
  for(let k=groups.length-1;k>=0;k--) if(groups[k].from >= hours || groups[k].to <= groups[k].from) groups.splice(k,1);
  return { S, groups, ref0, notes };
}
function repr(arr){                      // keadaan representatif untuk satu rentang jam: unsur terburuk/terpenting
  const sp = avg(arr.map(x=>x.w.spd)), sx = avg(arr.map(x=>Math.sin(x.w.dir*Math.PI/180))), cx = avg(arr.map(x=>Math.cos(x.w.dir*Math.PI/180)));
  const gmax = Math.max(...arr.map(x=>x.w.gust==null ? 0 : x.w.gust));
  const worst = arr.reduce((m,x)=> x.cls>m.cls ? x : m, arr[0]);                 // cuaca terberat
  const cover = x => x.layers.reduce((t,l)=>Math.max(t, {FEW:1,SCT:3,BKN:5,OVC:8}[l.amt]), 0);
  const cloudy = arr.reduce((m,x)=> cover(x)>cover(m) ? x : m, arr[0]);          // lapisan awan terpadat
  const convS = arr.find(x=>x.conv && x.conv.type==='CB') || arr.find(x=>x.conv) || null;
  const o = Object.assign({}, worst);
  o.vis = Math.min(...arr.map(x=>x.vis));
  o.layers = worst.cls>=1 ? worst.layers : cloudy.layers;
  o.conv = convS ? convS.conv : null;
  o.ceil = Math.min(...arr.map(x=>x.ceil));
  o.w = { dir:(Math.atan2(sx,cx)*180/Math.PI+360)%360, spd:sp, mean:sp, R:Math.hypot(sx,cx), gust: gmax>0 ? gmax : null };
  return o;
}
function formatTaf(res, start, hours, issue, opt){
  const end = start + hours*H, L = [];
  const ref0 = res.ref0;
  let head = `TAF ${ICAO} ${ddhhmm(issue)} ${ddhh(start)}/${ddhh(end)} ${windCode(ref0.w)} `;
  head += weatherBlock(ref0, opt).join(' ');
  if(opt.tx){
    const T = res.S.map(s=>s.T), mx = Math.max(...T), mn = Math.min(...T), im = T.indexOf(mx), in_ = T.indexOf(mn);
    const tc = v => (v<0 ? 'M' : '') + pad(Math.abs(Math.round(v)));
    head += ` TX${tc(mx)}/${ddhh(res.S[im].ms)}Z TN${tc(mn)}/${ddhh(res.S[in_].ms)}Z`;
  }
  L.push(head);
  res.groups.forEach(g=>{
    const a = start + g.from*H, b = start + g.to*H, per = `${ddhh(a)}/${ddhh(b)}`;
    const prev = g.prev, s = g.st;
    const elems = { wind: signifWind(prev, s), wx: true };
    const wxChanged = prev.vis !== s.vis || prev.wx !== s.wx || cloudCodes(prev).join()!==cloudCodes(s).join();
    let body = '';
    if(elems.wind) body += windCode(s.w) + ' ';
    if(wxChanged || g.type==='PROB'){
      const wb = weatherBlock(s, opt);
      if(!s.wx && prev.wx){ const i = wb.indexOf(String(s.vis).padStart(4,'0')); if(i>=0) wb.splice(i+1, 0, 'NSW'); }
      body += wb.join(' ');
    } else if(!elems.wind) body += weatherBlock(s, opt).join(' ');
    const lead = g.type==='PROB' ? `PROB${g.pct} TEMPO ${per}` : `${g.type} ${per}`;
    L.push(`${lead} ${body.trim()}`);
  });
  L[L.length-1] += '=';
  return L.join('\n');
}
// angin dicantumkan di kelompok perubahan hanya bila berubah signifikan menurut SOP (≥60° dengan ≥10 kt, ≥10 kt, atau hembusan)
function signifWind(a,b){
  const as = Math.round(a.w.spd), bs = Math.round(b.w.spd), both = a.w.R>0.35 && b.w.R>0.35;
  return (both && dirDiff(a.w.dir,b.w.dir)>=60 && (as>=10 || bs>=10)) || Math.abs(as-bs)>=10 || (Math.abs(gustVar(a)-gustVar(b))>=10 && Math.max(as,bs)>=15);
}
/* ---------------- pemeriksa aturan SOP ---------------- */
function checkTaf(txt, hours){
  const res = [], ok = (c,msg)=> res.push({ ok:!!c, msg });
  const t = txt.trim();
  ok(/^TAF (AMD |COR )?WADB \d{6}Z \d{4}\/\d{4} /.test(t), 'Awalan "TAF WADB DDHHMMZ Y1Y1G1G1/Y2Y2G2G2" benar');
  ok(/=$/.test(t), 'Diakhiri tanda sama dengan (=)');
  const m = t.match(/ (\d{2})(\d{2})\/(\d{2})(\d{2}) /);
  if(m){ const dur = ((+m[3] - +m[1] + 31) % 31)*24 + (+m[4] - +m[2]); ok([12,24,30].includes(dur), `Validitas ${dur} jam (harus 12/24/30)`); ok([0,6,12,18].includes(+m[2]), 'Validitas dimulai 00/06/12/18 UTC'); }
  const lines = t.split('\n');
  const first = lines[0];
  ok(/ (VRB|\d{3})\d{2}(G\d{2,3})?KT /.test(first), 'Kelompok angin dddff(Gff)KT ada');
  ok(/ (CAVOK|\d{4} )/.test(first), 'Visibilitas / CAVOK ada');
  const wxn = (first.match(/ ([+-]?(TS|RA|SH|BR|FG|HZ|SQ)+)/g) || []).length; ok(wxn <= 3, 'Cuaca signifikan ≤ 3 kelompok');
  const lay = (first.match(/(FEW|SCT|BKN|OVC)\d{3}(?!CB|TCU)/g) || []).length; ok(lay <= 3, 'Lapisan awan ≤ 3 (CB/TCU tambahan)');
  ok(!/CAVOK.*(FEW|SCT|BKN|OVC|NSC)/.test(first), 'CAVOK tidak dipadu dengan awan');
  let overlap = false, prev = null;
  lines.slice(1).forEach(l=>{
    const g = l.match(/^(?:PROB(30|40) TEMPO|BECMG|TEMPO|FM) ?(\d{4})\/(\d{4})/);
    if(!g) return;
    const a = +g[2], b = +g[3], len = ((b%100) - (a%100) + (Math.floor(b/100)-Math.floor(a/100))*24);
    if(/^BECMG/.test(l)) ok(len>=1 && len<=4, `BECMG ${g[2]}/${g[3]} lamanya ${len} jam (1–4)`);
    if(/^PROB/.test(l)) ok(/^PROB(30|40) TEMPO/.test(l), `PROB${g[1]} dipasangkan dengan TEMPO`);
    if(/^TEMPO|^PROB/.test(l)) ok(len>=1, `TEMPO ${g[2]}/${g[3]} jendela valid`);
    if(prev && !/^PROB/.test(l) && a < prev.b && !/^PROB/.test(prev.l) ) overlap = true;
    prev = { a, b, l };
  });
  ok(!overlap, 'Tidak ada kelompok perubahan yang tumpang tindih');
  ok(!/PROB(?!30|40)/.test(t) && !/PROB(30|40) (BECMG|FM)/.test(t), 'PROB hanya 30/40 dan tidak dengan BECMG/FM');
  return res;
}

/* ---------------- UI ---------------- */
function cycles(){
  const now = Date.now(), out = [];
  let t = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate(), 0);
  for(let k=-1; out.length<8; k++){ const s = t + k*6*H; if(s - 0.75*H > now - 6*H) out.push(s); if(k>20) break; }
  return out;
}
function defaultCycle(list){ const now = Date.now(); return list.find(s=> s - 0.75*H > now) || list[0]; }
function latestMetar(db, start){                    // METAR terbaru yang masih relevan (<= 3,5 jam sebelum validitas)
  const c = db.filter(m=>m.ms <= start + 30*60e3).sort((x,y)=>y.ms-x.ms)[0];
  return c && (start - c.ms)/H <= 3.5 ? c : null;
}
function ranges(hs){                                // daftar jam -> "05–07Z, 10Z"
  if(!hs.length) return '';
  const out = []; let a = hs[0], b = hs[0];
  hs.slice(1).forEach(h=>{ if(h === b+1 || (b===23 && h===0)) b = h; else { out.push([a,b]); a = b = h; } });
  out.push([a,b]);
  return out.map(([x,y])=> x===y ? pad(x)+'Z' : pad(x)+'–'+pad(y)+'Z').join(', ');
}
function agreementHTML(start, hours, opt, src){
  const N = AP.models.length;
  const per = AP.models.map(m=>withModels([m], ()=>Array.from({ length:hours }, (_,k)=>stateAt(start + k*H, opt, true))));
  const lab = c => c===3 ? 'TS' : c===2 ? '+RA' : c===1 ? 'RA' : c===0.5 ? '–' : '·';
  const bg = c => c===3 ? '#e7b3a8' : c===2 ? '#f0c9a5' : c===1 ? '#f6dcb0' : c===0.5 ? '#eef3d0' : 'transparent';
  const hrs = Array.from({ length:hours }, (_,k)=> new Date(start + k*H).getUTCHours());
  const rows = AP.models.map((m,mi)=>`<tr><td style="text-align:left"><b${src===m?' style="color:var(--accent)"':''}>${MODEL_LABEL[m]||m}${src===m?' ◀':''}</b></td>${per[mi].map(s=>`<td style="background:${bg(s.cls)};padding:2px 3px">${lab(s.cls)}</td>`).join('')}</tr>`).join('');
  const splitHrs = [], windHrs = [];
  const agr = Array.from({ length:hours }, (_,k)=>{
    const n = per.filter(P=>P[k].cls >= 1).length;
    if(n>0 && n<N) splitHrs.push(hrs[k]);
    return n===0 || n===N ? `<td style="color:#2f7d5a;padding:2px 3px">✓</td>` : `<td style="color:var(--warn);font-weight:700;padding:2px 3px" title="${n} dari ${N} model menunjukkan hujan sedang/petir">*${n}/${N}</td>`;
  }).join('');
  const wag = Array.from({ length:hours }, (_,k)=>{
    const ref = withModels(null, ()=>stateAt(start + k*H, opt, true)).w;
    const act = per.map(P=>P[k].w).filter(w=>w.spd >= 6);
    const bad = act.length >= 2 && act.some(w=>dirDiff(w.dir, ref.dir) > 60);
    if(bad) windHrs.push(hrs[k]);
    return bad ? `<td style="color:var(--warn);font-weight:700;padding:2px 3px" title="arah angin antar model berbeda >60°">*</td>` : `<td style="color:#2f7d5a;padding:2px 3px">✓</td>`;
  }).join('');
  const sum = [];
  sum.push(splitHrs.length ? `Hujan sedang/petir: model <b>tidak sepakat</b> pada ${ranges(splitHrs)} (${splitHrs.length} jam)` : 'Hujan sedang/petir: model sepakat sepanjang periode');
  sum.push(windHrs.length ? `Arah angin berbeda >60° antar model pada ${ranges(windHrs)}` : 'Arah angin: model sepakat');
  return `<details open><summary style="cursor:pointer;font-size:12px;color:var(--text-dim)">Kesepakatan model per jam (UTC)</summary>
    <div class="produk-wrap" style="margin-top:6px"><table class="an-tbl" style="font-size:10.5px"><thead><tr><th></th>${hrs.map(h=>`<th style="padding:2px 3px">${pad(h)}</th>`).join('')}</tr></thead><tbody>${rows}
      <tr><td style="text-align:left"><b>Hujan/petir</b></td>${agr}</tr><tr><td style="text-align:left"><b>Arah angin</b></td>${wag}</tr></tbody></table></div>
    <div class="si-sub" style="margin-top:4px;line-height:1.5">${sum.join('<br>')}<br><span class="dim">· = tanpa hujan signifikan, – = hujan ringan, RA / +RA = sedang / lebat, TS = petir. <b>*n/N</b> = hanya n dari N model menunjukkan hujan sedang/petir. ◀ = model yang dipakai menyusun TAF.</span></div></details>`;
}
function compareHTML(start, hours, opt, metar, cur){
  const items = [{ k:'avg', lab:`Kesepakatan ${AP.models.length} model`, list:null }, { k:'ens', lab:'Ensemble (peluang hujan)', list:null }].concat(AP.models.map(m=>({ k:m, lab:MODEL_LABEL[m]||m, list:[m] })));
  const issue = start - H;
  const rows = items.map(it=>{
    let txt;
    try{ ACTIVE = it.list; const r = (it.k==='ens' ? buildEnsTaf : buildTaf)(start, hours, opt, metar); txt = r.err ? r.err : formatTaf(r, start, hours, issue, opt); }
    catch(e){ txt = '(gagal: ' + e.message + ')'; } finally { ACTIVE = null; }
    return `<div style="margin:6px 0"><div class="si-sub"><b>${it.lab}</b> ${cur===it.k ? '<span style="color:var(--accent)">◀ dipakai di atas</span>' : `<a href="#" data-src="${it.k}">pakai ini</a>`}</div>`
      + `<pre style="margin:2px 0 0;font-family:'IBM Plex Mono',monospace;font-size:12px;white-space:pre-wrap;background:var(--panel-alt);padding:6px 8px;border-radius:var(--radius)">${esc(txt)}</pre></div>`;
  }).join('');
  return `<details><summary style="cursor:pointer;font-size:12px;color:var(--text-dim)">Bandingkan TAF dari semua sumber (kesepakatan + tiap model)</summary>${rows}</details>`;
}
function render(){
  const list = cycles(), sel = $('tafCycle');
  if(!sel.options.length){ sel.innerHTML = list.map(s=>`<option value="${s}">${hhmmUTC(s)} UTC (${witaStr(s)}) — kirim ${witaStr(s-H)} s.d. +15 mnt</option>`).join(''); sel.value = defaultCycle(list); }
  AP = loadAirport();
  const box = $('tafOut'), chk = $('tafChecks'), basis = $('tafBasis'), meta = $('tafMeta'), agree = $('tafAgree');
  if(!AP){ box.value = ''; meta.textContent = 'Data bandara (det_data.js › airport) belum tersedia — jalankan workflow "Update model deterministik".'; chk.innerHTML = ''; basis.innerHTML = ''; agree.innerHTML = ''; if($('tafCompare')) $('tafCompare').innerHTML = ''; return; }
  const sset = $('tafSrc');
  if(!sset.options.length){ sset.innerHTML = `<option value="avg">Kesepakatan (rata-rata ${AP.models.length} model)</option><option value="ens">Ensemble (peluang hujan ±170 skenario)</option>` + AP.models.map(m=>`<option value="${m}">${MODEL_LABEL[m]||m}</option>`).join(''); }
  const isEns = sset.value === 'ens';
  const src = (sset.value === 'avg' || isEns) ? null : sset.value;
  const build = isEns ? buildEnsTaf : buildTaf;
  const start = +sel.value, hours = +$('tafHours').value, opt = { light: $('tafLight').checked, tx: $('tafTX').checked, atm: $('tafAtm') ? $('tafAtm').checked : false };
  // --- METAR: basis data tersimpan + yang sedang diketik (belum disimpan) ---
  const typed = $('tafMetar').value, typedList = typed.trim() ? parseMetarAll(typed, Date.now()) : [];
  meta.textContent = (typed.trim() && !typedList.length) ? 'METAR WADB tidak terbaca di kotak (pastikan baris diawali METAR/SPECI WADB …).' : '';
  const key = m => m.ms + '|' + m.raw, all = new Map(); loadDB().concat(typedList).forEach(m=>all.set(key(m), m));
  const db = [...all.values()].sort((a,b)=>a.ms-b.ms);
  CLIM = $('tafClim').checked ? computeClim(db, start) : null;
  const metar = latestMetar(db, start);
  const days = new Set(db.map(m=>Math.floor(m.ms/(24*H)))).size;
  $('tafMetarInfo').textContent = db.length ? `${db.length} laporan METAR (${days} hari, ${hhmmUTC(db[0].ms)}–${hhmmUTC(db[db.length-1].ms)}). ` + (CLIM ? `Koreksi lokal AKTIF (${CLIM.n} laporan / ${CLIM.days} hari).` : ($('tafClim').checked ? 'Koreksi lokal belum aktif — butuh METAR dari ≥3 hari.' : 'Koreksi lokal dimatikan.')) : 'Belum ada METAR.';
  ACTIVE = src ? [src] : null;
  let res;
  try{ res = build(start, hours, opt, metar); } finally { ACTIVE = null; }
  if(res.err){ box.value = ''; meta.textContent = res.err; chk.innerHTML = ''; basis.innerHTML = ''; agree.innerHTML = ''; return; }
  const issue = start - 1*H;
  ACTIVE = src ? [src] : null;
  let auto; try{ auto = formatTaf(res, start, hours, issue, opt); } finally { ACTIVE = null; }
  const saved = (load(KEY_OUT, {}))[`${start}|${hours}|${sset.value}`];
  box.dataset.auto = auto; box.value = saved && saved.text ? saved.text : auto;
  const climNotes = [];
  if(CLIM){ const hrs = [...new Set(res.S.map(x=>new Date(x.ms).getUTCHours()))].filter(h=>CLIM.byHour[h]); climNotes.push(`Angin/visibilitas dikoreksi dengan klimatologi METAR ${CLIM.days} hari pada ${hrs.length} jam validitas.`); }
  $('tafNote').textContent = (saved && saved.text ? 'Menampilkan versi yang kamu edit (tombol "Susun ulang" untuk kembali ke otomatis). ' : '') + `Sumber: ${isEns ? 'ensemble (hujan) + kesepakatan ' + AP.models.length + ' model (angin, visibilitas, awan)' : (src ? (MODEL_LABEL[src]||src) : 'kesepakatan ' + AP.models.length + ' model')}. ` + res.notes.concat(climNotes).join(' ');
  updateChecks(hours);
  agree.innerHTML = agreementHTML(start, hours, opt, src);
  if($('tafEns')) $('tafEns').innerHTML = ensStripHTML(start, hours);
  // catatan: dasar analisis atmosfer yang dipakai
  const atmEl = $('tafAtmNote');
  if(atmEl){
    if(!opt.atm) atmEl.innerHTML = '<span class="dim" style="color:var(--text-faint)">Penyesuaian dengan analisis atmosfer dimatikan.</span>';
    else {
      const days = [...new Set(res.S.map(x=>atmFor(x.ms, opt).date))].filter(Boolean);
      const TXT = { dry:['menghambat hujan','var(--good)','syarat RA & TS diperketat (TS butuh ≥3 model atau CAPE ≥1000 dengan hujan ≥3 mm)'], wet:['mendukung hujan','var(--bad)','syarat RA & TS dilonggarkan (CAPE ≥800 cukup)'], neutral:['netral','var(--text-dim)','aturan dasar'] };
      const rows = days.map(d=>{ const a = atmFor(Date.parse(d+'T12:00:00Z') - 8*H, opt), t = TXT[a.mode]; const cv = a.conv!=null && a.mode==='neutral' && a.conv>=1 ? ' + angin mengumpul di sekitar NTB (syarat CAPE TS 800)' : '';
        return `<div><b>${new Date(d+'T00:00:00').toLocaleDateString('id-ID',{day:'numeric',month:'short'})}</b>: <span style="color:${t[1]};font-weight:600">${t[0]}</span> (${a.pro} pendukung / ${a.con} penghambat) → ${t[2]}${cv}.${a.note ? ` <span class="dim" style="color:var(--text-faint)">${esc(a.note)}</span>` : ''}</div>`; }).join('');
      atmEl.innerHTML = `<div class="si-sub" style="line-height:1.55;padding:6px 8px;border-left:3px solid var(--accent);background:var(--panel-alt)"><b>Dasar analisis dinamika atmosfer</b> (wilayah Bima, sama dengan tabel produk "Hasil analisis"; hanya memengaruhi hujan/petir, tidak mengubah angin${isEns ? '; pada sumber Ensemble hanya syarat CAPE untuk TS yang ikut berubah' : ''}):${rows || '<div>belum tersedia</div>'}${window.__anLevels ? '' : '<div class="dim" style="color:var(--text-faint)">Data lapisan atas masih dimuat — penyesuaian akan terpasang otomatis.</div>'}</div>`;
    }
  }
  const cmpEl = $('tafCompare');
  if(cmpEl){
    cmpEl.innerHTML = compareHTML(start, hours, opt, metar, sset.value);
    cmpEl.querySelectorAll('a[data-src]').forEach(a=>{ a.onclick = e=>{ e.preventDefault(); sset.value = a.dataset.src; render(); }; });
  }
  // tabel dasar penyusunan
  const rainAt = k => { const g = res.groups.find(x=>x.p1!=null && k>=x.from && k<x.to); return g ? (g.type==='PROB' ? 'PROB'+g.pct+' ' : 'TEMPO ') + g.st.wx : ''; };
  const rows = res.S.map((s,k)=>{ const hh = new Date(s.ms).getUTCHours(), c = CLIM && CLIM.byHour[hh]; return `<tr><td>${pad(hh)}Z</td><td>${windCode(s.w)}</td><td>${s.vis}</td><td>${(isEns ? rainAt(k) : s.wx)||'—'}</td><td>${[...cloudCodes(s)].join(' ')||'NSC'}</td><td>${isEns ? (res.ensHour[k]!=null ? res.ensHour[k]+'%' : '—') : (s.poe ? Math.round(s.poe.p5*100)+'%' : '—')}</td><td>${Math.round(s.cape)}</td><td>${s.rain.toFixed(1)}</td><td>${s.atm==='dry'?'menghambat':(s.atm==='wet'?'mendukung':'netral')}</td><td>${c ? `${c.dir==null?'VRB':pad(Math.round(c.dir/10)*10%360||360,3)}/${Math.round(c.spd)}kt (n=${c.n})` : '—'}</td></tr>`; }).join('');
  basis.innerHTML = `<details><summary style="cursor:pointer;font-size:12px;color:var(--text-dim)">Dasar penyusunan per jam (${isEns ? 'ensemble + konsensus '+AP.models.length+' model' : (src ? (MODEL_LABEL[src]||src) : 'konsensus '+AP.models.length+' model')}${metar?' + METAR terbaru':''}${CLIM?' + klimatologi METAR':''})</summary>
    <div class="produk-wrap" style="margin-top:6px"><table class="an-tbl"><thead><tr><th>UTC</th><th>Angin</th><th>Vis</th><th>Cuaca</th><th>Awan</th><th>P(≥${isEns ? 1 : 5} mm/3j)</th><th>CAPE</th><th>Hujan mm/j</th><th>Atmosfer</th><th>METAR biasa</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="si-sub dim" style="margin-top:4px;line-height:1.5">Visibilitas, dasar awan, dan CB/TCU diturunkan dengan aturan sederhana dari hujan, RH, selisih suhu–titik embun (LCL), tutupan awan, dan CAPE — model tidak memprakirakannya langsung. Kolom terakhir = angin METAR yang biasa tercatat pada jam itu (median kecepatan, arah rata²) bila ≥3 hari METAR tersedia. Periksa terhadap METAR, radar, dan satelit.</div></details>`;
}
function updateChecks(hours){
  const items = checkTaf($('tafOut').value, hours);
  $('tafChecks').innerHTML = items.map(i=>`<div class="si-sub" style="color:${i.ok?'#2f7d5a':'#b0402f'}">${i.ok?'✔':'✘'} ${esc(i.msg)}</div>`).join('');
}
function init(){
  if(!$('tafSection')) return;
  const refresh = ()=>render();
  ['tafCycle','tafHours','tafLight','tafTX','tafSrc','tafClim','tafAtm'].forEach(id=>$(id).addEventListener('change', refresh));
  $('tafMetar').addEventListener('input', ()=>{ clearTimeout(init._t); init._t = setTimeout(render, 400); });
  $('tafMetarSave').onclick = ()=>{ const list = parseMetarAll($('tafMetar').value, Date.now()); if(list.length) mergeDB(list); $('tafMetar').value = ''; render(); flash('tafMetarSave', list.length ? `Tersimpan ${list.length} ✓` : 'Tidak ada METAR terbaca'); };
  $('tafMetarClear').onclick = ()=>{ if(confirm('Hapus semua METAR yang tersimpan di browser ini?')){ save(KEY_DB, []); render(); } };
  const keyOf = ()=>`${$('tafCycle').value}|${$('tafHours').value}|${$('tafSrc').value}`;
  $('tafBuild').onclick = ()=>{ const a = load(KEY_OUT, {}); delete a[keyOf()]; save(KEY_OUT, a); render(); };
  $('tafSave').onclick = ()=>{ const a = load(KEY_OUT, {}); a[keyOf()] = { text:$('tafOut').value, ts:Date.now() }; save(KEY_OUT, a); updateChecks(+$('tafHours').value); flash('tafSave','Tersimpan ✓'); };
  $('tafCopy').onclick = async ()=>{ try{ await navigator.clipboard.writeText($('tafOut').value); flash('tafCopy','Tersalin ✓'); }catch(e){ flash('tafCopy','Clipboard diblokir'); } };
  $('tafOut').addEventListener('input', ()=>updateChecks(+$('tafHours').value));
  render();
}
function flash(id,msg){ const b = $(id); if(!b) return; const o = b.dataset.o || b.textContent; b.dataset.o = o; b.textContent = msg; setTimeout(()=>{ b.textContent = o; }, 1500); }
window.initTaf = init;
window.renderTaf = render;
// untuk arsip harian (pipeline/arsip_extract.js): draf otomatis dengan opsi bawaan halaman, TANPA METAR & koreksi klimatologi
// (keduanya hanya ada di browser prakirawan). src: 'avg' = kesepakatan model, 'ens' = peluang ensemble.
function draft(start, hours, src){
  const keep = [AP, CLIM, ACTIVE];
  try{
    AP = loadAirport(); CLIM = null; ACTIVE = null;
    if(!AP) return { err:'data bandara belum tersedia' };
    const opt = { light:false, tx:false, atm:true };
    const r = (src==='ens' ? buildEnsTaf : buildTaf)(start, hours, opt, null);
    return r.err ? { err:r.err } : { text: formatTaf(r, start, hours, start - H, opt), ensHour: r.ensHour };
  } finally { [AP, CLIM, ACTIVE] = keep; }
}
window.__taf = { parseMetar, parseMetarAll, checkTaf, computeClim, draft };
})();
