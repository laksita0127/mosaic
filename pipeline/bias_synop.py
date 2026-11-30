# -*- coding: utf-8 -*-
"""
bias_synop.py — koreksi bias suhu, kelembapan, dan kecepatan angin model terhadap SYNOP Bima (WMO 97270), per model & per jam WITA.

Model global (±25 km) tidak menangkap angin laut di bandara (angin siang–sore 4–9 kt terlalu lemah) dan terlalu dingin pada malam
hari (hingga −2,6 °C). Bias dihitung dari N hari terakhir: rata² (model − pengamatan) per jam WITA, dihaluskan antar jam tetangga
dan ditarik ke 0 bila sampel sedikit. Prakiraan arsip = Open-Meteo historical-forecast (jam-jam awal tiap run).
Keluaran: synop_bias.js (window.SYNOP_BIAS) — dipakai halaman untuk titik di sekitar Stasiun Bima & TAF.

    python pipeline/bias_synop.py            # hitung dari 30 hari terakhir -> synop_bias.js
    python pipeline/bias_synop.py --test     # uji luar sampel: pelajari bias dari data lama, uji MAE pada 21 hari terakhir
"""
import argparse
import datetime as dt
import json
import math
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SYN = os.path.join(ROOT, "synop_97270.json")
OUT = os.path.join(ROOT, "synop_bias.js")
PT = (-8.5418, 118.6922)
MODELS = ["ecmwf_ifs025", "gfs_seamless", "jma_gsm", "ecmwf_aifs025_single"]
VARS = {"T": "temperature_2m", "RH": "relative_humidity_2m", "W": "wind_speed_10m"}      # W dalam km/jam (sama dengan det_data)
DAYS = int(os.environ.get("BIAS_DAYS", "30"))
SHRINK = 8          # sampel semu: bias ditarik ke 0 bila per jam < ±8 pasangan
# titik halaman yang dikoreksi: bandara + kecamatan di sekitar Teluk Bima (dataran rendah, <15 km dari stasiun)
POINTS = ["bandara", "asakota", "mpunda", "raba", "rasanaeb", "rasanaet", "palibelo", "woha", "bolo"]


def rh_from(t, td):
    if t is None or td is None: return None
    es = lambda x: 6.112 * math.exp(17.62 * x / (243.12 + x))
    return max(0.0, min(100.0, 100 * es(td) / es(t)))


def load_pairs(d0, d1):
    S = json.load(open(SYN, encoding="utf-8"))["hours"]
    q = (f"https://historical-forecast-api.open-meteo.com/v1/forecast?latitude={PT[0]}&longitude={PT[1]}&hourly={','.join(VARS.values())}"
         f"&models={','.join(MODELS)}&start_date={d0}&end_date={d1}&timezone=UTC&wind_speed_unit=kmh")
    h = json.loads(urllib.request.urlopen(urllib.request.Request(q, headers={"User-Agent": "mosaic-bias"}), timeout=180).read())["hourly"]
    idx = {t: i for i, t in enumerate(h["time"])}
    rows = []                                                       # (tanggal WITA, jam WITA, {var: obs}, {model: {var: fc}})
    for k, v in S.items():
        i = idx.get(k[:13] + ":00")
        if i is None: continue
        w = dt.datetime.strptime(k, "%Y-%m-%dT%H:%MZ") + dt.timedelta(hours=8)
        obs = {"T": v.get("T"), "RH": rh_from(v.get("T"), v.get("Td")), "W": v["spd"] * 1.852 if v.get("spd") is not None else None}
        fc = {m: {var: h.get(f"{om}_{m}", [None] * len(h["time"]))[i] for var, om in VARS.items()} for m in MODELS}
        rows.append((w.date(), w.hour, obs, fc))
    return rows


def fit(rows):
    out = {}
    for m in MODELS:
        out[m] = {}
        for var in VARS:
            acc = [[] for _ in range(24)]
            for _d, hr, obs, fc in rows:
                if obs[var] is None or fc[m][var] is None: continue
                acc[hr].append(fc[m][var] - obs[var])
            raw = [(sum(a) / len(a), len(a)) if a else (0.0, 0) for a in acc]
            sm = []
            for hr in range(24):                                     # haluskan dengan jam tetangga (bobot 1-2-1), tarik ke 0 bila sampel kecil
                w_ = [(raw[(hr + k) % 24], wk) for k, wk in ((-1, 1), (0, 2), (1, 1))]
                num = sum(b * n * wk for (b, n), wk in w_); den = sum(n * wk for (b, n), wk in w_)
                b = num / den if den else 0.0
                n = raw[hr][1]
                sm.append(round(b * n / (n + SHRINK), 2))
            out[m][var] = sm
        out[m]["n"] = [sum(1 for r in rows if r[1] == hr and r[2]["T"] is not None and r[3][m]["T"] is not None) for hr in range(24)]
    return out


