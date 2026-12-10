"""Cluster outlines for exported scatter figures: padded convex hull or 95 %
prediction ellipse around each displayed call.

Python twin of ``frontend/src/lib/cluster-outline.ts`` -- same constants, same
arithmetic, checked against the same fixture
(``tests/fixtures/cluster_outline/cases.json``) so the PDF/XLSX/PPTX figures
draw what the screen draws.

Both outlines are DESCRIPTIVE. Calls come from the 1-D mixture on the
arcsine-sqrt FAM fraction and the radial boundary rays
(``app/processing/clustering.py``); nothing here changes a call.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Sequence

import numpy as np

CLUSTER_OUTLINE_MODES = ("off", "hull", "ellipse")
HULL_PAD = 0.035
ELLIPSE_COVERAGE = 0.95
ELLIPSE_MIN_N = 5

Point = tuple[float, float]


def convex_hull(points: Sequence[Point]) -> list[Point]:
    """Andrew's monotone chain; counter-clockwise, no closing repeat, collinear dropped."""
    pts = sorted(set((float(x), float(y)) for x, y in points))
    if len(pts) <= 2:
        return pts

    def cross(o: Point, a: Point, b: Point) -> float:
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[Point] = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: list[Point] = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def padded_hull(points: Sequence[Point], span: Point, pad: float = HULL_PAD, segments: int = 24) -> list[Point]:
    """Hull of the points each padded by a circle of ``pad`` x axis span, as a
    closed ring; worked in span-normalised units. Empty for no points."""
    if not points:
        return []
    sx = span[0] if span[0] > 0 else 1.0
    sy = span[1] if span[1] > 0 else 1.0
    ring = [
        (x / sx + pad * math.cos(2 * math.pi * k / segments), y / sy + pad * math.sin(2 * math.pi * k / segments))
        for x, y in points for k in range(segments)
    ]
    hull = [(x * sx, y * sy) for x, y in convex_hull(ring)]
    return hull + hull[:1]


def f2_quantile(p: float, m: float) -> float:
    """Upper quantile of F(2, m), closed form."""
    return (m / 2) * ((1 - p) ** (-2 / m) - 1)


def prediction_scale(n: int, p: float = ELLIPSE_COVERAGE) -> float:
    """Radius multiplier of the Hotelling prediction ellipse for a new well."""
    return math.sqrt(2 * (n - 1) * (n + 1) / (n * (n - 2)) * f2_quantile(p, n - 2))


@dataclass(frozen=True)
class Ellipse:
    center: Point
    cov: tuple[float, float, float]  # xx, xy, yy (n - 1)
    k: float
    n: int


def prediction_ellipse(points: Sequence[Point], p: float = ELLIPSE_COVERAGE) -> Ellipse | None:
    n = len(points)
    if n < ELLIPSE_MIN_N:
        return None
    a = np.asarray(points, dtype=float)
    m = a.mean(axis=0)
    d = a - m
    xx, xy, yy = (float((d[:, 0] ** 2).sum()), float((d[:, 0] * d[:, 1]).sum()), float((d[:, 1] ** 2).sum()))
    xx, xy, yy = xx / (n - 1), xy / (n - 1), yy / (n - 1)
    if xx + yy <= 0:
        return None
    return Ellipse((float(m[0]), float(m[1])), (xx, xy, yy), prediction_scale(n, p), n)


def _axes(e: Ellipse) -> tuple[float, float, float]:
    xx, xy, yy = e.cov
    tr, det = xx + yy, xx * yy - xy * xy
    disc = math.sqrt(max(tr * tr / 4 - det, 0.0))
    l1 = tr / 2 + disc
    l2 = max(tr / 2 - disc, l1 * 1e-6)
    if abs(xy) > 1e-300:
        theta = math.atan2(l1 - xx, xy)
    else:
        theta = 0.0 if xx >= yy else math.pi / 2
    return l1, l2, theta


def ellipse_ring(e: Ellipse, segments: int = 72) -> list[Point]:
    l1, l2, theta = _axes(e)
    a, b = e.k * math.sqrt(l1), e.k * math.sqrt(l2)
    c, s = math.cos(theta), math.sin(theta)
    out = []
    for i in range(segments + 1):
        t = 2 * math.pi * i / segments
        u, v = a * math.cos(t), b * math.sin(t)
        out.append((e.center[0] + u * c - v * s, e.center[1] + u * s + v * c))
    return out


def mahalanobis2(p: Point, e: Ellipse) -> float:
    l1, l2, theta = _axes(e)
    c, s = math.cos(theta), math.sin(theta)
    dx, dy = p[0] - e.center[0], p[1] - e.center[1]
    u, v = dx * c + dy * s, -dx * s + dy * c
    return u * u / l1 + v * v / l2


def outside_ellipse(p: Point, e: Ellipse) -> bool:
    return mahalanobis2(p, e) > e.k * e.k


@dataclass
class Outline:
    key: str
    ring: list[Point]
    dotted: bool


@dataclass
class OutlineResult:
    outlines: list[Outline]
    outside: list[tuple[str, str, float, float]]  # key, well, x, y
    too_few: list[str]


def cluster_outlines(groups: Sequence[tuple[str, Sequence[tuple[str, float, float]], bool]],
                     mode: str, span: Point) -> OutlineResult:
    """``groups``: (call key, [(well, x, y)], is_control). Same rules as the
    screen: hull for every group (controls dotted); ellipse for genotype calls
    of at least ELLIPSE_MIN_N wells, with the wells outside it listed."""
    if mode not in CLUSTER_OUTLINE_MODES:
        raise ValueError(f"cluster outline must be one of {CLUSTER_OUTLINE_MODES}")
    result = OutlineResult([], [], [])
    if mode == "off":
        return result
    for key, members, control in groups:
        if not members:
            continue
        pts = [(x, y) for _, x, y in members]
        if mode == "hull":
            result.outlines.append(Outline(key, padded_hull(pts, span), control))
            continue
        if control:
            continue
        e = prediction_ellipse(pts)
        if e is None:
            result.too_few.append(key)
            continue
        result.outlines.append(Outline(key, ellipse_ring(e), False))
        result.outside.extend((key, w, x, y) for w, x, y in members if outside_ellipse((x, y), e))
    return result
