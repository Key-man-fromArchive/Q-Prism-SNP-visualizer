// Cluster outlines for the genotype scatter: a padded convex hull or a 95 %
// prediction ellipse around the wells of each displayed call.
//
// Both are DESCRIPTIVE. The calls themselves come from a 1-D mixture on the
// arcsine-sqrt fam-fraction (app/processing/clustering.py) and the radial
// boundary rays; neither outline is a decision region, and nothing here
// changes a call.
//
// The same arithmetic lives in app/reporting/cluster_outline.py so the PDF /
// XLSX charts draw the same shapes as the screen. Shared expectations are in
// tests/fixtures/cluster_outline_cases.json (read by both test suites): change
// one implementation and the other suite fails until they agree again.

export type ClusterOutlineMode = "off" | "hull" | "ellipse";
export const CLUSTER_OUTLINE_MODES: readonly ClusterOutlineMode[] = ["off", "hull", "ellipse"];

/** Pad radius around every hull point, as a fraction of the axis span. One
 *  point becomes a small circle, two a capsule. */
export const HULL_PAD = 0.035;
/** Coverage of the prediction ellipse. */
export const ELLIPSE_COVERAGE = 0.95;
/** Below this many wells the ellipse is not drawn: with n-2 < 3 degrees of
 *  freedom the F quantile explodes and the shape says nothing. */
export const ELLIPSE_MIN_N = 5;

export type XY = { x: number; y: number };

const cross = (o: XY, a: XY, b: XY) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Andrew's monotone chain. Counter-clockwise, no repeated closing point.
 *  Collinear points on the hull edge are dropped. */
