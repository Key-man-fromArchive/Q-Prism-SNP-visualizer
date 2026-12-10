import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  clusterOutlineTraces, convexHull, ELLIPSE_COVERAGE, ELLIPSE_MIN_N, ellipseRing, f2Quantile, HULL_PAD,
  mahalanobis2, outsideEllipse, outsideMarkerTrace, paddedHull, predictionEllipse, predictionScale, translucent,
  type XY,
} from "./cluster-outline";

// Shared with tests/test_cluster_outline.py; regenerate with
// tests/fixtures/cluster_outline/make_cases.py.
type Pt = XY;
type EllipseCase = { points: Pt[]; center: XY; cov: { xx: number; xy: number; yy: number }; k: number; mahalanobis2: number[]; outside: boolean[] };
type Cases = {
  coverage: number; min_n: number; hull_pad: number; chi2_limit: number;
  f2_quantile: { p: number; m: number; value: number }[];
  prediction_scale: { n: number; value: number }[];
  hull: { points: Pt[]; vertices: number; area: number }[];
  padded_hull_bbox: { points: Pt[]; span: XY; bbox: number[] }[];
  ellipses: EllipseCase[];
  too_few: { points: Pt[] };
};
const cases: Cases = JSON.parse(readFileSync(resolve(__dirname, "../../../tests/fixtures/cluster_outline/cases.json"), "utf8"));

const area = (ring: XY[]) => {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
};

describe("shared constants", () => {
  it("match the fixture", () => {
    expect(ELLIPSE_COVERAGE).toBe(cases.coverage);
    expect(ELLIPSE_MIN_N).toBe(cases.min_n);
    expect(HULL_PAD).toBe(cases.hull_pad);
  });
});

describe("F(2, m) quantile and prediction scale", () => {
  it.each(cases.f2_quantile)("f2Quantile($p, $m)", ({ p, m, value }) => {
    expect(f2Quantile(p, m)).toBeCloseTo(value, 9);
  });
  it.each(cases.prediction_scale)("predictionScale($n)", ({ n, value }) => {
    expect(predictionScale(n)).toBeCloseTo(value, 9);
  });
  it("shrinks toward the chi-square radius as n grows", () => {
    expect(predictionScale(5)).toBeGreaterThan(predictionScale(30));
    expect(predictionScale(1e6)).toBeCloseTo(cases.chi2_limit, 3);
  });
});

describe("convexHull", () => {
  it.each(cases.hull)("hull of $points.length points", ({ points, vertices, area: a }) => {
    const hull = convexHull(points);
    expect(hull).toHaveLength(vertices);
    expect(area(hull)).toBeCloseTo(a, 9);
  });
});

describe("paddedHull", () => {
  it.each(cases.padded_hull_bbox)("bbox for $points.length point(s)", ({ points, span, bbox }) => {
    const ring = paddedHull(points, span);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    const xs = ring.map((p) => p.x), ys = ring.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(bbox[0], 6);
    expect(Math.min(...ys)).toBeCloseTo(bbox[1], 6);
    expect(Math.max(...xs)).toBeCloseTo(bbox[2], 6);
    expect(Math.max(...ys)).toBeCloseTo(bbox[3], 6);
  });
  it("is empty for no points", () => {
    expect(paddedHull([], { x: 1, y: 1 })).toEqual([]);
  });
});

describe("predictionEllipse", () => {
  it.each(cases.ellipses.map((e, i) => ({ ...e, i, n: e.points.length })))(
    "case $i (n=$n)", ({ points, center, cov, k, mahalanobis2: d2, outside }) => {
      const e = predictionEllipse(points)!;
      expect(e.center.x).toBeCloseTo(center.x, 9);
      expect(e.center.y).toBeCloseTo(center.y, 9);
      expect(e.cov.xx).toBeCloseTo(cov.xx, 9);
      expect(e.cov.xy).toBeCloseTo(cov.xy, 9);
      expect(e.cov.yy).toBeCloseTo(cov.yy, 9);
      expect(e.k).toBeCloseTo(k, 9);
      points.forEach((p, j) => {
        expect(mahalanobis2(p, e)).toBeCloseTo(d2[j], 6);
        expect(outsideEllipse(p, e)).toBe(outside[j]);
      });
    });
  it("ring points lie on the k-contour", () => {
    const e = predictionEllipse(cases.ellipses[1].points)!;
    for (const p of ellipseRing(e)) expect(mahalanobis2(p, e)).toBeCloseTo(e.k * e.k, 6);
  });
  it("is not fitted below the minimum n", () => {
    expect(predictionEllipse(cases.too_few.points)).toBeNull();
  });
  it("draws a collinear cluster as a sliver instead of NaN", () => {
    const pts = [0, 1, 2, 3, 4].map((v) => ({ x: v, y: 2 * v }));
    const ring = ellipseRing(predictionEllipse(pts)!);
    expect(ring.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });
});

describe("clusterOutlineTraces", () => {
  const big = cases.ellipses[2].points.map((p, i) => ({ ...p, well: `W${i}` }));
  const groups = [
    { key: "Allele 1 Homo", color: "#2563eb", points: big },
    { key: "Heterozygous", color: "#16a34a", points: big.slice(0, 3) },
    { key: "NTC", color: "#6b7280", points: big.slice(0, 2), control: true },
  ];
  const span = { x: 100, y: 100 };

  it("draws nothing when off", () => {
    expect(clusterOutlineTraces(groups, "off", span).traces).toEqual([]);
  });
  it("hull: every group, NTC dotted, never hoverable or in the legend", () => {
    const { traces, outside } = clusterOutlineTraces(groups, "hull", span);
    expect(traces).toHaveLength(3);
    expect(traces.map((t) => t.legendgroup)).toEqual(["Allele 1 Homo", "Heterozygous", "NTC"]);
    expect((traces[2].line as { dash: string }).dash).toBe("dot");
    expect(traces.every((t) => t.hoverinfo === "skip" && t.showlegend === false && t.fill === "toself")).toBe(true);
    expect(outside).toEqual([]);
  });
  it("ellipse: genotype calls with enough wells, controls skipped, small calls reported", () => {
    const { traces, outside, tooFew } = clusterOutlineTraces(groups, "ellipse", span);
    expect(traces.map((t) => t.legendgroup)).toEqual(["Allele 1 Homo"]);
    expect(tooFew).toEqual(["Heterozygous"]);
    const expected = cases.ellipses[2].outside.map((o, i) => (o ? `W${i}` : null)).filter(Boolean);
    expect(outside.map((o) => o.well)).toEqual(expected);
    expect(outsideMarkerTrace(outside, "Outside")!.name).toBe(`Outside (${expected.length})`);
  });
  it("no marker trace when nothing is outside", () => {
    expect(outsideMarkerTrace([], "x")).toBeNull();
  });
});

describe("translucent", () => {
  it.each([
    ["#2563eb", "rgba(37, 99, 235, 0.08)"],
    ["#fff", "rgba(255, 255, 255, 0.08)"],
    ["rgb(1, 2, 3)", "rgba(1, 2, 3, 0.08)"],
    ["teal", "rgba(0, 0, 0, 0.08)"],
  ])("%s", (c, want) => expect(translucent(c, 0.08)).toBe(want));
});
