@echo off
rem Unduh berkas DATA terbaru (ensemble, sinoptik, deterministik, indeks) dari cabang "site" ke folder ini, untuk dipakai lokal (file://).
cd /d "%~dp0"
git fetch origin site
for %%f in (ecmwf_ens.js ens_multi.js dinamika.js sinoptik.js det_data.js waves.js verifikasi.js synop_bias.js) do git show origin/site:%%f > %%f
rem Arsip peta 7 hari (folder gambar + daftar)
git archive -o peta.tar origin/site peta peta_arsip.js && (if exist peta rmdir /s /q peta) && tar -xf peta.tar
if exist peta.tar del peta.tar
echo Selesai. Buka prakiraan-wilayah-bima-dompu-peta.html
pause
