# -*- coding: utf-8 -*-
"""
ingest_peta_model.py — peta analisis & prakiraan dari ECMWF IFS (open data) -> peta/<tanggal>/ + peta_arsip.js
Dibuat oleh Stasiun Meteorologi Sultan Muhammad Salahuddin Bima (logo & identitas di tiap peta).

Run model 00 & 12 UTC. Isi: isobar (MSL) dan streamline angin 925 hPa tiap 12 jam s.d. +72; RH 850/700/500/200 hPa,
K Index, Showalter Index, Lifted Index tiap 3 jam s.d. +72. Rincian 3-jaman hanya disimpan untuk DETAIL_RUNS run
terbaru; run yang lebih lama diringkas ke kelipatan 12 jam supaya arsip tidak membengkak. Folder = tanggal UTC run.
Tiap pemanggilan mengisi yang belum ada dalam 7 hari terakhir, run terbaru dulu (portal ECMWF menyimpan ±4 hari;
sisanya dicoba dari cermin AWS). Arsip disimpan tiap satu waktu selesai; setelah batas waktu, sisanya dikerjakan nanti.
Keluaran model otomatis (termasuk tanda C dan L), belum diperiksa prakirawan. Data: ECMWF open data, CC-BY-4.0.

Tanda otomatis:
  C = pusat sirkulasi siklonik angin 925 hPa (arah angin berputar penuh mengelilingi pusat)
  L = minimum tekanan permukaan laut yang lebih rendah >= 1,2 hPa dari sekelilingnya (radius 3 derajat)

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
BUDGET_MIN = 25                                           # batas waktu satu pemanggilan
STYLE = 3                                                 # naikkan bila tampilan peta berubah -> digambar ulang
STATION = "Stasiun Meteorologi Sultan Muhammad Salahuddin Bima"
LOGO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "logo_bmkg.png")
DETAIL_RUNS = 2                                           # run terbaru yang menyimpan rincian 3-jaman
NAVY = "#0b1f6b"
COAST = "#5b3411"
LATS = np.arange(LAT_S, LAT_N + 1e-6, DEG)                 # selatan -> utara
LONS = np.arange(LON_W, LON_E + 1e-6, DEG)
BIMA = (118.69, -8.54)
SFC = ["msl", "sp", "2t", "2d", "lsm"]
PL = ["u", "v", "r", "t"]
LEVELS = [925, 850, 700, 500, 200]
BLN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"]


# ------------------------------------------------------------------ data
def download(run, step, folder):
    """unduh satu langkah prakiraan dari satu run -> [berkas sfc, berkas pl]; galat bila run tidak tersedia di mana pun."""
    from ecmwf.opendata import Client
    last = None
    for source in ("ecmwf", "aws"):
        try:
            # bawaan pustaka = 500 kali ulang berjeda 2 menit (cermin AWS yang menjawab 503 membuat run macet berjam-jam)
            c = Client(source=source, maximum_retries=3, retry_after=15, use_server_retry_after=False)
            base = dict(date=run.strftime("%Y%m%d"), time=run.hour, type="fc", stream="oper", step=step)
            files = [os.path.join(folder, f"{n}_{run:%Y%m%d%H}_{step}.grib2") for n in ("sfc", "pl")]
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


# ------------------------------------------------------------------ pengolahan
def smooth(a, n=2):
    for _ in range(n):
        p = np.pad(a, 1, mode="edge")
        a = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:] + 4 * p[1:-1, 1:-1]) / 8.0
    return a


def waktu(t):
    return f"{t.day:02d} {BLN[t.month - 1]} {t.year}"


def elevation(F):
    """perkiraan tinggi medan (m) dari selisih tekanan permukaan dan tekanan muka laut."""
    return np.maximum(0.0, 29.27 * F[("2t", 0)] * np.log(F[("msl", 0)] / F[("sp", 0)]))


# ------------------------------------------------------------------ tanda otomatis C dan L
def ring(i, j, radius, n=24):
    """titik grid pada lingkaran (derajat) mengelilingi (baris j, kolom i), berurutan berlawanan jarum jam."""
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    r = radius / DEG
    return np.rint(j + r * np.sin(th)).astype(int), np.rint(i + r * np.cos(th)).astype(int), th


def thin(found, gap):
    """ambil yang skornya tertinggi, buang yang berjarak < gap derajat dari yang sudah diambil."""
    kept = []
    for item in sorted(found, key=lambda f: -f[0]):
        if all(np.hypot(item[1] - k[1], item[2] - k[2]) >= gap for k in kept):
            kept.append(item)
    return kept


def find_vortices(u, v, elev):
    """pusat sirkulasi siklonik -> [(skor, lon, lat)]"""
    u, v = smooth(u, 4), smooth(v, 4)
    spd = np.hypot(u, v)
    high = smooth(elev, 6)
    edge, found = int(2.0 / DEG) + 1, []
    for j in range(edge, len(LATS) - edge):
        for i in range(edge, len(LONS) - edge):
            lat = LATS[j]
            if high[j, i] > 400 or spd[j, i] > 6.0:                  # 925 hPa di bawah tanah / bukan pusat yang tenang
                continue
            jj, ii, th = ring(i, j, 1.5)
            ru, rv = u[jj, ii], v[jj, ii]
            if spd[j, i] > 0.75 * spd[jj, ii].mean():
                continue
            ang = np.arctan2(rv, ru)
            turn = np.angle(np.exp(1j * (np.roll(ang, -1) - ang))).sum() / (2 * np.pi)
            if round(turn) != 1:                                     # +1 = pusaran; -1 = pelana
                continue
            tang = -ru * np.sin(th) + rv * np.cos(th)                # positif = berlawanan jarum jam
            sense = np.sign(tang.mean()) if abs(lat) < 2.0 else np.sign(lat)
            good = float((sense * tang > 0).mean())
            mean = float(sense * tang.mean())
            if mean < 1.5 or good < 0.8:
                continue
            found.append((mean * good, float(LONS[i]), float(lat)))
    return thin(found, 4.0)


def find_lows(msl, elev):
    """minimum tekanan muka laut -> [(kedalaman, lon, lat, hPa)]"""
    p = smooth(msl, 12)
    win, edge, found = int(2.0 / DEG), int(1.5 / DEG), []
    for j in range(edge, len(LATS) - edge):
        for i in range(edge, len(LONS) - edge):
            c = p[j, i]
            if elev[j, i] > 200 or c > p[max(j - win, 0):j + win + 1, max(i - win, 0):i + win + 1].min():
                continue
            jj, ii, _ = ring(i, j, 3.0)
            inside = (jj >= 0) & (jj < len(LATS)) & (ii >= 0) & (ii < len(LONS))
            if inside.mean() < 0.65:                                 # terlalu di tepi untuk dinilai
                continue
            around = p[jj[inside], ii[inside]]
            depth = float(around.mean() - c)
            if depth >= 1.2 and (around > c + 0.3).all():
                found.append((depth, float(LONS[i]), float(LATS[j]), float(msl[max(j - 2, 0):j + 3, max(i - 2, 0):i + 3].min())))
    return thin(found, 6.0)


# ------------------------------------------------------------------ gambar
def mark(ax, lon, lat, letter, note=None):
    import matplotlib.patheffects as pe
    halo = [pe.withStroke(linewidth=3.5, foreground="white")]
    ax.text(lon, lat, letter, color="#d3121a", fontsize=19, fontweight="bold", ha="center", va="center", zorder=8, path_effects=halo)
    if note:
        ax.text(lon, lat - 1.3, note, color="#d3121a", fontsize=8, fontweight="bold", ha="center", va="top", zorder=8, path_effects=halo)


def frame(F, title, run, step, land=False, note=""):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import FancyBboxPatch, Rectangle
    fig = plt.figure(figsize=(12, 8.7), dpi=105)
    ax = fig.add_axes([0.045, 0.082, 0.862, 0.757])
    ax.set_xlim(LON_W, LON_E)
    ax.set_ylim(LAT_S, LAT_N)
    ax.set_aspect("equal", adjustable="box")
    ax.set_xticks(range(90, 146, 5), [f"{x}°E" for x in range(90, 146, 5)], fontsize=8)
    ax.set_yticks(range(-20, 16, 5), [f"{abs(y)}°{'S' if y < 0 else 'N' if y else ''}" for y in range(-20, 16, 5)], fontsize=8)
    ax.grid(color="#7a8794", lw=0.4, ls=":", zorder=2)
    lsm = F[("lsm", 0)]
    if land:                                                     # laut biru muda, daratan hijau menurut tinggi medan
        ax.set_facecolor("#d6efff")
        ax.contourf(LONS, LATS, lsm, levels=[0.5, 2], colors=["#2f8f2f"], zorder=1)
        ax.contourf(LONS, LATS, np.where(lsm >= 0.5, elevation(F), np.nan), levels=[150, 400, 800, 1300, 2000, 6000],
                    colors=["#62ad34", "#a6c938", "#dccf4a", "#c99a3c", "#a8652f"], zorder=1)
    ax.contour(LONS, LATS, lsm, levels=[0.5], colors="#1f4d1f" if land else COAST, linewidths=0.8, zorder=4)
    ax.plot(*BIMA, marker="*", ms=11, mfc="#e11", mec="white", mew=0.8, ls="none", zorder=9)
    ax.annotate("Bima", BIMA, xytext=(5, -11), textcoords="offset points", fontsize=8.5, fontweight="bold", zorder=9,
                bbox=dict(boxstyle="round,pad=0.15", fc="white", ec="none", alpha=0.85))

    # kop biru tua: logo, identitas stasiun, judul, waktu
    fig.add_artist(Rectangle((0, 0.868), 1, 0.132, transform=fig.transFigure, color=NAVY, zorder=0))
    fig.add_artist(FancyBboxPatch((0.012, 0.878), 0.076, 0.112, boxstyle="round,pad=0,rounding_size=0.008",
                                  transform=fig.transFigure, fc="white", ec="none", zorder=1))
    logo = fig.add_axes([0.016, 0.882, 0.068, 0.104], zorder=2)
    logo.imshow(plt.imread(LOGO), interpolation="antialiased")
    logo.axis("off")
    valid = run + dt.timedelta(hours=step)
    wita = valid + dt.timedelta(hours=8)
    fig.text(0.102, 0.962, "BADAN METEOROLOGI, KLIMATOLOGI, DAN GEOFISIKA", color="white", fontsize=9.5, va="center")
    fig.text(0.102, 0.933, STATION.upper(), color="white", fontsize=10.5, fontweight="bold", va="center")
    fig.text(0.102, 0.895, title, color="#ffe27a", fontsize=12, fontweight="bold", va="center")
    fig.add_artist(Rectangle((0.708, 0.882), 0.0012, 0.104, transform=fig.transFigure, color="white", zorder=1))
    fig.text(0.722, 0.964, f"PRAKIRAAN +{step} JAM" if step else "ANALISIS", color="#ffb347" if step else "white",
             fontsize=11, fontweight="bold", va="center")
    fig.text(0.722, 0.931, f"BERLAKU : {waktu(valid)}  {valid.hour:02d} UTC", color="white", fontsize=9.5, va="center")
    fig.text(0.722, 0.904, f"               = {waktu(wita)}  {wita.hour:02d}.00 WITA", color="white", fontsize=9.5, va="center")
    fig.text(0.722, 0.884, f"RUN MODEL : {waktu(run)} {run.hour:02d} UTC", color="#c9d4ff", fontsize=8, va="center")
    fig.text(0.045, 0.036, f"Dibuat oleh: {STATION} (BMKG)", fontsize=8.5, fontweight="bold", color="#222")
    fig.text(0.045, 0.014, "Sumber data: ECMWF IFS 0,25° open data (CC BY 4.0). Keluaran model, diolah otomatis (MOSAIC). " + note,
             fontsize=8, color="#444")
    return fig, ax


def shaded(fig, ax, z, levels, cmap, label, lines=None, extend="both"):
    cf = ax.contourf(LONS, LATS, z, levels=levels, cmap=cmap, extend=extend, zorder=1)
    if lines:
        cs = ax.contour(LONS, LATS, smooth(np.nan_to_num(z, nan=0.0), 1), levels=lines, colors="#7a4a1e", linewidths=0.45, zorder=3)
        ax.clabel(cs, fmt="%g", fontsize=7)
    cax = fig.add_axes([0.926, 0.13, 0.017, 0.66])                # skala warna tegak di kanan
    cb = fig.colorbar(cf, cax=cax, ticks=levels)
    cax.set_title(label, fontsize=8.5, pad=12)
    cb.ax.tick_params(labelsize=8)


def save(fig, path):
    import io
    import matplotlib.pyplot as plt
    from PIL import Image
    buf = io.BytesIO()
    fig.savefig(buf, format="png")
    plt.close(fig)
    Image.open(buf).convert("RGB").quantize(colors=200, method=Image.Quantize.MAXCOVERAGE, dither=Image.Dither.NONE).save(path, optimize=True)


def suffix(hh, step):
    return f"{hh}_p{step}" if step else hh


def ids_for(step):
    """peta yang dibuat untuk satu langkah prakiraan."""
    return [m["id"] for m in P.MODEL_MAPS if step in m["leads"]]


def draw_all(F, run, step, folder):
    """gambar semua peta satu waktu (run + langkah) -> {id: nama berkas}"""
    from matplotlib.colors import LinearSegmentedColormap, ListedColormap
    os.makedirs(folder, exist_ok=True)
    tail = suffix(f"{run.hour:02d}", step)
    want = set(ids_for(step))
    done = {}

    def out(fig, mid):
        done[mid] = f"{mid}_{tail}.png"
        save(fig, os.path.join(folder, done[mid]))

    if want & {"isobar", "angin925"}:
        elev = elevation(F)
        lows = find_lows(F[("msl", 0)] / 100.0, elev)

    if "isobar" in want:
        msl = smooth(F[("msl", 0)] / 100.0, 40)                   # reduksi ke muka laut di pegunungan bergerigi
        fig, ax = frame(F, "ISOBAR — TEKANAN PERMUKAAN LAUT (hPa)", run, step, land=True,
                        note="L = tekanan rendah (deteksi otomatis).")
        lv = np.arange(np.floor(msl.min()), np.ceil(msl.max()) + 1, 1)
        cs = ax.contour(LONS, LATS, msl, levels=lv, colors="#14267f", linewidths=[1.5 if v % 4 == 0 else 0.75 for v in lv], zorder=5)
        ax.clabel(cs, fmt="%d", fontsize=7.5)
        for _d, lon, lat, hpa in lows:
            mark(ax, lon, lat, "L", f"{hpa:.0f} hPa")
        out(fig, "isobar")

    if "angin925" in want:
        import matplotlib.patheffects as pe
        u, v = F[("u", 925)], F[("v", 925)]
        kt = np.hypot(u, v) * 1.94384
        eddies = find_vortices(u, v, elev)
        fig, ax = frame(F, "STREAMLINE ANGIN LAPISAN 925 hPa (± 3000 kaki)", run, step, land=True,
                        note="C = sirkulasi siklonik, L = tekanan rendah (deteksi otomatis).")
        ax.streamplot(LONS, LATS, u, v, density=2.3, color="#1626a8", linewidth=0.8, arrowsize=1.1, arrowstyle="-|>", zorder=5)
        ax.set_xlim(LON_W, LON_E)
        ax.set_ylim(LAT_S, LAT_N)
        taken = [(l[1], l[2]) for l in lows] + [(e[1], e[2]) for e in eddies] + [BIMA]
        for row, lat in enumerate(range(-17, 14, 6)):            # angka kecepatan angin
            for lon in range(93 + 4 * (row % 2), 144, 8):
                if all(np.hypot(lon - x, lat - y) > 2.2 for x, y in taken):
                    j, i = int(round((lat - LAT_S) / DEG)), int(round((lon - LON_W) / DEG))
                    ax.text(lon, lat, f"{kt[j - 2:j + 3, i - 2:i + 3].mean():.0f} kt", color="#d3121a", fontsize=8.5,
                            fontweight="bold", ha="center", va="center", zorder=7,
                            path_effects=[pe.withStroke(linewidth=2.5, foreground="white")])
        for _d, lon, lat, hpa in lows:
            mark(ax, lon, lat, "L", f"{hpa:.0f} hPa")
        for _s, lon, lat in eddies:
            if all(np.hypot(lon - l[1], lat - l[2]) > 2.5 for l in lows):
                mark(ax, lon, lat, "C")
        out(fig, "angin925")

    # kelembapan relatif: kuning-jingga = kering, biru = lembap
    rh_map = ListedColormap(["#a63a06", "#e06a12", "#fda427", "#fee391", "#f8f8f6", "#d3e7f1", "#94c5df", "#4694c4", "#2166ac", "#0a3161"])
    for L in (850, 700, 500, 200):
        if f"rh{L}" in want:
            rh = np.clip(rh_to_water(F[("r", L)], F[("t", L)]), 0, 100)
            fig, ax = frame(F, f"KELEMBAPAN RELATIF LAPISAN {L} hPa", run, step)
            shaded(fig, ax, smooth(rh), list(range(0, 101, 10)), rh_map, "RH (%)", lines=[40, 70], extend="neither")
            out(fig, f"rh{L}")

    # indeks labilitas
    if want & {"kindex", "si", "li"}:
        k, si, li = indices(F)
        warm = LinearSegmentedColormap.from_list("warm", ["#f4f6f8", "#d6ecd2", "#f6e27a", "#f2a259", "#d8503f", "#7d1f5c"])
        if "kindex" in want:
            fig, ax = frame(F, "K INDEX (makin tinggi = potensi badai guntur)", run, step)
            shaded(fig, ax, smooth(k), [15, 20, 25, 30, 32, 34, 36, 38, 40], warm, "K (°C)")
            out(fig, "kindex")
        for mid, z, title in (("si", si, "SHOWALTER INDEX (makin negatif = labil)"),
                              ("li", li, "LIFTED INDEX PERMUKAAN (makin negatif = labil)")):
            if mid in want:
                fig, ax = frame(F, title, run, step)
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


def trim(root, days):
    """run di luar DETAIL_RUNS terbaru: buang rincian yang bukan kelipatan 12 jam."""
    runs = sorted({e["source_time"] for d in days.values() for e in d.get("maps", {}).values() if e.get("model")}, reverse=True)
    keep = set(runs[:DETAIL_RUNS])
    for d in days.values():
        for key, e in list(d.get("maps", {}).items()):
            if e.get("model") and e["source_time"] not in keep and e.get("lead", 0) % 12:
                path = os.path.join(root, e["file"])
                if os.path.exists(path):
                    os.remove(path)
                del d["maps"][key]


def main(root=P.ROOT, now=None, redo=False, fetch=download):
    now = now or dt.datetime.now(dt.timezone.utc)
    today = now.astimezone(P.WITA).date()
    old = P.read_manifest(os.path.join(root, "peta_arsip.js"))
    days = old.get("days", {})
    new = 0
    runs = wanted_runs(now)
    started = time.monotonic()

    def have(run, step):
        maps = days.get(run.date().isoformat(), {}).get("maps", {})
        tail = suffix(f"{run.hour:02d}", step)
        return all(maps.get(f"{mid}_{tail}", {}).get("v") == STYLE for mid in ids_for(step))

    newer, out_of_time = 0, False                                    # newer = run lebih baru yang sudah ada isinya
    for run in runs:
        if out_of_time:
            break
        date, fails = run.date().isoformat(), 0
        for step in (P.LEADS if newer < DETAIL_RUNS else P.LEADS_ARSIP):
            if not redo and have(run, step):
                continue
            if time.monotonic() - started > BUDGET_MIN * 60:         # juga bila semuanya gagal: job tidak boleh habis waktu
                P.log("batas waktu — sisanya dikerjakan run berikutnya")
                out_of_time = True
                break
            try:
                with tempfile.TemporaryDirectory() as tmp:
                    F = read_fields(fetch(run, step, tmp))
                files = draw_all(F, run, step, os.path.join(root, "peta", date))
            except Exception as e:                                   # run belum terbit / sumber putus
                P.log(f"::warning::peta model {date} {run.hour:02d}Z +{step} gagal: {str(e)[:150]}")
                fails += 1
                if step == 0 or fails >= 2:                          # run belum ada, atau sumber sedang bermasalah
                    break
                continue
            day = days.setdefault(date, {})
            day.setdefault("idx", {})
            tail = suffix(f"{run.hour:02d}", step)
            for mid, name in files.items():
                day.setdefault("maps", {})[f"{mid}_{tail}"] = {
                    "file": f"peta/{date}/{name}", "fetched": P.iso(now), "source_time": P.iso(run),
                    "valid": P.iso(run + dt.timedelta(hours=step)), "lead": step, "stale": False, "model": True, "v": STYLE}
            new += 1
            P.log(f"peta model {date} {run.hour:02d}Z +{step}: {len(files)} gambar")
            days = P.prune(root, days, today)
            trim(root, days)
            P.write_manifest(root, old, days, now)
        if any(k.startswith("isobar_") for k in days.get(date, {}).get("maps", {})
               if days[date]["maps"][k].get("source_time") == P.iso(run)):
            newer += 1
    if new:
        return 0
    # tidak ada yang baru: normal bila arsip masih mutakhir (jam lama yang sudah hilang dari server tidak dihitung galat)
    for run in runs[:3]:
        if f"isobar_{run.hour:02d}" in days.get(run.date().isoformat(), {}).get("maps", {}):
            P.log("tidak ada peta model baru")
            return 0
    P.log("tidak ada peta model yang berhasil dibuat — arsip tidak diubah")
    return 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--ulang", action="store_true", help="gambar ulang semua peta")
    sys.exit(main(redo=ap.parse_args().ulang))
