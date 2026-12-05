# -*- coding: utf-8 -*-
"""
ingest_peta_model.py — peta analisis 00 & 12 UTC buatan MOSAIC dari ECMWF IFS (open data) -> peta/<tanggal>/ + peta_arsip.js

Isi tiap jam: isobar (MSL), streamline angin 925 hPa, RH 850/700/500/200 hPa, K Index, Showalter Index, Lifted Index.
Yang dipakai = langkah 0 jam (analisis awal model). Folder = tanggal UTC jam analisis. Tiap run mengisi semua jam dalam
7 hari terakhir yang belum ada, terbaru dulu (portal ECMWF menyimpan ±4 hari; sisanya dicoba dari cermin AWS). Arsip
disimpan tiap satu jam analisis selesai; setelah batas waktu, sisanya dikerjakan run berikutnya.
Peta ini BUKAN produk resmi BMKG. Data: ECMWF open data, lisensi CC-BY-4.0.

Indeks labilitas:
  K  = (T850 - T500) + Td850 - (T700 - Td700)
  SI = T500 - T parsel yang diangkat dari 850 hPa ke 500 hPa
  LI = T500 - T parsel yang diangkat dari permukaan (2 m, tekanan permukaan) ke 500 hPa

    python pipeline/ingest_peta_model.py              # isi yang belum ada
    python pipeline/ingest_peta_model.py --ulang      # gambar ulang semua
"""
import argparse
import datetime as dt
import os
import sys
import tempfile
import time

import numpy as np

import ingest_peta as P
from ingest_synoptic import esw, rh_to_water

LAT_N, LAT_S, LON_W, LON_E = 15.0, -20.0, 90.0, 145.0
DEG = 0.25
BUDGET_MIN = 20                                           # batas waktu mengisi jam lama dalam satu run
COAST = "#5b3411"
LATS = np.arange(LAT_S, LAT_N + 1e-6, DEG)                 # selatan -> utara
LONS = np.arange(LON_W, LON_E + 1e-6, DEG)
BIMA = (118.69, -8.54)
SFC = ["msl", "sp", "2t", "2d", "lsm"]
PL = ["u", "v", "r", "t"]
LEVELS = [925, 850, 700, 500, 200]
BLN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"]


# ------------------------------------------------------------------ data
def download(run, folder):
    """unduh langkah 0 jam satu run -> [berkas sfc, berkas pl]; galat bila run tidak tersedia di mana pun."""
    from ecmwf.opendata import Client
    last = None
    for source in ("ecmwf", "aws"):
        try:
            # bawaan pustaka = 500 kali ulang berjeda 2 menit (cermin AWS yang menjawab 503 membuat run macet berjam-jam)
            c = Client(source=source, maximum_retries=3, retry_after=15, use_server_retry_after=False)
            base = dict(date=run.strftime("%Y%m%d"), time=run.hour, type="fc", stream="oper", step=0)
            files = [os.path.join(folder, f"{n}_{run:%Y%m%d%H}.grib2") for n in ("sfc", "pl")]
            c.retrieve(levtype="sfc", param=SFC, target=files[0], **base)
            c.retrieve(levtype="pl", param=PL, levelist=LEVELS, target=files[1], **base)
            return files
        except Exception as e:
            last = e
    raise RuntimeError(str(last)[:150])


def read_fields(files):
    """-> {(nama, level): array [lat S->N, lon W->E]} dipotong ke kotak Indonesia."""
    from eccodes import codes_get, codes_get_array, codes_grib_new_from_file, codes_release
    out = {}
    for path in files:
        with open(path, "rb") as f:
            while True:
                gid = codes_grib_new_from_file(f)
                if gid is None:
                    break
                try:
                    name = codes_get(gid, "shortName")
                    lev = int(codes_get(gid, "level")) if codes_get(gid, "typeOfLevel") == "isobaricInhPa" else 0
                    ni, nj = int(codes_get(gid, "Ni")), int(codes_get(gid, "Nj"))
                    lats = codes_get(gid, "latitudeOfFirstGridPointInDegrees") - codes_get(gid, "jDirectionIncrementInDegrees") * np.arange(nj)
                    lons = (codes_get(gid, "longitudeOfFirstGridPointInDegrees") + codes_get(gid, "iDirectionIncrementInDegrees") * np.arange(ni)) % 360
                    v = codes_get_array(gid, "values").reshape(nj, ni)
                    jj = [int(np.argmin(np.abs(lats - x))) for x in LATS]
                    ii = [int(np.argmin(np.abs(lons - x))) for x in LONS]
                    out[(name, lev)] = v[np.ix_(jj, ii)]
                finally:
                    codes_release(gid)
    need = [(n, 0) for n in SFC] + [(n, L) for L in LEVELS for n in PL]
    missing = [k for k in need if k not in out]
    if missing:
        raise RuntimeError(f"medan tidak lengkap: {missing[:5]}")
    return out


