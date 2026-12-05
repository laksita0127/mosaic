# -*- coding: utf-8 -*-
"""
ingest_peta.py — unduh peta & indeks harian untuk analisis cuaca ekstrem, simpan 7 hari -> peta/<tanggal>/ + peta_arsip.js

Satu folder per tanggal (WITA, tanggal pengambilan). Run kedua pada hari yang sama menimpa hari itu; folder yang lebih tua
dari 7 hari (hari ini + 6 hari sebelumnya) dihapus. Gambar yang gagal diunduh TIDAK diisi dengan gambar hari lain.

Sumber (publik, tanpa kunci, hanya Python standar):
  OLR + gelombang atmosfer : NCICS (Carl Schreck)
  SST & anomali SST harian : NOAA Coral Reef Watch, wilayah Coral Triangle (pengganti sementara peta BMKG)
  SOI rata² 30 hari        : LongPaddock (Pemerintah Queensland), SOI harian
  Niño 3.4 mingguan        : NOAA CPC (anomali SST biasa — BEDA dari Niño 3.4 relatif BoM)
  MJO fase & amplitudo     : NOAA PSL ROMI
BoM tidak diambil di sini (situsnya melarang pengambilan otomatis).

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


INDICES = [
    ("soi", soi30),
    ("nino34", lambda: dict(IC.noaa_nino34(), src="NOAA CPC, anomali mingguan")),
    ("mjo", IC.mjo),
]


def read_manifest(path):
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        text = f.read()
    # berkas rusak -> berhenti dengan galat, jangan menimpa arsip dengan yang kosong
    return json.loads(text[text.index("{"):text.rindex("}") + 1]).get("days", {})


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
    out = os.path.join(root, "peta_arsip.js")
    days = read_manifest(out)
    day = days.get(today.isoformat(), {"maps": {}, "idx": {}})
    got = 0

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

    if not got:
        log("tidak ada satu pun yang berhasil diunduh — arsip tidak diubah")
        return 1
    days[today.isoformat()] = day
    days = prune(root, days, today)
    payload = {"generated": iso(now), "keep": KEEP_DAYS,
               "maps": [{k: m[k] for k in ("id", "label", "src", "url")} for m in MAPS], "days": days}
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(HEAD + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n")
    log(f"arsip: {len(days)} hari -> {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
