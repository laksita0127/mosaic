# -*- coding: utf-8 -*-
"""
ingest_peta.py — unduh peta & indeks harian untuk analisis cuaca ekstrem, simpan 7 hari -> peta/<tanggal>/ + peta_arsip.js

Satu folder per tanggal (WITA, tanggal pengambilan). Run kedua pada hari yang sama menimpa hari itu; folder yang lebih tua
dari 7 hari (hari ini + 6 hari sebelumnya) dihapus. Gambar yang gagal diunduh TIDAK diisi dengan gambar hari lain.

Sumber (publik, tanpa kunci, hanya Python standar):
  OLR + gelombang atmosfer : NCICS (Carl Schreck)
  SST & anomali SST harian : NOAA Coral Reef Watch, wilayah Coral Triangle (pengganti sementara peta BMKG)
  SOI, Niño 3.4 relatif, IOD, MJO RMM : BoM lewat FTP anonim resminya (ingest_climate.py); cadangan:
                             LongPaddock (SOI 30 hari), NOAA CPC (Niño 3.4 biasa), NOAA PSL ROMI (MJO)
Peta model (RH, angin 925, isobar, indeks labilitas; analisis & prakiraan) dibuat ingest_peta_model.py, yang menambah ke arsip yang sama.

    python pipeline/ingest_peta.py
"""
import datetime as dt
import email.utils
import json
import os
import re
import shutil
import sys
import urllib.request

import ingest_climate as IC

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KEEP_DAYS = 7
STALE_HOURS = 72                      # gambar sumber lebih tua dari ini diberi tanda "belum diperbarui"
UA = {"User-Agent": "mosaic-peta/1.0"}
WITA = dt.timezone(dt.timedelta(hours=8))
DATE_DIR = re.compile(r"^\d{4}-\d{2}-\d{2}$")
HEAD = "// dibuat otomatis oleh pipeline/ingest_peta.py - JANGAN diedit tangan\nwindow.PETA_ARSIP = "

CRW = "https://coralreefwatch.noaa.gov/data_current/5km/v3.1_op/daily/png/"
MAPS = [
    {"id": "sst", "label": "Suhu muka laut (SST) harian", "src": "NOAA Coral Reef Watch",
     "url": CRW + "coraltemp_v3.1_triangle_current.png"},
    {"id": "ssta", "label": "Anomali suhu muka laut harian", "src": "NOAA Coral Reef Watch",
     "url": CRW + "ct5km_ssta_v3.1_triangle_current.png"},
    {"id": "olr", "label": "OLR + gelombang atmosfer (MJO, Kelvin, ER, Low)", "src": "NCICS",
     "url": "https://ncics.org/pub/mjo/v2/map/olr.cfs.all.indonesia.1.png"},
]


# peta dari model ECMWF (ingest_peta_model.py); tiap id punya berkas per run 00/12 UTC dan per langkah (0 = analisis)
LEADS = list(range(0, 73, 3))              # RH & indeks labilitas: tiap 3 jam
LEADS_ARSIP = list(range(0, 73, 12))        # isobar & streamline, serta run lama: tiap 12 jam
ECMWF_SRC = "ECMWF IFS (open data), diolah MOSAIC"
ECMWF_URL = "https://www.ecmwf.int/en/forecasts/datasets/open-data"
MODEL_MAPS = [{"id": i, "label": lab, "src": ECMWF_SRC, "url": ECMWF_URL, "runs": ["00", "12"],
               "leads": LEADS_ARSIP if i in ("isobar", "angin925") else LEADS} for i, lab in (
    ("isobar", "Isobar (tekanan permukaan laut)"),
    ("angin925", "Streamline angin 925 hPa (gradien)"),
    ("rh850", "Kelembapan relatif 850 hPa"),
    ("rh700", "Kelembapan relatif 700 hPa"),
    ("rh500", "Kelembapan relatif 500 hPa"),
    ("rh200", "Kelembapan relatif 200 hPa"),
    ("kindex", "K Index"),
    ("si", "Showalter Index (SI)"),
    ("li", "Lifted Index (LI)"),
)]


def log(*a):
    print(*a, flush=True)


def fetch(url):
    """-> (isi, waktu Last-Modified UTC atau None)"""
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=90) as r:
        body, lm = r.read(), r.headers.get("Last-Modified")
    return body, email.utils.parsedate_to_datetime(lm) if lm else None