# ------------------------------------------------------------------ termodinamika
def dewpoint(tk, rh):
    """suhu titik embun (K) dari suhu & RH terhadap air."""
    g = np.log(np.clip(rh, 1, 100) / 100.0 * esw(tk - 273.15) / 6.112)
    return 243.12 * g / (17.62 - g) + 273.15


def parcel_temp(tk, tdk, p0, p1=500.0, n=40):
    """suhu (K) parsel (tk, tdk, p0 hPa) yang diangkat ke p1: adiabatik kering sampai LCL lalu pseudo-adiabatik jenuh."""
    tdk = np.minimum(tdk, tk)
    p0 = np.broadcast_to(p0, tk.shape).astype(float)
    tl = 1.0 / (1.0 / (tdk - 56.0) + np.log(tk / tdk) / 800.0) + 56.0            # suhu LCL (Bolton 1980)
    pl = p0 * (tl / tk) ** 3.5037
    dry = tk * (p1 / p0) ** 0.28571
    start_p = np.maximum(pl, p1)
    t = np.where(pl > p1, tl, dry)
    dp = (p1 - start_p) / n                                                      # 0 bila LCL di atas p1

    def lapse(temp, p):
        es = esw(temp - 273.15)
        rs = 0.622 * es / (p - es)
        lv, rd, cp = 2.501e6, 287.04, 1005.7
        return (rd * temp + lv * rs) / (cp + lv * lv * rs * 0.622 / (rd * temp * temp)) / p

    p = start_p.copy()
    for _ in range(n):
        half = t + 0.5 * dp * lapse(t, p)
        t = t + dp * lapse(half, p + 0.5 * dp)
        p = p + dp
    return np.where(pl > p1, t, dry)


def indices(F):
    t = {L: F[("t", L)] for L in LEVELS}
    td = {L: dewpoint(t[L], rh_to_water(F[("r", L)], t[L])) for L in (850, 700)}
    k = (t[850] - t[500]) + (td[850] - 273.15) - (t[700] - td[700])
    si = t[500] - parcel_temp(t[850], td[850], 850.0)
    sp = F[("sp", 0)] / 100.0
    li = t[500] - parcel_temp(F[("2t", 0)], F[("2d", 0)], sp)
    return k, si, np.where(sp < 600, np.nan, li)


# ------------------------------------------------------------------ gambar
def smooth(a, n=2):
    for _ in range(n):
        p = np.pad(a, 1, mode="edge")
        a = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:] + 4 * p[1:-1, 1:-1]) / 8.0
    return a


def frame(F, title, when):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(11, 7.9), dpi=110)
    fig.subplots_adjust(left=0.05, right=0.98, top=0.92, bottom=0.07)
    ax.set_xlim(LON_W, LON_E)
    ax.set_ylim(LAT_S, LAT_N)
    ax.set_aspect("equal")
    ax.set_xticks(range(90, 146, 5), [f"{x}°E" for x in range(90, 146, 5)], fontsize=8)
    ax.set_yticks(range(-20, 16, 5), [f"{abs(y)}°{'S' if y < 0 else 'N' if y else ''}" for y in range(-20, 16, 5)], fontsize=8)
    ax.grid(color="#888", lw=0.4, ls=":")
    ax.contour(LONS, LATS, F[("lsm", 0)], levels=[0.5], colors=COAST, linewidths=0.9, zorder=4)   # garis pantai (kasar, 0,25°)
    ax.plot(*BIMA, marker="*", ms=11, mfc="#e11", mec="white", mew=0.8, ls="none", zorder=6)
    ax.annotate("Bima", BIMA, xytext=(5, -11), textcoords="offset points", fontsize=8.5, fontweight="bold", zorder=6,
                bbox=dict(boxstyle="round,pad=0.15", fc="white", ec="none", alpha=0.8))
    wita = when + dt.timedelta(hours=8)
    ax.set_title(f"{title}\n{when.day:02d} {BLN[when.month - 1]} {when.year}  {when.hour:02d} UTC ({wita.hour:02d}.00 WITA)",
                 fontsize=12, fontweight="bold")
    fig.text(0.05, 0.012, "MOSAIC — dibuat dari ECMWF IFS open data (analisis awal model, CC BY 4.0). Bukan produk resmi BMKG.",
             fontsize=8, color="#444")
    return fig, ax


