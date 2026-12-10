from uuid import UUID

from fastapi import APIRouter, HTTPException, Query

from app.models import (
    ScatterPoint,
    PlateWell,
    AmplificationCurve,
    ProtocolStep,
)
from app.processing.axis_bounds import plate_axis_bounds
from app.processing.background import BackgroundMode
from app.processing.cycle_selection import CycleMode, resolve_cycle
from app.processing.normalize import (
    normalize_for_cycle,
    normalize,
    normalization_summary,
)
from app.processing.ratio_origin import rox_outlier_wells
from app.role_labels import build_role_label_metadata
from app.routers.clustering import cluster_store, welltype_store, ratio_origin_for
from app.auth import CurrentUser, check_session_access
from app.services.session_restore import get_session as _get_session

router = APIRouter()

# Protocol store: session_id -> list[ProtocolStep]
protocol_store: dict[str, list[ProtocolStep]] = {}

DEFAULT_PROTOCOL = [
    ProtocolStep(step=1, temperature=94.0, duration_sec=900, cycles=1, label="Initial Denaturation"),
    ProtocolStep(step=2, temperature=94.0, duration_sec=20, cycles=10, label="Denaturation (Touchdown)"),
    ProtocolStep(
        step=3, temperature=61.0, duration_sec=60, cycles=10, label="Annealing (Touchdown -0.6/cycle)",
        temp_increment=-0.6,
    ),
    ProtocolStep(step=4, temperature=94.0, duration_sec=20, cycles=25, label="Denaturation"),
    ProtocolStep(step=5, temperature=55.0, duration_sec=60, cycles=25, label="Annealing"),
    ProtocolStep(step=6, temperature=37.0, duration_sec=60, cycles=1, label="Final Read", plate_read=True),
]


@router.get("/api/data/{sid}/suggest-cycle")
async def suggest_cycle(sid: str, current_user: CurrentUser):
    """Suggest the best analysis cycle (max separation before NTC rises)."""
    check_session_access(sid, current_user)
    from app.processing.analysis_state import input_lock
    with input_lock:
        unified = _get_session(sid).model_copy(deep=True)
    from app.processing.ntc_detection import compute_cycle_suggestion

    return compute_cycle_suggestion(unified)


@router.get("/api/data/{sid}/axis-bounds")
async def axis_bounds(
    sid: str,
    current_user: CurrentUser,
    use_rox: bool = Query(default=True),
    background: BackgroundMode = Query(default="none"),
):
    """Min/max of every normalized read on the plate, for fixed scatter axes."""
    check_session_access(sid, current_user)
    unified = _get_session(sid)
    bounds = plate_axis_bounds(unified, use_rox, background)
    if bounds is None:
        raise HTTPException(400, "Session has no readings")
    return {
        "fam": {"min": bounds.fam_min, "max": bounds.fam_max},
        "allele2": {"min": bounds.allele2_min, "max": bounds.allele2_max},
        "reads": bounds.reads,
    }


@router.get("/api/data/{sid}/scatter")
async def scatter_data(
    sid: str,
    current_user: CurrentUser,
    cycle: int = Query(default=0),
    cycle_mode: CycleMode = Query(default="legacy_latest"),
    use_rox: bool = Query(default=True),
    background: BackgroundMode = Query(default="none"),
):
    check_session_access(sid, current_user)
    unified = _get_session(sid)

    cycle = resolve_cycle(unified.cycles, cycle, cycle_mode)

    if cycle not in unified.cycles:
        raise HTTPException(400, f"Cycle {cycle} not available. Range: {unified.cycles[0]}-{unified.cycles[-1]}")

    points = normalize_for_cycle(unified, cycle, use_rox=use_rox, background=background)

    # Where a fam-fraction of 0.5 actually is on THIS plate. The points below
    # are raw; the client needs the same origin the backend clustered against
    # to draw the boundary rays and label by ratio consistently -- which is
    # why this goes through the same helper the clustering endpoint uses.
    ratio_origin = ratio_origin_for(sid, unified, points)

    cluster_assignments = {}
    confidences = {}
    if sid in cluster_store:
        cluster_assignments = cluster_store[sid].assignments
        confidences = cluster_store[sid].confidences or {}
    manual_assignments = welltype_store.get(sid, {})

    applied, mixed = normalization_summary(points)
    return {
        "cycle": cycle,
        "allele2_dye": unified.allele2_dye,
        "background_mode": background,
        "ratio_origin": ratio_origin.model_dump(),
        # What the numbers below ARE, not what the request asked for: a run
        # with no passive reference comes back raw however ``use_rox`` is set,
        # and an axis labelled "FAM / ROX" over raw RFU is a lie the client
        # cannot detect on its own. Read off the points themselves (see
        # normalization_summary()) so this agrees with /plate, /amplification
        # /all and /analyze, which used to derive it differently.
        "normalization_applied": applied,
        # True when some wells above were divided and others were not (e.g.
        # one well's ROX read 0). The response mixes two scales of the same
        # channel when this is True.
        "normalization_mixed": mixed,
        # Wells whose passive reference is too far from the plate median to
        # divide by. They are excluded from the ratio-origin estimate (see
        # app/processing/ratio_origin.py) and named here so QC can show them.
        "rox_outlier_wells": sorted(rox_outlier_wells(points)),
        **build_role_label_metadata(unified),
        "points": [
            ScatterPoint(
                well=p.well,
                norm_fam=p.norm_fam,
                norm_allele2=p.norm_allele2,
                raw_fam=p.raw_fam,
                raw_allele2=p.raw_allele2,
                raw_rox=p.raw_rox,
                normalized=p.normalized,
                sample_name=(unified.sample_names or {}).get(p.well),
                auto_cluster=cluster_assignments.get(p.well),
                manual_type=manual_assignments.get(p.well),
                confidence=confidences.get(p.well),
            )
            for p in points
        ],
    }