def iso(t):
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def soi30():
    """SOI rata² 30 hari dari SOI harian (kolom: tahun, hari-ke, Tahiti, Darwin, SOI)."""
    body, _ = fetch("https://data.longpaddock.qld.gov.au/SeasonalClimateOutlook/SouthernOscillationIndex/"
                    "SOIDataFiles/DailySOI1933-1992Base.txt")
    rows = []
    for ln in body.decode("ascii", "replace").splitlines():
        p = ln.split()
        if len(p) == 5 and p[0].isdigit() and p[1].isdigit():
            rows.append((int(p[0]), int(p[1]), float(p[4])))
    if len(rows) < 30:
        raise RuntimeError("SOI harian tidak terbaca (format berubah?)")
    last = rows[-30:]
    y, doy, _v = last[-1]
    day = dt.date(y, 1, 1) + dt.timedelta(days=doy - 1)
    return {"value": round(sum(r[2] for r in last) / 30, 1), "date": day.isoformat(), "src": "LongPaddock, SOI 30 hari"}


def first_ok(*fns):
    def run():
        for fn in fns[:-1]:
            try:
                return fn()
            except Exception as e:
                log(f"::warning::{fn.__name__} gagal, memakai cadangan: {e}")
        return fns[-1]()
    return run


def noaa_nino34():
    return dict(IC.noaa_nino34(), src="NOAA CPC, anomali mingguan (bukan relatif)")


INDICES = [
    ("soi", first_ok(IC.bom_soi, soi30)),
    ("nino34", first_ok(IC.bom_nino34, noaa_nino34)),
    ("dmi", first_ok(IC.bom_dmi, IC.noaa_dmi)),
    ("mjo", first_ok(IC.bom_mjo, IC.mjo)),
]


def read_manifest(path):
    """-> isi peta_arsip.js (dict); {} bila belum ada."""
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        text = f.read()
    # berkas rusak -> berhenti dengan galat, jangan menimpa arsip dengan yang kosong
    return json.loads(text[text.index("{"):text.rindex("}") + 1])


def write_manifest(root, old, days, now, **extra):
    payload = dict(old, generated=iso(now), keep=KEEP_DAYS,
                   maps=[{k: m[k] for k in ("id", "label", "src", "url")} for m in MAPS] + MODEL_MAPS, days=days, **extra)
    out = os.path.join(root, "peta_arsip.js")
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(HEAD + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n")
    log(f"arsip: {len(days)} hari -> {out}")


def prune(root, days, today):
    cut = (today - dt.timedelta(days=KEEP_DAYS - 1)).isoformat()
    base = os.path.join(root, "peta")
    for name in os.listdir(base) if os.path.isdir(base) else []:
        if DATE_DIR.match(name) and name < cut:
            shutil.rmtree(os.path.join(base, name))
            log("hapus arsip lama:", name)
    return {k: v for k, v in sorted(days.items()) if k >= cut}


def main(root=ROOT, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    today = now.astimezone(WITA).date()
    old = read_manifest(os.path.join(root, "peta_arsip.js"))
    days = old.get("days", {})
    day = days.get(today.isoformat(), {})
    day.setdefault("maps", {})
    day.setdefault("idx", {})
    got = 0
    extra = {}

    for m in MAPS:
        try:
            body, lm = fetch(m["url"])
            if not body.startswith(b"\x89PNG") or len(body) < 10000:
                raise RuntimeError(f"bukan gambar PNG yang utuh ({len(body)} byte)")
            rel = f"peta/{today.isoformat()}/{m['id']}.png"
            os.makedirs(os.path.dirname(os.path.join(root, rel)), exist_ok=True)
            with open(os.path.join(root, rel), "wb") as f:
                f.write(body)
            day["maps"][m["id"]] = {"file": rel, "fetched": iso(now), "source_time": iso(lm) if lm else None,
                                    "stale": bool(lm) and (now - lm).total_seconds() > STALE_HOURS * 3600}
            got += 1
            log(f"peta {m['id']}: {len(body) // 1024} KB, sumber {iso(lm) if lm else '?'}")
        except Exception as e:                      # satu sumber gagal tidak menggagalkan yang lain
            log(f"::warning::peta {m['id']} gagal: {e}")

    for key, fn in INDICES:
        try:
            day["idx"][key] = fn()
            got += 1
            log(key, day["idx"][key])
        except Exception as e:
            log(f"::warning::indeks {key} gagal: {e}")

    try:
        extra["mjo_track"] = IC.bom_rmm_track()
    except Exception as e:
        log(f"::warning::jejak MJO RMM gagal: {e}")

    if not got:
        log("tidak ada satu pun yang berhasil diunduh — arsip tidak diubah")
        return 1
    days[today.isoformat()] = day
    write_manifest(root, old, prune(root, days, today), now, **extra)
    return 0


if __name__ == "__main__":
    sys.exit(main())
