# -*- coding: utf-8 -*-
"""
verify_tetangga.py — uji pendekatan "titik sekitar" (neighbourhood) untuk kategori hujan SEDANG/LEBAT.

Masalah: model global meratakan hujan konvektif -> hujan deras jarang muncul tepat di titik kecamatan, padahal sering muncul di
kotak grid tetangga (posisi awan meleset 10–30 km). Uji: apakah "nilai tertinggi rata² 4 model di titik-titik dalam radius R km"
lebih baik menangkap hujan >=5 / >=10 mm/3 jam (CMORPH) daripada nilai titik itu saja?

Prakiraan: Open-Meteo previous runs (lead 0 & 1) di semua titik (stasiun + grid 0,15°) dalam radius dari 11 titik verifikasi.
Pengamatan: verifikasi.js (CMORPH 0,25°). Cache prakiraan: pipeline/verify_tetangga_cache.json (tidak di-commit).

    python pipeline/verify_tetangga.py
"""
import datetime as dt
import json
import math
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import config as C  # noqa: E402

MODELS = ["ecmwf_ifs025", "gfs_seamless", "jma_gsm", "ecmwf_aifs025_single"]
LEADS = [0, 1]
CACHE = os.path.join(HERE, "verify_tetangga_cache.json")
RMAX = 30.0


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    return 6371 * 2 * math.asin(math.sqrt(math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2))


def main():
    t = open(os.path.join(ROOT, "verifikasi.js"), encoding="utf-8").read()
    V = json.loads(t[t.index("= ") + 2:].rstrip().rstrip(";"))
    n = V["n"]; start = dt.datetime.strptime(V["start"], "%Y-%m-%dT%H:00Z")
    wins = [start + dt.timedelta(hours=3 * i) for i in range(n)]
    allp = {p[0]: (p[2], p[3]) for p in C.ALL_POINTS}
    vp = {p["id"]: (p["lat"], p["lon"]) for p in V["pts"]}
    nb = {pid: sorted([(km(ll, allp[q]), q) for q in allp if km(ll, allp[q]) <= RMAX]) for pid, ll in vp.items()}
    need = sorted(set(q for v in nb.values() for _d, q in v))
    print(f"{len(vp)} titik verifikasi, {len(need)} titik tetangga (radius {RMAX:.0f} km)")
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    d0 = wins[0].date().isoformat(); d1 = (wins[-1] + dt.timedelta(hours=4)).date().isoformat()
    key0 = f"{d0}_{d1}"
    if cache.get("_range") != key0: cache = {"_range": key0}
    vars_ = ",".join("precipitation" + ("" if L == 0 else f"_previous_day{L}") for L in LEADS)
    for q in need:
        if q in cache: continue
        la, lo = allp[q]
        url = (f"https://previous-runs-api.open-meteo.com/v1/forecast?latitude={la}&longitude={lo}&hourly={vars_}&models={','.join(MODELS)}"
               f"&start_date={d0}&end_date={d1}&timezone=UTC")
        for k in range(5):
            try:
                h = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "mosaic-verify"}), timeout=180).read())["hourly"]; break
            except Exception as e:  # noqa
                print("  ulang", q, str(e)[:60]); time.sleep(40 * (k + 1))
        idx = {tt: i for i, tt in enumerate(h["time"])}
        rec = {}
        for L in LEADS:
            arr = []
            for w in wins:
                vals = []
                for m in MODELS:
                    a = h.get(f"precipitation{'' if L == 0 else f'_previous_day{L}'}_{m}")
                    s = [a[idx[(w + dt.timedelta(hours=k)).strftime('%Y-%m-%dT%H:00')]] if a and (w + dt.timedelta(hours=k)).strftime('%Y-%m-%dT%H:00') in idx else None for k in (1, 2, 3)]
                    vals.append(sum(s) if all(x is not None for x in s) else None)
                arr.append(round(sum(vals) / len(vals), 2) if all(x is not None for x in vals) else None)
            rec[str(L)] = arr
        cache[q] = rec
        json.dump(cache, open(CACHE, "w"))
        print("  ambil", q); time.sleep(2)

    def score(L, thr, rule):
        h_ = mi = fa = 0
        for pid in vp:
            o_ = V["obs"][pid]
            for i in range(n):
                o = o_[i]
                if o is None: continue
                f = rule(pid, i, L)
                if f is None: continue
                ob = o >= thr; h_ += ob and f; mi += ob and not f; fa += f and not ob
        return h_, mi, fa

    def val(q, i, L):
        return cache[q][str(L)][i]

    def nbmax(pid, i, L, R):
        v = [val(q, i, L) for d, q in nb[pid] if d <= R and val(q, i, L) is not None]
        return max(v) if v else None

    def nbmean(pid, i, L, R):
        v = [val(q, i, L) for d, q in nb[pid] if d <= R and val(q, i, L) is not None]
        return sum(v) / len(v) if v else None

    print("\nhujan teramati CMORPH >= ambang; T/L/AP = tepat/terlewat/alarm palsu")
    for L in LEADS:
        for thr in (5, 10):
            ev = sum(1 for pid in vp for x in V["obs"][pid] if x is not None and x >= thr)
            print(f"\n--- lead {L}, hujan >= {thr} mm/3 jam ({ev} kejadian) ---")
            self_pt = lambda pid, i, L: (lambda v: None if v is None else v)(min(nb[pid])[1] and val(min(nb[pid])[1], i, L))
            rules = [("titik itu saja, rata2 >= {T}", lambda pid, i, L, T: (lambda v: None if v is None else v >= T)(val(min(nb[pid])[1], i, L)))]
            for R in (15, 20, 30):
                rules.append((f"maks tetangga {R} km >= {{T}}", lambda pid, i, L, T, R=R: (lambda v: None if v is None else v >= T)(nbmax(pid, i, L, R))))
            for name, rf in rules:
                for T in ((2, 3, 5) if thr == 5 else (4, 6, 10)):
                    h_, mi, fa = score(L, thr, lambda pid, i, L, rf=rf, T=T: rf(pid, i, L, T))
                    csi = h_ / (h_ + mi + fa) if h_ + mi + fa else 0
                    print(f"  {name.format(T=T):32s} T/L/AP {h_:3d}/{mi:3d}/{fa:4d}  POD {h_/(h_+mi) if h_+mi else 0:.2f}  "
                          f"FAR {fa/(h_+fa) if h_+fa else 0:.2f}  CSI {csi:.3f}  bias {(h_+fa)/(h_+mi) if h_+mi else 0:.2f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