@router.get("/api/data/{sid}/plate")
async def plate_data(
    sid: str,
    current_user: CurrentUser,
    cycle: int = Query(default=0),
    cycle_mode: CycleMode = Query(default="legacy_latest"),
    use_rox: bool = Query(default=True),
    background: BackgroundMode = Query(default="none"),
):
    check_session_access(sid, current_user)
    unified = _get_session(sid)

    cycle = resolve_cycle(unified.cycles, cycle, cycle_mode)

    points = normalize_for_cycle(unified, cycle, use_rox=use_rox, background=background)
    ratio_origin = ratio_origin_for(sid, unified, points)

    cluster_assignments_plate = {}
    confidences_plate = {}
    if sid in cluster_store:
        cluster_assignments_plate = cluster_store[sid].assignments
        confidences_plate = cluster_store[sid].confidences or {}
    manual_assignments_plate = welltype_store.get(sid, {})

    wells = []
    for p in points:
        row = ord(p.well[0]) - ord("A")
        col = int(p.well[1:]) - 1
        # Measured from the plate's own no-signal origin, like every other
        # ratio here -- from (0, 0) a raw endpoint plate reads ~0.5 everywhere.
        fam = max(p.norm_fam - ratio_origin.fam, 0.0)
        allele2 = max(p.norm_allele2 - ratio_origin.allele2, 0.0)
        total = fam + allele2
        ratio = fam / total if total > 0 else 0.5
        wells.append(
            PlateWell(
                well=p.well,
                row=row,
                col=col,
                norm_fam=p.norm_fam,
                norm_allele2=p.norm_allele2,
                ratio=round(ratio, 4),
                normalized=p.normalized,
                sample_name=(unified.sample_names or {}).get(p.well),
                auto_cluster=cluster_assignments_plate.get(p.well),
                manual_type=manual_assignments_plate.get(p.well),
                confidence=confidences_plate.get(p.well),
            )
        )

    applied, mixed = normalization_summary(points)
    return {
        "cycle": cycle,
        "allele2_dye": unified.allele2_dye,
        "background_mode": background,
        "ratio_origin": ratio_origin.model_dump(),
        # Same definition as /scatter, /amplification/all and /analyze --
        # see normalization_summary() in app/processing/normalize.py.
        "normalization_applied": applied,
        "normalization_mixed": mixed,
        "rox_outlier_wells": sorted(rox_outlier_wells(points)),
        **build_role_label_metadata(unified),
        "wells": wells,
    }


@router.get("/api/data/{sid}/amplification")
async def amplification_data(
    sid: str,
    current_user: CurrentUser,
    wells: str = Query(default=""),
    use_rox: bool = Query(default=True),
    background: BackgroundMode = Query(default="none"),
):
    check_session_access(sid, current_user)
    unified = _get_session(sid)
    well_list = [w.strip() for w in wells.split(",") if w.strip()]

    if not well_list:
        raise HTTPException(400, "Provide at least one well, e.g., ?wells=A5,A6")

    all_normalized = normalize(unified, use_rox=use_rox, background=background)

    # Group by well once (as /amplification/all does) instead of rescanning
    # every point per requested well.
    well_data: dict[str, list] = {}
    for p in all_normalized:
        well_data.setdefault(p.well, []).append(p)

    curves = []
    for well in well_list:
        well_points = sorted(well_data.get(well, []), key=lambda p: p.cycle)
        if well_points:
            curves.append(
                AmplificationCurve(
                    well=well,
                    cycles=[p.cycle for p in well_points],
                    norm_fam=[p.norm_fam for p in well_points],
                    norm_allele2=[p.norm_allele2 for p in well_points],
                )
            )

    return {
        "allele2_dye": unified.allele2_dye,
        **build_role_label_metadata(unified),
        "curves": curves,
    }