def shaded(fig, ax, z, levels, cmap, label, lines=None, extend="both"):
    cf = ax.contourf(LONS, LATS, z, levels=levels, cmap=cmap, extend=extend, zorder=1)
    if lines:
        cs = ax.contour(LONS, LATS, smooth(np.nan_to_num(z, nan=0.0), 1), levels=lines, colors="#555", linewidths=0.4, zorder=2)
        ax.clabel(cs, fmt="%g", fontsize=7)
    cb = fig.colorbar(cf, ax=ax, orientation="horizontal", fraction=0.045, pad=0.07, aspect=45, ticks=levels)
    cb.set_label(label, fontsize=8.5)
    cb.ax.tick_params(labelsize=8)


def save(fig, path):
    import io
    import matplotlib.pyplot as plt
    from PIL import Image
    buf = io.BytesIO()
    fig.savefig(buf, format="png")
    plt.close(fig)
    Image.open(buf).convert("RGB").quantize(colors=128, dither=Image.Dither.NONE).save(path, optimize=True)


def draw_all(F, when, folder):
    """gambar semua peta satu jam analisis -> {id: nama berkas}"""
    from matplotlib.colors import LinearSegmentedColormap
    os.makedirs(folder, exist_ok=True)
    hh = f"{when.hour:02d}"
    done = {}

    def out(fig, mid):
        done[mid] = f"{mid}_{hh}.png"
        save(fig, os.path.join(folder, done[mid]))

    # isobar
    msl = smooth(F[("msl", 0)] / 100.0, 40)                       # reduksi ke muka laut di pegunungan bergerigi
    fig, ax = frame(F, "Isobar — tekanan permukaan laut (hPa)", when)
    lv = np.arange(np.floor(msl.min()), np.ceil(msl.max()) + 1, 1)
    cs = ax.contour(LONS, LATS, msl, levels=lv, colors="#1b4f9c", linewidths=[1.4 if v % 4 == 0 else 0.7 for v in lv], zorder=3)
    ax.clabel(cs, fmt="%d", fontsize=7.5)
    out(fig, "isobar")

    # streamline 925 hPa
    u, v = F[("u", 925)] * 1.94384, F[("v", 925)] * 1.94384
    spd = np.hypot(u, v)
    fig, ax = frame(F, "Streamline angin 925 hPa (gradien)", when)
    shaded(fig, ax, spd, [0, 5, 10, 15, 20, 25, 30, 35, 45],
           LinearSegmentedColormap.from_list("ws", ["#ffffff", "#cfe8f7", "#a8dcb4", "#f6e27a", "#f2a259", "#d8503f"]),
           "Kecepatan angin (knot)", extend="max")
    ax.streamplot(LONS, LATS, u, v, density=2.2, color="#16335c", linewidth=0.75, arrowsize=0.8, zorder=3)
    ax.set_xlim(LON_W, LON_E)
    ax.set_ylim(LAT_S, LAT_N)
    out(fig, "angin925")

    # kelembapan relatif
    rh_map = LinearSegmentedColormap.from_list("rh", ["#8c5a2b", "#c49852", "#f0dea0", "#f6f6ee", "#c8e8c8", "#6ec4be", "#2878b4", "#173f7a"])
    for L in (850, 700, 500, 200):
        rh = rh_to_water(F[("r", L)], F[("t", L)])
        fig, ax = frame(F, f"Kelembapan relatif {L} hPa", when)
        shaded(fig, ax, smooth(rh), list(range(0, 101, 10)), rh_map, "RH terhadap air (%)", lines=[40, 70], extend="neither")
        out(fig, f"rh{L}")

    # indeks labilitas
    k, si, li = indices(F)
    warm = LinearSegmentedColormap.from_list("warm", ["#f4f6f8", "#d6ecd2", "#f6e27a", "#f2a259", "#d8503f", "#7d1f5c"])
    fig, ax = frame(F, "K Index (makin tinggi = makin berpotensi badai guntur)", when)
    shaded(fig, ax, smooth(k), [15, 20, 25, 30, 32, 34, 36, 38, 40], warm, "K Index (°C)")
    out(fig, "kindex")
    for mid, z, title in (("si", si, "Showalter Index (makin negatif = makin labil)"),
                          ("li", li, "Lifted Index dari permukaan (makin negatif = makin labil)")):
        fig, ax = frame(F, title, when)
        shaded(fig, ax, smooth(z), [-8, -6, -5, -4, -3, -2, -1, 0, 2, 4], warm.reversed(), f"{mid.upper()} (°C)")
        out(fig, mid)
    return done


