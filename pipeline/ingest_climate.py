# -*- coding: utf-8 -*-
"""
ingest_climate.py — indeks iklim skala besar terbaru (gratis, tanpa kunci) -> dinamika.js

Sumber UTAMA = yang dipakai buletin BMKG: BoM (Biro Meteorologi Australia), lewat layanan FTP anonim resminya
(situs web BoM melarang pengambilan otomatis dan menunjuk FTP ini). Satu berkas zip berisi:
  Niño 3.4 relatif mingguan | SOI 30-hari (skala BoM, ambang ±7) | IOD/DMI mingguan | MJO RMM harian
Data BoM tunduk pada ketentuan hak cipta Bureau of Meteorology — cantumkan sumbernya.
Cadangan bila FTP tidak dapat diakses = NOAA:
  CPC Niño 3.4 mingguan (wksst9120.for) | CPC SOI terstandar BULANAN | PSL DMI BULANAN | PSL ROMI (MJO berbasis OLR)

Catatan: ini BUKAN buletin BMKG. Surge, Kelvin/Rossby, belokan/konvergensi dari buletin yang ditempel (atau deteksi model di peta sinoptik).

    python pipeline/ingest_climate.py
"""
import datetime
import io
import json
import math
import os
import re
import sys
import urllib.request
import zipfile

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dinamika.js")
NUM = re.compile(r"-?\d+\.\d+")
MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
BOM_ZIP = "ftp://ftp.bom.gov.au/anon/gen/clim_data/IDCK000081.zip"


def get(url, raw=False):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        b = r.read()
    return b if raw else b.decode("utf-8", "replace")


# ------------------------------------------------------------------ BoM lewat FTP anonim (utama)
_bom_zip = None


def bom_lines(name):
    global _bom_zip
    if _bom_zip is None:
        with urllib.request.urlopen(BOM_ZIP, timeout=120) as r:      # login anonim, tanpa data pribadi
            _bom_zip = zipfile.ZipFile(io.BytesIO(r.read()))
    return _bom_zip.read(name).decode("utf-8", "replace").splitlines()


def bom_weekly(name):
    """CSV start_date,end_date,nilai -> (nilai, tanggal akhir ISO) baris terakhir yang sah."""
    for ln in reversed(bom_lines(name)):
        p = ln.strip().split(",")
        if len(p) == 3 and re.fullmatch(r"\d{8}", p[1]):
            try:
                v = float(p[2])
            except ValueError:
                continue
            if abs(v) < 900:
                return v, f"{p[1][:4]}-{p[1][4:6]}-{p[1][6:]}"
    raise RuntimeError(f"{name} BoM tidak terbaca (format berubah?)")


def bom_nino34():
    v, d = bom_weekly("rnino_3.4.csv")
    return {"value": v, "date": d, "src": "BoM, Niño3.4 relatif mingguan", "scale": "bom"}


def bom_soi():
    v, d = bom_weekly("soi.csv")
    return {"value": v, "date": d, "src": "BoM, SOI 30-hari", "scale": "bom"}


def bom_dmi():
    v, d = bom_weekly("iod.csv")
    return {"value": v, "date": d, "src": "BoM, IOD (DMI) mingguan", "scale": "bom"}


def bom_rmm_track(n=40):
    """n hari terakhir MJO RMM: [tanggal, RMM1, RMM2, fase, amplitudo]."""
    out = []
    for ln in reversed(bom_lines("mjo.rmm.74torealtime.csv")):
        p = ln.replace(",", " ").split()
        if len(p) < 7 or not p[0].isdigit():
            continue
        r1, r2, ph, amp = float(p[3]), float(p[4]), int(float(p[5])), float(p[6])
        if abs(r1) < 100 and abs(r2) < 100 and 1 <= ph <= 8:        # 999 / 1e36 = data hilang
            out.append([f"{int(p[0])}-{int(p[1]):02d}-{int(p[2]):02d}", round(r1, 3), round(r2, 3), ph, round(amp, 2)])
            if len(out) == n:
                break
    if not out:
        raise RuntimeError("MJO RMM BoM tidak terbaca")
    return out[::-1]


def bom_mjo():
    d, _r1, _r2, ph, amp = bom_rmm_track(1)[-1]
    return {"phase": ph, "amp": amp, "date": d, "src": "BoM, MJO RMM", "scale": "bom"}