@router.get("/api/data/{sid}/amplification/all")
async def amplification_all(
    sid: str,
    current_user: CurrentUser,
    use_rox: bool = Query(default=True),
    background: BackgroundMode = Query(default="none"),
):
    """Return amplification curves for ALL wells with effective genotype type."""
    check_session_access(sid, current_user)
    unified = _get_session(sid)
    all_normalized = normalize(unified, use_rox=use_rox, background=background)
    applied, mixed = normalization_summary(all_normalized)

    # Get genotype assignments
    ca = cluster_store.get(sid)
    cluster_assignments = ca.assignments if ca else {}
    manual_assignments = welltype_store.get(sid, {})

    # Group by well
    well_data: dict[str, list] = {}
    for p in all_normalized:
        well_data.setdefault(p.well, []).append(p)

    curves = []
    for well in sorted(well_data.keys(), key=lambda w: (w[0], int(w[1:]))):
        pts = sorted(well_data[well], key=lambda p: p.cycle)
        effective = manual_assignments.get(well) or cluster_assignments.get(well) or "Unknown"
        curves.append({
            "well": well,
            "cycles": [p.cycle for p in pts],
            "norm_fam": [p.norm_fam for p in pts],
            "norm_allele2": [p.norm_allele2 for p in pts],
            # Per-cycle, aligned with "cycles" above: a well's own reference
            # reading can be 0 at one cycle and sane at another, so this is
            # not always uniform across a single well's curve either.
            "normalized": [p.normalized for p in pts],
            "effective_type": effective,
        })

    return {
        "allele2_dye": unified.allele2_dye,
        "background_mode": background,
        # What the curves ABOVE actually are, not what the request asked for --
        # see normalization_summary() in app/processing/normalize.py, now the
        # one definition shared with /scatter, /plate and /analyze. A run
        # with no passive reference stays raw regardless of use_rox, and the
        # overlay cannot tell "normalized" from "raw" on its own.
        "normalization_applied": applied,
        "normalization_mixed": mixed,
        **build_role_label_metadata(unified),
        "curves": curves,
    }


@router.get("/api/data/{sid}/ct")
async def ct_data(sid: str, current_user: CurrentUser, use_rox: bool = Query(default=True)):
    check_session_access(sid, current_user)
    unified = _get_session(sid)
    if len(unified.cycles) < 3:
        return {
            "results": {},
            "allele2_dye": unified.allele2_dye,
            **build_role_label_metadata(unified),
        }

    from app.processing.ct_calculation import calculate_all_ct
    results = calculate_all_ct(unified, use_rox)
    return {
        "results": results,
        "allele2_dye": unified.allele2_dye,
        **build_role_label_metadata(unified),
    }


@router.get("/api/data/{sid}/export/pdf")
async def export_pdf(
    sid: str,
    current_user: CurrentUser,
    use_rox: bool | None = Query(default=None),
    background: BackgroundMode | None = Query(default=None),
    cycle: int | None = Query(default=None, ge=0),
    cycle_mode: CycleMode = Query(default="legacy_latest"),
    result_revision: UUID | None = Query(default=None),
    marker_ids: str | None = Query(default=None),
    orientation: str | None = Query(default=None),
    cluster_outline: str | None = Query(default=None),
):
    from fastapi.responses import Response
    from app.reporting.filenames import content_disposition
    from app.reporting.result_snapshot import ExportOptions, capture_result_snapshot
    from app.reporting.snapshot_pdf import build_snapshot_pdf
    from app.reporting.snapshot_presentation import marker_scope
    from app.routers.export_params import parse_cluster_outline, parse_marker_ids, parse_orientation

    selected = parse_marker_ids(marker_ids)
    axes = parse_orientation(orientation)
    outline = parse_cluster_outline(cluster_outline)
    snapshot = capture_result_snapshot(
        sid, current_user,
        ExportOptions(result_revision, cycle, use_rox, background, cycle_mode, selected, axes, outline),
    )
    return Response(
        build_snapshot_pdf(snapshot), media_type="application/pdf",
        headers={"Content-Disposition": content_disposition(
            f"snp_report_{marker_scope(snapshot, selected is not None) or 'whole-run'}"
            f"_cycle{snapshot.context.cycle}.pdf")},
    )


@router.get("/api/data/{sid}/protocol")
async def get_protocol(sid: str, current_user: CurrentUser):
    check_session_access(sid, current_user)
    unified = _get_session(sid)
    # Use protocol from .eds file if available, then user-saved, then default
    if sid in protocol_store:
        steps = protocol_store[sid]
    elif unified.protocol_steps:
        steps = unified.protocol_steps
    else:
        steps = DEFAULT_PROTOCOL
    return {
        "steps": steps,
        # Run-wide channel list, so the protocol tab's channel card reads from
        # the response contract instead of the (possibly stale) data-store cache.
        **build_role_label_metadata(unified),
    }


@router.post("/api/data/{sid}/protocol")
async def save_protocol(sid: str, current_user: CurrentUser, steps: list[ProtocolStep]):
    check_session_access(sid, current_user)
    _get_session(sid)
    protocol_store[sid] = steps

    import json
    from app.db import save_protocol_override
    save_protocol_override(sid, json.dumps([s.model_dump() for s in steps]))

    return {"status": "ok"}