# ------------------------------------------------------------------ arsip
def wanted_runs(now):
    """jam analisis 00/12 UTC dalam 7 hari tanggal arsip, terbaru dulu, yang seharusnya sudah terbit (±7 jam)."""
    first = now.astimezone(P.WITA).date() - dt.timedelta(days=P.KEEP_DAYS - 1)
    d, runs = now.date(), []
    while d >= first:
        for h in (12, 0):
            r = dt.datetime(d.year, d.month, d.day, h, tzinfo=dt.timezone.utc)
            if r <= now - dt.timedelta(hours=7):
                runs.append(r)
        d -= dt.timedelta(days=1)
    return runs


def main(root=P.ROOT, now=None, redo=False, fetch=download):
    now = now or dt.datetime.now(dt.timezone.utc)
    today = now.astimezone(P.WITA).date()
    old = P.read_manifest(os.path.join(root, "peta_arsip.js"))
    days = old.get("days", {})
    new = 0
    runs = wanted_runs(now)
    started = time.monotonic()
    for run in runs:
        date, hh = run.date().isoformat(), f"{run.hour:02d}"
        have = days.get(date, {}).get("maps", {})
        if not redo and all(f"{m['id']}_{hh}" in have for m in P.MODEL_MAPS):
            continue
        if new and time.monotonic() - started > BUDGET_MIN * 60:
            P.log("batas waktu — jam yang lebih lama dikerjakan run berikutnya")
            break
        try:
            with tempfile.TemporaryDirectory() as tmp:
                F = read_fields(fetch(run, tmp))
            files = draw_all(F, run, os.path.join(root, "peta", date))
        except Exception as e:                                       # run belum terbit / sumber putus
            P.log(f"::warning::peta model {date} {hh}Z gagal: {str(e)[:150]}")
            continue
        day = days.setdefault(date, {})
        day.setdefault("idx", {})
        for mid, name in files.items():
            day.setdefault("maps", {})[f"{mid}_{hh}"] = {"file": f"peta/{date}/{name}", "fetched": P.iso(now),
                                                         "source_time": P.iso(run), "stale": False, "model": True}
        new += 1
        P.log(f"peta model {date} {hh}Z: {len(files)} gambar")
        days = P.prune(root, days, today)
        P.write_manifest(root, old, days, now)
    if new:
        return 0
    # tidak ada yang baru: normal bila arsip masih mutakhir (jam lama yang sudah hilang dari server tidak dihitung galat)
    for run in runs[:3]:
        if f"isobar_{run.hour:02d}" in days.get(run.date().isoformat(), {}).get("maps", {}):
            P.log("tidak ada jam analisis baru")
            return 0
    P.log("tidak ada peta model yang berhasil dibuat — arsip tidak diubah")
    return 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--ulang", action="store_true", help="gambar ulang semua jam")
    sys.exit(main(redo=ap.parse_args().ulang))
