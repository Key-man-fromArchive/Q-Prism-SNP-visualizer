"""Cluster outlines on exported figures (app/reporting/cluster_outline.py).

The geometry is checked against tests/fixtures/cluster_outline/cases.json, the
same file the frontend suite reads (frontend/src/lib/cluster-outline.test.ts),
so the two implementations cannot drift apart unnoticed.
"""
import importlib
import json
from pathlib import Path
from types import SimpleNamespace

import matplotlib.pyplot as plt
import pytest

from app.reporting import cluster_outline as co
from app.reporting.charts import build_scatter_figure
from fixtures_ux_followup import make_ux_markers
from test_scatter_orientation import ROUTES, plate  # noqa: F401  (fixture)
from test_scatter_orientation import data_client  # noqa: F401  (fixture)
from test_stepone_eds import api  # noqa: F401

CASES = json.loads((Path(__file__).parent / "fixtures/cluster_outline/cases.json").read_text())


@pytest.fixture(autouse=True)
def _close():
    yield
    plt.close("all")


def _xy(points):
    return [(p["x"], p["y"]) for p in points]


def _area(ring):
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))) / 2


def test_constants_match_fixture():
    assert co.ELLIPSE_COVERAGE == CASES["coverage"]
    assert co.ELLIPSE_MIN_N == CASES["min_n"]
    assert co.HULL_PAD == CASES["hull_pad"]


@pytest.mark.parametrize("case", CASES["f2_quantile"])
def test_f2_quantile(case):
    assert co.f2_quantile(case["p"], case["m"]) == pytest.approx(case["value"], rel=1e-12)


@pytest.mark.parametrize("case", CASES["prediction_scale"])
def test_prediction_scale(case):
    assert co.prediction_scale(case["n"]) == pytest.approx(case["value"], rel=1e-12)


def test_prediction_scale_tends_to_chi_square():
    assert co.prediction_scale(10**6) == pytest.approx(CASES["chi2_limit"], abs=1e-3)


@pytest.mark.parametrize("case", CASES["hull"])
def test_convex_hull(case):
    hull = co.convex_hull(_xy(case["points"]))
    assert len(hull) == case["vertices"]
    assert _area(hull) == pytest.approx(case["area"])


@pytest.mark.parametrize("case", CASES["padded_hull_bbox"])
def test_padded_hull_bbox(case):
    ring = co.padded_hull(_xy(case["points"]), (case["span"]["x"], case["span"]["y"]))
    assert ring[0] == ring[-1]
    xs, ys = [p[0] for p in ring], [p[1] for p in ring]
    assert [min(xs), min(ys), max(xs), max(ys)] == pytest.approx(case["bbox"], abs=1e-6)


@pytest.mark.parametrize("case", CASES["ellipses"])
def test_prediction_ellipse(case):
    pts = _xy(case["points"])
    e = co.prediction_ellipse(pts)
    assert e.center == pytest.approx((case["center"]["x"], case["center"]["y"]))
    assert e.cov == pytest.approx((case["cov"]["xx"], case["cov"]["xy"], case["cov"]["yy"]))
    assert e.k == pytest.approx(case["k"])
    assert [co.mahalanobis2(p, e) for p in pts] == pytest.approx(case["mahalanobis2"], rel=1e-6)
    assert [co.outside_ellipse(p, e) for p in pts] == case["outside"]
    assert [co.mahalanobis2(p, e) for p in co.ellipse_ring(e)] == pytest.approx([e.k ** 2] * 73, rel=1e-6)


def test_too_few_points_no_ellipse():
    assert co.prediction_ellipse(_xy(CASES["too_few"]["points"])) is None


def test_unknown_mode_rejected():
    with pytest.raises(ValueError):
        co.cluster_outlines([], "circle", (1, 1))


# --- figure -----------------------------------------------------------------