export function convexHull(points: readonly XY[]): XY[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
    .filter((p, i, arr) => i === 0 || p.x !== arr[i - 1].x || p.y !== arr[i - 1].y);
  if (pts.length <= 2) return pts;
  const lower: XY[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: XY[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Hull of the points each padded by a circle of `pad` x axis span. Worked in
 *  span-normalised units so the pad reads as a circle whatever the RFU scale
 *  of each axis. Returns a closed ring (first point repeated), or [] for no
 *  points. */
export function paddedHull(points: readonly XY[], span: XY, pad = HULL_PAD, segments = 24): XY[] {
  if (points.length === 0) return [];
  const sx = span.x > 0 ? span.x : 1;
  const sy = span.y > 0 ? span.y : 1;
  const ring: XY[] = [];
  for (const p of points) {
    for (let k = 0; k < segments; k++) {
      const a = (2 * Math.PI * k) / segments;
      ring.push({ x: p.x / sx + pad * Math.cos(a), y: p.y / sy + pad * Math.sin(a) });
    }
  }
  const hull = convexHull(ring).map((p) => ({ x: p.x * sx, y: p.y * sy }));
  return hull.length ? [...hull, hull[0]] : [];
}

/** Upper quantile of F(2, m): closed form, so no stats library is needed.
 *  From the F(2, m) CDF 1 - (1 + 2x/m)^(-m/2). */
export function f2Quantile(p: number, m: number): number {
  return (m / 2) * (Math.pow(1 - p, -2 / m) - 1);
}

/** Radius multiplier k of the Hotelling prediction ellipse: a new well from
 *  the same bivariate normal falls inside (x-mean)' S^-1 (x-mean) <= k^2 with
 *  probability p. Wider than the large-sample chi-square radius at small n. */
export function predictionScale(n: number, p = ELLIPSE_COVERAGE): number {
  return Math.sqrt(((2 * (n - 1) * (n + 1)) / (n * (n - 2))) * f2Quantile(p, n - 2));
}

export type Ellipse = {
  center: XY;
  /** Sample covariance (n - 1). */
  cov: { xx: number; xy: number; yy: number };
  /** Radius multiplier, see predictionScale. */
  k: number;
  n: number;
};

/** Mean, covariance and scale of the prediction ellipse, or null below
 *  ELLIPSE_MIN_N points or when every point coincides. */
export function predictionEllipse(points: readonly XY[], p = ELLIPSE_COVERAGE): Ellipse | null {
  const n = points.length;
  if (n < ELLIPSE_MIN_N) return null;
  const mx = points.reduce((s, q) => s + q.x, 0) / n;
  const my = points.reduce((s, q) => s + q.y, 0) / n;
  let xx = 0, xy = 0, yy = 0;
  for (const q of points) {
    xx += (q.x - mx) ** 2;
    xy += (q.x - mx) * (q.y - my);
    yy += (q.y - my) ** 2;
  }
  xx /= n - 1; xy /= n - 1; yy /= n - 1;
  if (xx + yy <= 0) return null;
  return { center: { x: mx, y: my }, cov: { xx, xy, yy }, k: predictionScale(n, p), n };
}

/** Eigen-decomposition of the symmetric 2x2 covariance, with the minor axis
 *  floored so a collinear cluster still draws (as a thin sliver) instead of NaN. */
function axes(cov: Ellipse["cov"]) {
  const tr = cov.xx + cov.yy;
  const det = cov.xx * cov.yy - cov.xy * cov.xy;
  const disc = Math.sqrt(Math.max((tr * tr) / 4 - det, 0));
  const l1 = tr / 2 + disc;
  const l2 = Math.max(tr / 2 - disc, l1 * 1e-6);
  const theta = Math.abs(cov.xy) > 1e-300 ? Math.atan2(l1 - cov.xx, cov.xy) : cov.xx >= cov.yy ? 0 : Math.PI / 2;
  return { l1, l2, theta };
}

/** Closed ring tracing the ellipse boundary. */
export function ellipseRing(e: Ellipse, segments = 72): XY[] {
  const { l1, l2, theta } = axes(e.cov);
  const a = e.k * Math.sqrt(l1), b = e.k * Math.sqrt(l2);
  const c = Math.cos(theta), s = Math.sin(theta);
  const ring: XY[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = (2 * Math.PI * i) / segments;
    const u = a * Math.cos(t), v = b * Math.sin(t);
    ring.push({ x: e.center.x + u * c - v * s, y: e.center.y + u * s + v * c });
  }
  return ring;
}

/** Squared Mahalanobis distance of a point from the ellipse centre. */
export function mahalanobis2(p: XY, e: Ellipse): number {
  const { l1, l2, theta } = axes(e.cov);
  const c = Math.cos(theta), s = Math.sin(theta);
  const dx = p.x - e.center.x, dy = p.y - e.center.y;
  const u = dx * c + dy * s, v = -dx * s + dy * c;
  return (u * u) / l1 + (v * v) / l2;
}

export const outsideEllipse = (p: XY, e: Ellipse) => mahalanobis2(p, e) > e.k * e.k;

// ---------------------------------------------------------------------------
// Plotly traces

export type OutlineGroup = {
  /** Displayed call key; becomes the trace legendgroup. */
  key: string;
  color: string;
  /** In PLOT coordinates (after the axis orientation was applied). */
  points: readonly (XY & { well: string })[];
  /** Controls such as NTC: hull only, dotted. */
  control?: boolean;
};

export type OutlineResult = {
  traces: Record<string, unknown>[];
  /** Wells outside their own call's ellipse (ellipse mode only), by key. */
  outside: { key: string; well: string; x: number; y: number }[];
  /** Calls that had too few wells for an ellipse. */
  tooFew: string[];
};

/** Fill colour at low alpha from a #rgb / #rrggbb / rgb() colour. */
export function translucent(color: string, alpha: number): string {
  const hex = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split("").map((c) => c + c).join("") : hex[1];
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const rgb = color.trim().match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})`;
  return `rgba(0, 0, 0, ${alpha})`;
}

function ringTrace(key: string, ring: readonly XY[], color: string, dotted: boolean): Record<string, unknown> {
  return {
    x: ring.map((p) => p.x),
    y: ring.map((p) => p.y),
    type: "scatter",
    mode: "lines",
    uid: `cluster-outline-${key}`,
    name: key,
    legendgroup: key,
    showlegend: false,
    hoverinfo: "skip",
    fill: "toself",
    fillcolor: translucent(color, 0.08),
    line: { color, width: 1.3, dash: dotted ? "dot" : "solid" },
  };
}

/** Outline traces for every group. Put them FIRST in the trace list: the
 *  scatter components restyle the last trace (the NTC handle) by index. */
export function clusterOutlineTraces(
  groups: readonly OutlineGroup[],
  mode: ClusterOutlineMode,
  span: XY,
): OutlineResult {
  const out: OutlineResult = { traces: [], outside: [], tooFew: [] };
  if (mode === "off") return out;
  for (const g of groups) {
    if (g.points.length === 0) continue;
    if (mode === "hull" || g.control) {
      if (mode === "ellipse") continue; // controls get no ellipse
      out.traces.push(ringTrace(g.key, paddedHull(g.points, span), g.color, Boolean(g.control)));
      continue;
    }
    const e = predictionEllipse(g.points);
    if (!e) { out.tooFew.push(g.key); continue; }
    out.traces.push(ringTrace(g.key, ellipseRing(e), g.color, false));
    for (const p of g.points) if (outsideEllipse(p, e)) out.outside.push({ key: g.key, well: p.well, x: p.x, y: p.y });
  }
  return out;
}

/** Ring marker over each well that falls outside its call's ellipse. A
 *  warning only: the call is unchanged. */
export function outsideMarkerTrace(outside: OutlineResult["outside"], name: string): Record<string, unknown> | null {
  if (outside.length === 0) return null;
  return {
    x: outside.map((o) => o.x),
    y: outside.map((o) => o.y),
    type: "scatter",
    mode: "markers",
    uid: "cluster-outline-outside",
    name: `${name} (${outside.length})`,
    hoverinfo: "skip",
    marker: { symbol: "circle-open", size: 16, color: "#d97706", line: { width: 2, color: "#d97706" } },
    selected: { marker: { opacity: 1 } },
    unselected: { marker: { opacity: 1 } },
  };
}