def mae(rows, bias=None):
    res = {}
    for m in MODELS:
        res[m] = {}
        for var in VARS:
            e = [abs(fc[m][var] - (bias[m][var][hr] if bias else 0) - obs[var]) for _d, hr, obs, fc in rows if obs[var] is not None and fc[m][var] is not None]
            res[m][var] = sum(e) / len(e) if e else float("nan")
    # rata² 4 model (dipakai halaman untuk "Kesepakatan")
    res["rata2"] = {}
    for var in VARS:
        e = []
        for _d, hr, obs, fc in rows:
            vals = [fc[m][var] - (bias[m][var][hr] if bias else 0) for m in MODELS if fc[m][var] is not None]
            if obs[var] is not None and vals: e.append(abs(sum(vals) / len(vals) - obs[var]))
        res["rata2"][var] = sum(e) / len(e) if e else float("nan")
    return res


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--test", action="store_true"); a = ap.parse_args()
    S = json.load(open(SYN, encoding="utf-8"))["hours"]
    last = (dt.datetime.strptime(max(S), "%Y-%m-%dT%H:%MZ") + dt.timedelta(hours=8)).date() - dt.timedelta(days=1)
    if a.test:
        d0 = last - dt.timedelta(days=90)
        rows = load_pairs(d0.isoformat(), last.isoformat())
        split = last - dt.timedelta(days=21)
        # uji bergulir: bias untuk tiap minggu uji dipelajari dari 30 hari SEBELUM minggu itu
        test = [r for r in rows if r[0] > split]
        tot_raw = {}; tot_cor = {}
        lab = {"T": "Suhu (°C)", "RH": "RH (%)", "W": "Angin (km/jam)"}
        weeks = sorted(set((r[0] - split).days // 7 for r in test))
        before = mae(test)
        cor_rows = []
        for wk in weeks:
            ws = split + dt.timedelta(days=7 * wk)
            train = [r for r in rows if ws - dt.timedelta(days=DAYS) < r[0] <= ws]
            b = fit(train)
            cor_rows.append(([r for r in test if (r[0] - split).days // 7 == wk], b))
        print(f"Uji luar sampel: {len(test)} jam ({split + dt.timedelta(days=1)} .. {last}); bias dari {DAYS} hari sebelum tiap minggu uji")
        print(f"{'':8s}" + "".join(f"{lab[v]:>24s}" for v in VARS))
        for m in MODELS + ["rata2"]:
            line = f"{m[:8]:8s}"
            for var in VARS:
                if m == "rata2":
                    e = []
                    for rr, b in cor_rows:
                        for _d, hr, obs, fc in rr:
                            vals = [fc[mm][var] - b[mm][var][hr] for mm in MODELS if fc[mm][var] is not None]
                            if obs[var] is not None and vals: e.append(abs(sum(vals) / len(vals) - obs[var]))
                else:
                    e = [abs(fc[m][var] - b[m][var][hr] - obs[var]) for rr, b in cor_rows for _d, hr, obs, fc in rr if obs[var] is not None and fc[m][var] is not None]
                after = sum(e) / len(e) if e else float("nan")
                line += f"   MAE {before[m][var]:5.2f} -> {after:5.2f}"
            print(line)
        return 0
    d0 = last - dt.timedelta(days=DAYS)
    rows = load_pairs(d0.isoformat(), last.isoformat())
    b = fit(rows)
    payload = {"generated": dt.datetime.utcnow().strftime("%Y-%m-%dT%H:%MZ"), "station": "97270", "period": [d0.isoformat(), last.isoformat()],
               "units": {"T": "°C", "RH": "%", "W": "km/jam"}, "note": "bias = model − pengamatan, per jam WITA (indeks 0..23); koreksi = nilai model − bias",
               "points": POINTS, "models": b}
    with open(OUT, "w", encoding="utf-8") as f:
        f.write("// dibuat otomatis oleh pipeline/bias_synop.py - JANGAN diedit tangan" + chr(10))
        f.write("window.SYNOP_BIAS = " + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";" + chr(10))
    print(f"tulis {OUT}: periode {d0}..{last}, {len(rows)} jam")
    for m in MODELS:
        print(f"  {m:22s} T siang/malam {b[m]['T'][14]:+.1f}/{b[m]['T'][22]:+.1f} °C | angin 14 WITA {b[m]['W'][14]:+.1f} km/j")
    return 0


if __name__ == "__main__":
    sys.exit(main())