def _figure_points():
    homo = [{"well": f"A{i + 1}", "norm_fam": 1000 + (i % 5) * 10, "norm_allele2": 200 + (i // 5) * 10,
             "effective_type": "Allele 1 Homo"} for i in range(15)]
    return homo + [
        {"well": "B1", "norm_fam": 1000, "norm_allele2": 800, "effective_type": "Allele 1 Homo"},
        {"well": "C1", "norm_fam": 600, "norm_allele2": 600, "effective_type": "Heterozygous"},
        {"well": "C2", "norm_fam": 620, "norm_allele2": 610, "effective_type": "Heterozygous"},
        {"well": "D1", "norm_fam": 50, "norm_allele2": 40, "effective_type": "NTC"},
        {"well": "D2", "norm_fam": 60, "norm_allele2": 45, "effective_type": "NTC"},
        {"well": "E1", "norm_fam": 300, "norm_allele2": 300, "effective_type": "Undetermined"},
    ]


def _outline_lines(ax):
    return [line for line in ax.lines if line.get_zorder() == 1.6]


def test_off_draws_nothing_extra():
    ax = build_scatter_figure(_figure_points()).axes[0]
    assert _outline_lines(ax) == []
    assert [p for p in ax.patches if p.get_zorder() == 1.5] == []


def test_hull_outlines_genotype_calls_and_ntc_dotted_not_undetermined():
    ax = build_scatter_figure(_figure_points(), cluster_outline="hull").axes[0]
    lines = _outline_lines(ax)
    assert len(lines) == 3  # Allele 1 Homo, Heterozygous, NTC; not Undetermined
    assert sorted(line.get_linestyle() for line in lines) == ["-", "-", ":"]


def test_ellipse_rings_the_far_well_and_says_so_in_the_legend():
    ax = build_scatter_figure(_figure_points(), cluster_outline="ellipse").axes[0]
    assert len(_outline_lines(ax)) == 1  # only the call with >= 5 wells
    rings = [c for c in ax.collections if c.get_zorder() == 3]
    assert [tuple(map(float, xy)) for xy in rings[0].get_offsets()] == [(1000.0, 800.0)]
    assert any("Outside 95% ellipse (n=1)" in t.get_text() for t in ax.get_legend().get_texts())


def test_outline_follows_orientation():
    ax = build_scatter_figure(_figure_points(), cluster_outline="hull", orientation="allele2_x").axes[0]
    xs = [x for line in _outline_lines(ax) for x in line.get_xdata()]
    assert max(xs) < 900  # allele2 on x: the Allele-1 cluster sits at y ~ 1000, x ~ 200


# --- routes -----------------------------------------------------------------

@pytest.mark.parametrize("kind", ROUTES)
def test_bad_cluster_outline_is_400(plate: SimpleNamespace, kind: str) -> None:  # noqa: F811
    assert plate.client.get(ROUTES[kind][2] + "?cluster_outline=circle").status_code == 400


@pytest.mark.parametrize("kind", ROUTES)
@pytest.mark.parametrize("query,expected", [("", "off"), ("?cluster_outline=hull", "hull"),
                                            ("?cluster_outline=ellipse&orientation=allele2_x", "ellipse")])
def test_every_output_receives_cluster_outline(
    plate: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, kind: str, query: str, expected: str,  # noqa: F811
) -> None:
    module, name, url = ROUTES[kind]
    seen: list[str] = []

    def spy(snapshot, *args):
        seen.append(snapshot.cluster_outline)
        return b"x"

    monkeypatch.setattr(importlib.import_module(module), name, spy)
    assert plate.client.get(url + query).status_code == 200
    assert seen == [expected]


@pytest.mark.parametrize("kind", ROUTES)
@pytest.mark.parametrize("mode", ["hull", "ellipse"])
def test_real_output_builds_with_outline(plate: SimpleNamespace, kind: str, mode: str) -> None:  # noqa: F811
    assert plate.client.get(ROUTES[kind][2] + f"?cluster_outline={mode}").status_code == 200


def test_marker_filter_keeps_cluster_outline(plate: SimpleNamespace, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    module, name, url = ROUTES["pdf"]
    seen: list[str] = []
    monkeypatch.setattr(importlib.import_module(module), name,
                        lambda snapshot, *a: seen.append(snapshot.cluster_outline) or b"x")
    first = make_ux_markers(plate.upload.sessions["export"])[0].id
    assert plate.client.get(f"{url}?cluster_outline=hull&marker_ids={first}").status_code == 200
    assert seen == ["hull"]
