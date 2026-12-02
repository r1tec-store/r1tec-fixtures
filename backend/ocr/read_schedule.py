"""Read one Alwan schedule-table image (open-source RapidOCR / PaddleOCR models, offline).

Prints JSON: {"table": bool, "weekday": 0-6 (Sunday=0)|null, "seen": rows found,
              "rows": [{"time", "ampm", "channel", "home", "away"}]}
Anything that is not a table (adverts, posters) gives {"table": false}.
A channel number is kept only when two different models agree on it.
"""
import json
import os
import re
import sys

import cv2
import numpy as np
from rapidocr import LangRec, ModelType, OCRVersion, RapidOCR

SCALE = 3
TIME = re.compile(r"^(\d{1,2})[:.](\d{2})\s*([AP])\.?M", re.I)
WEEKDAYS = {"الاحد": 0, "الاثنين": 1, "الثلاثاء": 2, "الاربعاء": 3, "الخميس": 4, "الجمعه": 5, "السبت": 6}


def engine(lang):
    params = {"Rec.lang_type": lang, "Rec.ocr_version": OCRVersion.PPOCRV5, "Rec.model_type": ModelType.MOBILE,
              "Global.log_level": "error", "Global.text_score": 0.3}
    if os.environ.get("OCR_MODEL_DIR"):
        params["Global.model_root_dir"] = os.environ["OCR_MODEL_DIR"]
    return RapidOCR(params=params)


def rec(eng, img):
    if img.size == 0:
        return "", 0.0
    r = eng(img, use_det=False, use_cls=False, use_rec=True)
    return (r.txts[0].strip(), float(r.scores[0])) if r.txts else ("", 0.0)


def norm(s):
    return re.sub(r"[^ء-ي]", "", re.sub("[أإآ]", "ا", s).replace("ة", "ه"))


def main(path):
    src = cv2.imread(path)
    if src is None:
        raise SystemExit("cannot read image")
    h, w = src.shape[:2]
    big = cv2.resize(src, (w * SCALE, h * SCALE), interpolation=cv2.INTER_CUBIC)
    ar, en = engine(LangRec.ARABIC), engine(LangRec.EN)
    res = ar(big)
    toks = [(float(b[:, 0].mean()) / SCALE, float(b[:, 1].mean()) / SCALE, t.strip(), float(s))
            for b, t, s in zip(res.boxes, res.txts, res.scores)] if res.txts else []

    times = sorted([(y, x, m) for x, y, t, s in toks if s > 0.8 and (m := TIME.match(t))], key=lambda r: r[0])
    nums = [x for x, y, t, s in toks if re.fullmatch(r"\d{1,2}", t) and x > 0.8 * w]
    if len(times) < 2 or len(nums) < 2:
        return {"table": False}
    tx, nx = float(np.median([r[1] for r in times])), float(np.median(nums))
    times = [r for r in times if abs(r[1] - tx) < 0.05 * w]
    # Arabic names sit between the time column and the number column, in two columns.
    mids = [x for x, y, t, s in toks if s > 0.85 and len(norm(t)) >= 3 and tx + 0.08 * w < x < nx - 0.08 * w
            and min(abs(y - r[0]) for r in times) < 14]
    if len(mids) < 2:
        return {"table": False}
    cut = (tx + nx) / 2
    left, right = [x for x in mids if x < cut - 10], [x for x in mids if x > cut + 10]
    if not left or not right:
        return {"table": False}
    ax, hx = float(np.median(left)), float(np.median(right))

    def crop(x0, x1, y0, y1):
        x0, x1, y0, y1 = (int(max(0, v) * SCALE) for v in (x0, x1, y0, y1))
        return big[y0:y1, x0:x1]

    mid = (ax + hx) / 2
    rows = []
    ys = [r[0] for r in times]
    for i, (y, x, m) in enumerate(times):
        gaps = [abs(ys[j] - y) for j in (i - 1, i + 1) if 0 <= j < len(ys)]
        half = min(15.0, max(9.0, min(gaps) / 2 - 0.5))

        # Channel number: vote inside each model, then require both models to agree.
        reads = []
        for eng in (ar, en):
            c = {}
            for dx in (14, 18, 22):
                for dh in (1, 3):
                    t, s = rec(eng, crop(nx - dx, nx + dx, y - half + dh, y + half - dh))
                    if re.fullmatch(r"[1-9]|10", t) and s > 0.6:
                        c[t] = c.get(t, 0) + 1
            reads.append(c)
        best = [max(c, key=c.get) if c and max(c.values()) > sum(c.values()) * 0.8 else None for c in reads]
        if best[0] is None or best[0] != best[1]:
            continue

        def name(cx, lo, hi):
            cands = [(s, t) for x2, y2, t, s in toks if abs(x2 - cx) < 30 and abs(y2 - y) < half and len(norm(t)) >= 2]
            for wd in (46, 56, 64):
                t, s = rec(ar, crop(max(lo, cx - wd), min(hi, cx + wd), y - half, y + half))
                if len(norm(t)) >= 2:
                    cands.append((s, t))
            return max(cands, default=(0.0, ""))

        hs, home = name(hx, mid + 8, nx - 45)
        as_, away = name(ax, tx + 60, mid - 8)
        if max(hs, as_) < 0.85 or min(hs, as_) < 0.4:
            continue
        rows.append({"time": f"{int(m[1])}:{m[2]}", "ampm": m[3].lower(), "channel": best[0], "home": home, "away": away})

    # Weekday from the header; the caller combines it with the post time to get the date.
    heads = [t for x, y, t, s in toks if y < 0.17 * h]
    heads += [rec(ar, crop(0.3 * w, 0.7 * w, y0 * h, y1 * h))[0] for y0, y1 in ((0.08, 0.15), (0.085, 0.145))]
    weekday = next((v for t in heads for k, v in WEEKDAYS.items() if k in norm(t)), None)
    return {"table": True, "weekday": weekday, "seen": len(times), "rows": rows}


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(main(sys.argv[1]), ensure_ascii=False))
