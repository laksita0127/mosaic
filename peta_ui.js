/* ==========================================================================
   MOSAIC — TAB "PETA ANALISIS": arsip 7 hari peta & indeks untuk analisis cuaca ekstrem.
   Data: window.PETA_ARSIP (peta_arsip.js) + gambar di peta/<tanggal>/ — dihasilkan pipeline/ingest_peta.py
   (unduhan & indeks) dan pipeline/ingest_peta_model.py (peta 00/12 UTC dari ECMWF).
   Sumber yang belum bisa diunduh otomatis ditampilkan sebagai tautan untuk dibuka manual.
   ========================================================================== */
(function(){
'use strict';
const $ = id => document.getElementById(id);
if(!$('petaArsipSection')) return;

const A = window.PETA_ARSIP;
const BMKG = 'https://web-meteo.bmkg.go.id/id/';
const IDX = BMKG + 'model-prediksi-cuaca/nwp-parameter-cuaca/instability-indices/indonesia-ifs/';
const MANUAL = [
  ['BMKG SIGNATURE — dashboard meteorologi', 'https://signature.bmkg.go.id/aware/dashboard-met/#/'],
  ['BMKG — SST & anomali SST (Asia Tenggara, harian)', BMKG + 'pengamatan/sea-surface-temperature-analysis'],
  ['BMKG — K Index', IDX + 'k-indexs'],
  ['BMKG — Showalter Index (SI)', IDX + 'showalter-index'],
  ['BMKG — Lifted Index (LI)', IDX + 'lifted-index'],
  ['BMKG — Analisis 00 UTC: streamline gradien & RH', BMKG + 'pengamatan/analisis-parameter-cuaca/analisis-model-00-utc'],
  ['BMKG — Analisis 12 UTC: streamline gradien & RH', BMKG + 'pengamatan/analisis-parameter-cuaca/analisis-model-12-utc'],
  ['BMKG — Analisis isobar (00 & 12 UTC)', BMKG + 'pengamatan/analisis-isobar'],
  ['BoM — Monitoring MJO', 'https://www.bom.gov.au/climate/mjo/#tabs=Monitoring'],
  ['BoM — Indeks SOI & Niño 3.4', 'https://www.bom.gov.au/climate/enso/indices.shtml'],
];
const BULAN = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
const tgl = iso => { const [y,m,d] = iso.slice(0,10).split('-').map(Number); return `${d} ${BULAN[m-1]} ${y}`; };
const wita = z => { const t = new Date(Date.parse(z) + 8*3600e3).toISOString(); return `${tgl(t)} ${t.slice(11,16)} WITA`; };
const shift = (iso, n) => new Date(Date.parse(iso + 'T00:00Z') + n*86400e3).toISOString().slice(0,10);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

$('paLinks').innerHTML = MANUAL.map(([n,u]) => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a></li>`).join('');

if(!A || !Object.keys(A.days || {}).length){
  $('paInfo').textContent = 'Arsip peta belum ada. Jalankan pipeline/ingest_peta.py, atau tunggu jadwal otomatis di GitHub.';
  ['paMap','paDay','paJam','paPrev','paNext','paPlay'].forEach(id => { $(id).disabled = true; });
  $('paDl').hidden = true;
  return;
}

/* 7 hari terakhir sampai hari ini (WITA); hari tanpa arsip tetap ditampilkan sebagai "kosong" */
const today = new Date(Date.now() + 8*3600e3).toISOString().slice(0,10);
const first = Object.keys(A.days).sort()[0];
const dates = [];                                   // urut lama -> baru
for(let i = (A.keep || 7) - 1; i >= 0; i--){ const d = shift(today, -i); if(d >= first) dates.push(d); }
if(!dates.length){
  $('paInfo').textContent = 'Semua arsip sudah lebih tua dari 7 hari — jalankan ulang pengambilan data.';
  return;
}
const mapDef = () => A.maps.find(x => x.id === $('paMap').value);
const keyOf = (m, jam) => m.runs ? `${m.id}_${jam}` : m.id;
const entry = (d, key) => A.days[d] && A.days[d].maps && A.days[d].maps[key];
const curKey = () => keyOf(mapDef(), $('paJam').value);
const latest = key => dates.slice().reverse().find(d => entry(d, key));

const opt = m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`;
const obs = A.maps.filter(m => !m.runs), mdl = A.maps.filter(m => m.runs);
$('paMap').innerHTML = `<optgroup label="Unduhan harian">${obs.map(opt).join('')}</optgroup>`
  + (mdl.length ? `<optgroup label="Analisis model (buatan MOSAIC)">${mdl.map(opt).join('')}</optgroup>` : '');
$('paDay').innerHTML = dates.slice().reverse().map(d => `<option value="${d}">${tgl(d)}${d === today ? ' (hari ini)' : ''}</option>`).join('');

/* ganti peta: pakai jam terbaru yang tersedia; bila tanggal terpilih kosong, lompat ke tanggal terbaru yang berisi */
function pickMap(keepDay){
  const m = mapDef();
  $('paJamField').hidden = !m.runs;
  if(m.runs){
    const have = j => entry($('paDay').value, keyOf(m, j));
    if(!keepDay || !have($('paJam').value)){
      const stamp = j => { const d = latest(keyOf(m, j)); return d ? d + j : ''; };
      $('paJam').value = stamp('12') > stamp('00') ? '12' : '00';
    }
  }
  if(!keepDay || !entry($('paDay').value, curKey())) $('paDay').value = latest(curKey()) || dates[dates.length - 1];
}

function render(){
  const m = mapDef(), d = $('paDay').value, e = entry(d, curKey());
  const img = $('paImg'), dl = $('paDl');
  img.hidden = !e; dl.hidden = !e;
  if(e){
    img.src = `${e.file}?v=${encodeURIComponent(e.fetched)}`;
    img.alt = `${m.label}, arsip ${tgl(d)}`;
    dl.href = e.file; dl.download = `${curKey()}_${d}.png`;
  }
  const src = `<a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.src)}</a>`;
  if(!e) $('paInfo').innerHTML = `<b>${esc(m.label)}${m.runs ? ' ' + $('paJam').value + ' UTC' : ''}</b> tidak tersedia untuk ${tgl(d)} (belum terbit, belum diambil, atau gagal).`;
  else if(e.model) $('paInfo').innerHTML = `Analisis <b>${tgl(d)} ${$('paJam').value} UTC</b> (${wita(e.source_time)}) · ${src} · dibuat ${wita(e.fetched)}.`
    + ' <b>Peta buatan MOSAIC dari analisis awal model, bukan produk resmi BMKG.</b>';
  else $('paInfo').innerHTML = `Arsip <b>${tgl(d)}</b> · sumber: ${src}`
    + (e.source_time ? ` · berkas sumber diperbarui ${wita(e.source_time)}` : '') + ` · diambil ${wita(e.fetched)}. Tanggal data tertulis di dalam gambar.`
    + (e.stale ? ' <b style="color:#c0392b">⚠ Sumber belum diperbarui lebih dari 3 hari.</b>' : '');
  const i = dates.indexOf(d);
  $('paPrev').disabled = i <= 0; $('paNext').disabled = i >= dates.length - 1;
}

/* urutan bingkai untuk tombol sebelumnya/berikutnya/putar: per hari, dan untuk peta model per jam 00 -> 12 */
function frames(){
  const m = mapDef();
  return dates.flatMap(d => (m.runs || ['']).map(j => ({ d, j })));
}
const here = list => list.findIndex(f => f.d === $('paDay').value && (!f.j || f.j === $('paJam').value));
function go(f){ $('paDay').value = f.d; if(f.j) $('paJam').value = f.j; render(); }
function step(n){
  const list = frames(), m = mapDef();
  for(let i = here(list) + n; i >= 0 && i < list.length; i += n){
    if(!m.runs || entry(list[i].d, keyOf(m, list[i].j))) return go(list[i]);      // peta model: lewati jam kosong
  }
}
function arrows(){
  const list = frames(), m = mapDef(), i = here(list), ok = f => !m.runs || entry(f.d, keyOf(m, f.j));
  $('paPrev').disabled = !list.slice(0, Math.max(i, 0)).some(ok); $('paNext').disabled = !list.slice(i + 1).some(ok);
}
const show = () => { render(); arrows(); };

let timer = null;
function stop(){ if(timer){ clearInterval(timer); timer = null; } $('paPlay').textContent = '▶ Putar'; }
$('paPrev').onclick = () => { stop(); step(-1); arrows(); };
$('paNext').onclick = () => { stop(); step(1); arrows(); };
$('paPlay').onclick = () => {
  if(timer){ stop(); return arrows(); }
  const m = mapDef(), have = frames().filter(f => entry(f.d, keyOf(m, f.j)));
  if(have.length < 2){ $('paInfo').textContent = 'Baru ada satu gambar untuk peta ini — pemutaran butuh minimal dua.'; return; }
  let k = 0;
  const tick = () => { go(have[k++ % have.length]); arrows(); };
  tick(); timer = setInterval(tick, 1200); $('paPlay').textContent = '⏸ Berhenti';
};
$('paMap').onchange = () => { stop(); pickMap(false); show(); };
$('paDay').onchange = () => { stop(); show(); };
$('paJam').onchange = () => { stop(); show(); };

/* tabel indeks: nilai terbaru yang tersedia pada tiap hari pengambilan */
const cell = (x, f) => x ? `${f(x)}<br><span class="dim">data ${x.date ? tgl(x.date) : esc(x.month || '?')}</span>`
  + (/^BoM/.test(x.src || '') ? '' : `<br><span class="dim">cadangan: ${esc(x.src || '?')}</span>`) : '<span class="dim">–</span>';
const num = (v, n) => (v > 0 ? '+' : '') + v.toFixed(n);
const idxDates = dates.filter(d => A.days[d] && A.days[d].idx && Object.keys(A.days[d].idx).length).reverse();
$('paIdx').innerHTML = '<thead><tr><th>Diambil</th><th>SOI (30 hari)</th><th>Niño 3.4</th><th>IOD (DMI)</th><th>MJO</th></tr></thead><tbody>'
  + idxDates.map(d => {
      const x = A.days[d].idx;
      return `<tr><td>${tgl(d)}</td><td>${cell(x.soi, v => num(v.value, 1))}</td><td>${cell(x.nino34, v => num(v.value, 2) + ' °C')}</td>`
        + `<td>${cell(x.dmi, v => num(v.value, 2) + ' °C')}</td>`
        + `<td>${cell(x.mjo, v => `fase ${v.phase}, amplitudo ${v.amp.toFixed(2)}${v.amp < 1 ? ' (lemah)' : ''}`)}</td></tr>`;
    }).join('') + '</tbody>';

/* diagram fase MJO (Wheeler–Hendon): RMM1 ke kanan, RMM2 ke atas */
function mjoDiagram(track){
  const S = 420, R = 4, X = v => S/2 + Math.max(-R, Math.min(R, v))*(S/2)/R, Y = v => S/2 - Math.max(-R, Math.min(R, v))*(S/2)/R;
  const line = (x1,y1,x2,y2) => `<line x1="${X(x1)}" y1="${Y(y1)}" x2="${X(x2)}" y2="${Y(y2)}" stroke="var(--border)" stroke-dasharray="4 3"/>`;
  const text = (x,y,s,extra) => `<text x="${X(x)}" y="${Y(y)}" text-anchor="middle" dominant-baseline="middle" ${extra}>${s}</text>`;
  const c = Math.SQRT1_2;
  let g = `<rect x="0.5" y="0.5" width="${S-1}" height="${S-1}" fill="none" stroke="var(--border)"/>`
    + line(-R,0,-1,0) + line(1,0,R,0) + line(0,-R,0,-1) + line(0,1,0,R)
    + line(-R,-R,-c,-c) + line(c,c,R,R) + line(-R,R,-c,c) + line(c,-c,R,-R)
    + `<circle cx="${S/2}" cy="${S/2}" r="${(S/2)/R}" fill="var(--panel-alt)" stroke="var(--border)"/>`
    + text(0,0,'lemah','font-size="11" fill="var(--text-faint)"');
  [[1,-3,-1.25],[2,-1.25,-3],[3,1.25,-3],[4,3,-1.25],[5,3,1.25],[6,1.25,3],[7,-1.25,3],[8,-3,1.25]]
    .forEach(([n,x,y]) => { g += text(x,y,n,'font-size="17" font-weight="700" fill="var(--text-faint)"'); });
  g += text(0,-3.75,'Samudra Hindia','font-size="11" fill="var(--text-dim)"') + text(0,3.75,'Pasifik Barat','font-size="11" fill="var(--text-dim)"')
    + `<g transform="rotate(90 ${X(3.75)} ${Y(0)})">${text(3.75,0,'Benua Maritim (Indonesia)','font-size="11" fill="var(--text-dim)"')}</g>`
    + `<g transform="rotate(-90 ${X(-3.75)} ${Y(0)})">${text(-3.75,0,'Belahan Barat &amp; Afrika','font-size="11" fill="var(--text-dim)"')}</g>`;
  g += `<polyline fill="none" stroke="var(--accent)" stroke-width="1.6" points="${track.map(p => X(p[1]) + ',' + Y(p[2])).join(' ')}"/>`;
  track.forEach((p,i) => {
    const last = i === track.length - 1, mark = last || i === 0 || (track.length - 1 - i) % 5 === 0;
    g += `<circle cx="${X(p[1])}" cy="${Y(p[2])}" r="${last ? 6 : 2.6}" fill="${last ? '#d8503f' : 'var(--accent)'}"><title>${tgl(p[0])}: fase ${p[3]}, amplitudo ${p[4]}</title></circle>`;
    if(mark) g += `<text x="${X(p[1]) + 6}" y="${Y(p[2]) - 5}" font-size="10" fill="var(--text)">${Number(p[0].slice(8))}/${Number(p[0].slice(5,7))}</text>`;
  });
  return `<svg viewBox="0 0 ${S} ${S}" role="img" aria-label="Diagram fase MJO" style="width:100%;max-width:460px;height:auto;display:block;margin:0 auto">${g}</svg>`;
}
const track = (A.mjo_track || []).slice(-30);
$('paMjoCard').hidden = !track.length;
if(track.length){
  const p = track[track.length - 1];
  $('paMjo').innerHTML = mjoDiagram(track);
  $('paMjoNote').innerHTML = `MJO RMM, ${track.length} hari sampai <b>${tgl(p[0])}</b>: fase <b>${p[3]}</b>, amplitudo <b>${p[4]}</b>${p[4] < 1 ? ' (lemah)' : ''}. Titik merah = terbaru. Data: Bureau of Meteorology.`;
}

/* mulai dari peta pertama, tanggal terbaru yang berisi */
pickMap(false);
show();
})();
