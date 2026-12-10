"""Regenerate cases.json: expectations shared by the TS and Python outline tests.

Values are computed here INDEPENDENTLY of both implementations (numpy for the
covariance and Mahalanobis distance, the F(2, m) closed form written out once),
so either implementation drifting from the other -- or from the maths -- fails.
Run: python tests/fixtures/cluster_outline/make_cases.py
"""
import json
from pathlib import Path

import numpy as np

P = 0.95


def f2(p, m):
    return (m / 2) * ((1 - p) ** (-2 / m) - 1)


def k_pred(n, p=P):
    return float(np.sqrt(2 * (n - 1) * (n + 1) / (n * (n - 2)) * f2(p, n - 2)))


rng = np.random.default_rng(20261210)
ellipses = []
for n, cov in ((5, [[4.0, 1.5], [1.5, 1.0]]), (12, [[1.0, -0.8], [-0.8, 2.0]]), (40, [[9.0, 0.0], [0.0, 0.25]])):
    pts = rng.multivariate_normal([100.0, 50.0], cov, size=n)
    pts = np.vstack([pts, [[100.0 + 12 * np.sqrt(cov[0][0]), 50.0]]])   # one far point
    m = pts.mean(axis=0)
    s = np.cov(pts.T, ddof=1)
    d2 = np.einsum("ij,jk,ik->i", pts - m, np.linalg.inv(s), pts - m)
    k = k_pred(len(pts))
    ellipses.append({
        "points": [{"x": round(float(x), 6), "y": round(float(y), 6)} for x, y in pts],
        "center": {"x": float(m[0]), "y": float(m[1])},
        "cov": {"xx": float(s[0, 0]), "xy": float(s[0, 1]), "yy": float(s[1, 1])},
        "k": k,
        "mahalanobis2": [float(v) for v in d2],
        "outside": [bool(v > k * k) for v in d2],
    })
# the stored points were rounded: recompute every expectation from the rounded values
for e in ellipses:
    pts = np.array([[p["x"], p["y"]] for p in e["points"]])
    m = pts.mean(axis=0)
    s = np.cov(pts.T, ddof=1)
    d2 = np.einsum("ij,jk,ik->i", pts - m, np.linalg.inv(s), pts - m)
    e.update(center={"x": float(m[0]), "y": float(m[1])}, cov={"xx": float(s[0, 0]), "xy": float(s[0, 1]), "yy": float(s[1, 1])},
             mahalanobis2=[float(v) for v in d2], outside=[bool(v > e["k"] ** 2) for v in d2])

cases = {
    "coverage": P,
    "min_n": 5,
    "hull_pad": 0.035,
    "f2_quantile": [{"p": P, "m": m, "value": f2(P, m)} for m in (1, 3, 5, 10, 100)],
    "prediction_scale": [{"n": n, "value": k_pred(n)} for n in (5, 6, 10, 30, 1000)],
    "chi2_limit": float(np.sqrt(-2 * np.log(1 - P))),   # chi-square(2) radius, the n -> inf limit
    "hull": [
        {"points": [{"x": 0, "y": 0}, {"x": 2, "y": 0}, {"x": 2, "y": 2}, {"x": 0, "y": 2}, {"x": 1, "y": 1}, {"x": 1, "y": 0}],
         "vertices": 4, "area": 4.0},
        {"points": [{"x": 0, "y": 0}, {"x": 1, "y": 1}, {"x": 2, "y": 2}], "vertices": 2, "area": 0.0},
        {"points": [{"x": 3, "y": 4}, {"x": 3, "y": 4}], "vertices": 1, "area": 0.0},
    ],
    "padded_hull_bbox": [
        {"points": [{"x": 1000, "y": 10}], "span": {"x": 4000, "y": 200},
         "bbox": [1000 - 0.035 * 4000, 10 - 0.035 * 200, 1000 + 0.035 * 4000, 10 + 0.035 * 200]},
        {"points": [{"x": 0, "y": 0}, {"x": 100, "y": 50}], "span": {"x": 1000, "y": 1000},
         "bbox": [-35, -35, 135, 85]},
    ],
    "ellipses": ellipses,
    "too_few": {"points": [{"x": 0, "y": 0}, {"x": 1, "y": 0}, {"x": 0, "y": 1}, {"x": 1, "y": 1}]},
}
Path(__file__).with_name("cases.json").write_text(json.dumps(cases, indent=1) + "\n")
print("ok", [sum(e["outside"]) for e in ellipses])
