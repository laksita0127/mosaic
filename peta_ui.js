/* ==========================================================================
   MOSAIC — TAB "PETA ANALISIS": arsip 7 hari peta & indeks untuk analisis cuaca ekstrem.
   Data: window.PETA_ARSIP (peta_arsip.js) + gambar di peta/<tanggal>/ — dihasilkan pipeline/ingest_peta.py.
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
  ['BMKG — SST & anomali SST (Asia Tenggara, harian)', BMKG + 'pengamatan/sea-surface-temperature-analysis'],
  ['BMKG — K Index', IDX + 'k-indexs'],
  ['BMKG — Showalter Index (SI)', IDX + 'showalter-index'],
  ['BMKG — Lifted Index (LI)', IDX + 'lifted-index'],
  ['BMKG — Analisis 00 UTC: streamline gradien & RH 850/700/500/200', BMKG + 'pengamatan/analisis-parameter-cuaca/analisis-model-00-utc'],
  ['BMKG — Analisis 12 UTC: streamline gradien & RH 850/700/500/200', BMKG + 'pengamatan/analisis-parameter-cuaca/analisis-model-12-utc'],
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
  ['paMap','paDay','paPrev','paNext','paPlay'].forEach(id => { $(id).disabled = true; });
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
const entry = (d, id) => A.days[d] && A.days[d].maps[id];

$('paMap').innerHTML = A.maps.map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join('');
$('paDay').innerHTML = dates.slice().reverse().map(d => `<option value="${d}">${tgl(d)}${d === today ? ' (hari ini)' : ''}</option>`).join('');
/* mulai dari tanggal terbaru yang punya gambar */
$('paDay').value = dates.slice().reverse().find(d => entry(d, A.maps[0].id)) || dates[dates.length - 1];

function render(){
  const m = A.maps.find(x => x.id === $('paMap').value), d = $('paDay').value, e = entry(d, m.id);
  const img = $('paImg'), dl = $('paDl');
  img.hidden = !e; dl.hidden = !e;
  if(e){
    img.src = `${e.file}?v=${encodeURIComponent(e.fetched)}`;
    img.alt = `${m.label}, arsip ${tgl(d)}`;
    dl.href = e.file; dl.download = `${m.id}_${d}.png`;
  }
  $('paInfo').innerHTML = e
    ? `Arsip <b>${tgl(d)}</b> · sumber: <a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.src)}</a>`
      + (e.source_time ? ` · berkas sumber diperbarui ${wita(e.source_time)}` : '') + ` · diambil ${wita(e.fetched)}.`
      + ` Tanggal data tertulis di dalam gambar.`
      + (e.stale ? ' <b style="color:#c0392b">⚠ Sumber belum diperbarui lebih dari 3 hari.</b>' : '')
    : `<b>${esc(m.label)}</b> tidak tersedia untuk ${tgl(d)} (belum diambil atau gagal diunduh).`;
  const i = dates.indexOf(d);
  $('paPrev').disabled = i <= 0; $('paNext').disabled = i >= dates.length - 1;
}

let timer = null;
function stop(){ if(timer){ clearInterval(timer); timer = null; } $('paPlay').textContent = '▶ Putar'; }
function step(n){ const i = dates.indexOf($('paDay').value) + n; if(i >= 0 && i < dates.length){ $('paDay').value = dates[i]; render(); } }
$('paPrev').onclick = () => { stop(); step(-1); };
$('paNext').onclick = () => { stop(); step(1); };
$('paPlay').onclick = () => {
  if(timer) return stop();
  const have = dates.filter(d => entry(d, $('paMap').value));
  if(have.length < 2){ $('paInfo').textContent = 'Baru ada satu hari untuk peta ini — pemutaran butuh minimal dua.'; return; }
  let k = 0;
  const show = () => { $('paDay').value = have[k++ % have.length]; render(); };
  show(); timer = setInterval(show, 1200); $('paPlay').textContent = '⏸ Berhenti';
};
$('paMap').onchange = () => { stop(); render(); };
$('paDay').onchange = () => { stop(); render(); };

/* tabel indeks: nilai terbaru yang tersedia pada tiap hari pengambilan */
const cell = (x, f) => x ? `${f(x)}<br><span class="dim">data ${x.date ? tgl(x.date) : esc(x.month || '?')}</span>` : '<span class="dim">–</span>';
const num = v => (v > 0 ? '+' : '') + v.toFixed(1);
$('paIdx').innerHTML = '<thead><tr><th>Diambil</th><th>SOI (30 hari)</th><th>Niño 3.4 (NOAA)</th><th>MJO (ROMI)</th></tr></thead><tbody>'
  + dates.slice().reverse().map(d => {
      const x = (A.days[d] && A.days[d].idx) || {};
      return `<tr><td>${tgl(d)}</td><td>${cell(x.soi, v => num(v.value))}</td><td>${cell(x.nino34, v => num(v.value) + ' °C')}</td>`
        + `<td>${cell(x.mjo, v => `fase ${v.phase}, amplitudo ${v.amp.toFixed(2)}${v.amp < 1 ? ' (lemah)' : ''}`)}</td></tr>`;
    }).join('') + '</tbody>';

render();
})();