# ------------------------------------------------------------------ NOAA (cadangan)
def noaa_nino34():
    last = None
    for ln in get("https://www.cpc.ncep.noaa.gov/data/indices/wksst9120.for").splitlines():
        m = re.match(r"\s*(\d{2})([A-Z]{3})(\d{4})\s+(.*)", ln)
        if not m:
            continue
        v = NUM.findall(m.group(4))
        if len(v) >= 8:
            last = (m.group(3), MON.index(m.group(2)) + 1, int(m.group(1)), float(v[5]))
    if not last:
        raise RuntimeError("Niño 3.4 NOAA tidak terbaca")
    y, mo, d, ssta = last
    return {"value": ssta, "date": f"{y}-{mo:02d}-{d:02d}", "src": "NOAA CPC, anomali SST mingguan (cadangan)", "scale": "noaa"}


def noaa_soi():
    part = get("https://www.cpc.ncep.noaa.gov/data/indices/soi").split("STANDARDIZED", 1)[-1]
    last = None
    for ln in part.splitlines():
        m = re.match(r"\s*(\d{4})(.*)", ln)
        if not m:
            continue
        for i, s in enumerate(NUM.findall(m.group(2))[:12]):
            if float(s) > -900:
                last = (int(m.group(1)), i + 1, float(s))
    if not last:
        raise RuntimeError("SOI NOAA tidak terbaca")
    y, mo, v = last
    return {"value": v, "month": f"{y}-{mo:02d}", "src": "NOAA CPC, SOI terstandar bulanan (cadangan, skala berbeda dari BoM)", "scale": "noaa"}


def noaa_dmi():
    last = None
    for ln in get("https://psl.noaa.gov/gcos_wgsp/Timeseries/Data/dmi.had.long.data").splitlines():
        p = ln.split()
        if len(p) == 13 and p[0].isdigit():
            for i, s in enumerate(p[1:]):
                if float(s) > -900:
                    last = (int(p[0]), i + 1, float(s))
    if not last:
        raise RuntimeError("DMI NOAA tidak terbaca")
    y, mo, v = last
    return {"value": v, "month": f"{y}-{mo:02d}", "src": "NOAA PSL, DMI bulanan (cadangan, terlambat 1-2 bulan)", "scale": "noaa"}


def mjo():
    """ROMI (OLR-based MJO Index, NOAA PSL): RC1, RC2, amplitudo harian. Fase 1-8 mengikuti konvensi RMM."""
    last = None
    for ln in get("https://psl.noaa.gov/mjo/mjoindex/romi.cpcolr.1x.txt").splitlines():
        p = ln.split()
        if len(p) >= 7 and p[0].isdigit():
            try:
                last = (int(p[0]), int(p[1]), int(p[2]), float(p[4]), float(p[5]), float(p[6]))
            except ValueError:
                continue
    if not last:
        raise RuntimeError("MJO tidak terbaca")
    y, mo, d, rc1, rc2, amp = last
    ang = math.degrees(math.atan2(rc2, rc1)) % 360
    phase = [5, 6, 7, 8, 1, 2, 3, 4][int(ang // 45)]
    return {"phase": phase, "amp": round(amp, 2), "date": f"{y}-{mo:02d}-{d:02d}", "src": "NOAA PSL, ROMI (OLR)", "scale": "noaa"}


def main():
    out = {}
    for k, fns in (("nino34", (bom_nino34, noaa_nino34)), ("soi", (bom_soi, noaa_soi)), ("dmi", (bom_dmi, noaa_dmi)), ("mjo", (bom_mjo, mjo))):
        for fn in fns:
            try:
                out[k] = fn()
                print(k, "<-", fn.__name__, out[k])
                if out[k]["scale"] != "bom":
                    print(f"::warning::{k}: FTP BoM gagal dibaca, memakai cadangan NOAA (angka bisa beda dari buletin BMKG)")
                break
            except Exception as e:                       # satu sumber gagal -> coba cadangan
                print("GAGAL", fn.__name__, e, file=sys.stderr)
    if not out:
        return 1
    out["generated"] = datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%MZ")
    with open(OUT, "w", encoding="utf-8") as f:
        f.write("// dibuat otomatis oleh pipeline/ingest_climate.py - JANGAN diedit tangan" + chr(10))
        f.write("window.DINAMIKA = " + json.dumps(out, ensure_ascii=False, separators=(",", ":")) + ";" + chr(10))
    print("tulis", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
