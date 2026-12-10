// @TASK P4-S2 - Per-marker scatter (dosage-colored, draggable radial boundaries)
// @SPEC docs/multi-marker-ux-decision.md §1 Q5, §3 (ploidy risk field)
// @TEST e2e/p4-s2-analysis-tab.spec.ts
//
// Sibling of ScatterPlot.tsx, reusing the same rendering/drag approach
// (Plotly scattergl + radial dashed boundary rays, drag-to-move) but scoped
// to ONE marker's wells/ploidy/assignments instead of the whole-plate
// global stores. ScatterPlot.tsx itself is left untouched (still used by
// the single-marker default view) to avoid regressing S0/S1.
import { HOVER_WELL_ATTRIBUTE } from "@/hooks/use-well-context-menu";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import Plotly from "plotly.js-dist-min";
import { dosageOfLabel, defaultRatioCuts } from "@/lib/genotype";
import { useScatterFit } from "@/lib/scatter-fit";
import { plotlyText } from "@/lib/plotly-text";
import { chartCategory, markerCallLabel, cycleReadText, chartPointState, chartStateText } from "@/lib/chart-semantics";
import { useI18n } from "@/hooks/use-i18n";
import { compactLegend, LEGEND_MARGIN_TOP, PLOTLY_MODEBAR, lightPlotColors } from "@/lib/plotly-theme";
import { channelLabels } from "@/lib/channel-labels";
import {
  axisRangeLayout, axisTitle, boundaryLegendTrace, boundaryLineStyle, dataBounds, effectiveAxisMode,
  fitBounds, fromPlot, hasNtcWells, NTC_AMBER, NTC_HANDLE_SIZE, NTC_MARKER_SIZE, ntcDragRelayout, ntcThresholdShapes,
  orientBounds, orientShape, plateRange, toPlot, visibleBounds,
} from "@/lib/scatter-axes";
import { usePlateAxisBounds } from "@/hooks/use-plate-axis-bounds";
import { updateMarker } from "@/lib/api";
import { clearActiveChart, setActiveChart } from "@/lib/chart-export-registry";
import { completeThresholdConfig } from "@/lib/threshold-config";
import { useDataStore, ZERO_ORIGIN } from "@/stores/data-store";
import { useAnalysisStore } from "@/stores/analysis-store";
import { ownsChartResult } from '@/lib/chart-export-owner';
import { useSelectionStore } from "@/stores/selection-store";
import { useQualityRevealedWell } from '@/hooks/use-quality-reveal';
import { useWellFilter } from '@/hooks/use-well-filter';
import { visibleQualityPoint } from '@/lib/quality-display';
import { NO_AMPLIFICATION, useNoAmplificationWells } from '@/lib/amplification-qc';
import { useSettingsStore } from "@/stores/settings-store";
import type { ScatterAspect } from "@/stores/settings-store";
import { useSessionStore } from "@/stores/session-store";
import { useAuthStore } from "@/stores/auth-store";
import { ScatterViewControls } from "./ScatterViewControls";
import { ClusterOutlineNote } from "./ClusterOutlineNote";
import { clusterOutlineTraces, outsideMarkerTrace, type OutlineGroup } from "@/lib/cluster-outline";
import type {
  ChannelLabels,
  MarkerRegion,
  RatioOrigin,
  RegionResult,
  ScatterPoint,
} from "@/types/api";

// Plotly's own module typings (src/plotly.d.ts) are untyped (`any`); this
// narrow shape covers only the internal fields this component reads off a
// mounted graph div (axis pixel geometry for the drag math) without
// widening to `any` at every call site.
type PlotlyAxis = { _length?: number; _offset?: number; range?: [number, number] };
type PlotlyGraphDiv = HTMLDivElement & {
  _fullLayout?: { xaxis?: PlotlyAxis; yaxis?: PlotlyAxis };
  data?: unknown[];
  // Persistent box/lasso selections, which Plotly writes onto the graph div
  // and keeps alive across re-renders for as long as `uirevision` holds.
  layout?: { selections?: unknown[] };
};

// P12-TOGGLE (FB-12): mirrors ScatterPlot.tsx's exact values -- see that
// file's comment for the size/shape-distinguishability rationale and the
// well-count cap on individual labels.
const MARKER_SIZE = 8;
const MARKER_SIZE_NTC = 7;
const MARKER_SIZE_NO_AMPLIFICATION = 5;
const MARKER_SIZE_SELECTED = 12;

// Feeds `.analysis-scatter-canvas`'s `aspect-ratio` (index.css, P4-S1-T1);
// see the sibling copy in ScatterPlot.tsx for the rationale.
function scatterAspectVars(aspect: ScatterAspect): CSSProperties {
  if (aspect === "fill") return {};
  const [w, h] = aspect === "4:3" ? [4, 3] : [3, 4];
  return { "--scatter-aspect-w": w, "--scatter-aspect-h": h } as CSSProperties;
}

type MarkerScatterPlotProps = {
  sessionId: string;
  marker: MarkerRegion;
  region: RegionResult | undefined;
  points: ScatterPoint[]; // whole-plate scatter points (filtered internally to marker.wells)
  scatterProvenance: { cycle: number; useRox: boolean; backgroundMode: 'none' | 'pre_read' | 'channel_min' } | null;
  // Origin the boundary rays and the drag math measure their fam-fraction
  // from. The points are raw RFU, so on endpoint data this is not (0, 0) --
  // see app/processing/ratio_origin.py.
  ratioOrigin?: RatioOrigin | null;
  allele2Dye?: string | null;
  roleLabels?: ChannelLabels | null;
  onBoundariesPersisted: () => void | Promise<void>;
  /** P12-PLOT-TOGGLE: mirrors ScatterPlot.tsx's `active`/`viewToggle` --
   *  see that file's comments for why each exists. Default true/undefined
   *  keeps every existing caller (e2e/p4-s2-analysis-tab.spec.ts etc.)
   *  behaving exactly as before. */
  active?: boolean;
  viewToggle?: ReactNode;
};

export function MarkerScatterPlot({
  sessionId,
  marker,
  region,
  points,
  scatterProvenance,
  ratioOrigin,
  allele2Dye,
  roleLabels,
  onBoundariesPersisted,
  active = true,
  viewToggle,
}: MarkerScatterPlotProps) {
  const origin = ratioOrigin ?? ZERO_ORIGIN;
  const originRef = useRef(origin);
  useEffect(() => {
    originRef.current = origin;
  }, [origin]);
  const plotRef = useRef<HTMLDivElement>(null);
  const initialized = useRef(false);
  useScatterFit(plotRef, () => {
    if (initialized.current && plotRef.current) Plotly.Plots.resize(plotRef.current);
  });
  const exportRender = useRef(0);
  const eventsBound = useRef(false);
  const selectedWells = useSelectionStore((s) => s.selectedWells);
  const focusSelectedWells = useSelectionStore((s) => s.focusSelectedWells);
  const selectWell = useSelectionStore((s) => s.selectWell);
  const selectWells = useSelectionStore((s) => s.selectWells);
  const addWells = useSelectionStore((s) => s.addWells);
  const { t } = useI18n();
  const toggleWell = useSelectionStore((s) => s.toggleWell);
  const clearSelection = useSelectionStore((s) => s.clearSelection);
  const selectedWellSet = useMemo(() => new Set(selectedWells), [selectedWells]);
  const focusActive = focusSelectedWells && selectedWells.length > 0;
  const revealedWell = useQualityRevealedWell();
  const { isWellVisible } = useWellFilter(points);
  const storedAxisMode = useSettingsStore((s) => s.axisMode);
  const axisModeChosen = useSettingsStore((s) => s.axisModeChosen);
  const wellTypeAssignments = useDataStore((s) => s.wellTypeAssignments);
  const lockAspect = useSettingsStore((s) => s.lockAspect);
  const xMin = useSettingsStore((s) => s.xMin);
  const xMax = useSettingsStore((s) => s.xMax);
  const yMin = useSettingsStore((s) => s.yMin);
  const yMax = useSettingsStore((s) => s.yMax);
  const xNtcOffsetRaw = useSettingsStore((s) => s.xNtcOffsetRaw);
  const yNtcOffsetRaw = useSettingsStore((s) => s.yNtcOffsetRaw);
  const xNtcOffsetNormalized = useSettingsStore((s) => s.xNtcOffsetNormalized);
  const yNtcOffsetNormalized = useSettingsStore((s) => s.yNtcOffsetNormalized);
  // A drag either selects wells or moves a threshold; both at once made the
  // plot unselectable wherever a threshold happened to lie. See ScatterTool.
  const editing = useSettingsStore((s) => s.scatterTool) === "edit";
  const expert = useSettingsStore((s) => s.expertMode);
  const scatterAspect = useSettingsStore((s) => s.scatterAspect);
  const clusterOutline = useSettingsStore((s) => s.clusterOutline);
  // See ScatterPlot.tsx: what the outline pass found, as strings so an
  // unchanged result never re-renders.
  const [outlineNote, setOutlineNote] = useState<{ tooFew: string; outside: string }>({ tooFew: "", outside: "" });
  const orientation = useSettingsStore((s) => s.scatterOrientation);
  const plateBounds = usePlateAxisBounds(sessionId || null);
  const hasNormalizationChannel = useSessionStore((s) => s.sessionInfo?.has_rox === true);
  const readLabels = useSessionStore((s) => s.sessionInfo?.read_labels);
  const alleleNames = marker.allele_labels;
  const normalizationApplied = useDataStore((s) => s.normalizationApplied);
  const ntcAxisOffsets = useMemo(
    () => normalizationApplied
      ? { x: xNtcOffsetNormalized, y: yNtcOffsetNormalized }
      : { x: xNtcOffsetRaw, y: yNtcOffsetRaw },
    [normalizationApplied, xNtcOffsetNormalized, yNtcOffsetNormalized, xNtcOffsetRaw, yNtcOffsetRaw]
  );
  const roxOutlierWells = useDataStore((s) => s.roxOutlierWells);

  const ploidy = marker.ploidy;
  const wellSet = useMemo(() => new Set(marker.wells), [marker.wells]);
  const scopedPoints = useMemo(() => {
    const markerPoints = points.filter((p) => wellSet.has(p.well));
    return markerPoints.filter(point => visibleQualityPoint(point, revealedWell, isWellVisible(point.well), focusActive, selectedWellSet));
  }, [points, wellSet, focusActive, selectedWellSet, revealedWell, isWellVisible]);
  const noAmplification = useNoAmplificationWells();
  const assignmentFor = useCallback(
    (well: string): string | null => {
      const call = region?.assignments?.[well] ?? null;
      return noAmplification.has(well) && (call === null || call === "Undetermined") ? NO_AMPLIFICATION : call;
    },
    [region, noAmplification]
  );

  // The axis basis the operator did not pick: NTC basis only on a run that has
  // NTC wells (a call, a well type, or the marker's own assignment).
  const runHasNtc = useMemo(
    () => points.some((p) => wellSet.has(p.well) && assignmentFor(p.well) === "NTC")
      || hasNtcWells(points.filter((p) => wellSet.has(p.well)), wellTypeAssignments),
    [points, wellSet, assignmentFor, wellTypeAssignments]
  );
  const axisMode = effectiveAxisMode(storedAxisMode, axisModeChosen, runHasNtc);

  // Keep the Plotly instance mounted across marker switches. Boundary edits
  // are keyed by the marker/result signature, so a new marker starts from its
  // own saved cuts without forcing a costly Plotly purge/newPlot cycle.
  const boundarySeed = useMemo(
    () =>
      region?.boundaries && region.boundaries.length
        ? [...region.boundaries]
        : defaultRatioCuts(ploidy),
    [region, ploidy]
  );
  const boundaryKey = `${marker.id}:${region?.boundaries?.join(",") ?? "default"}:${region?.offset ?? 0}`;
  const [boundaryEdit, setBoundaryEdit] = useState(() => ({
    key: boundaryKey,
    cuts: boundarySeed,
  }));
  const editBoundaries = boundaryEdit.key === boundaryKey ? boundaryEdit.cuts : boundarySeed;
  const editRef = useRef<number[]>(editBoundaries);
  const dragIndexRef = useRef<number | null>(null);
  const dragNtcRef = useRef(false);
  const offsetRef = useRef<number>(region?.offset ?? 0);

  const ntcSeed = useMemo(() => {
    const savedX = marker.threshold_config?.ntc_fam_max;
    const savedY = marker.threshold_config?.ntc_allele2_max;
    if (savedX != null && savedY != null) return { x: savedX, y: savedY };

    const markerPoints = points.filter((p) => wellSet.has(p.well));
    // Only wells whose CURRENT call is NTC anchor the quadrant, so relabelling
    // a well away from NTC moves the corner instead of stranding it.
    const ntcPoints = markerPoints.filter((p) => assignmentFor(p.well) === "NTC");
    const maxX = Math.max(1, ...markerPoints.map((p) => p.norm_fam));
    const maxY = Math.max(1, ...markerPoints.map((p) => p.norm_allele2));
    if (ntcPoints.length > 0) {
      return {
        x: Math.max(...ntcPoints.map((p) => p.norm_fam)) + maxX * 0.02,
        y: Math.max(...ntcPoints.map((p) => p.norm_allele2)) + maxY * 0.02,
      };
    }
    return {
      x: origin.fam + maxX * 0.08,
      y: origin.allele2 + maxY * 0.08,
    };
  }, [marker.threshold_config, points, wellSet, assignmentFor, origin]);
  const ntcKey = `${marker.id}:${marker.threshold_config?.ntc_fam_max ?? "auto"}:${marker.threshold_config?.ntc_allele2_max ?? "auto"}`;
  const [ntcEdit, setNtcEdit] = useState(() => ({
    key: ntcKey,
    corner: ntcSeed,
    enabled:
      marker.threshold_config?.ntc_fam_max != null &&
      marker.threshold_config?.ntc_allele2_max != null,
  }));
  const effectiveNtc = useMemo(
    () =>
      ntcEdit.key === ntcKey
        ? ntcEdit
        : {
            key: ntcKey,
            corner: ntcSeed,
            enabled:
              marker.threshold_config?.ntc_fam_max != null &&
              marker.threshold_config?.ntc_allele2_max != null,
          },
    [ntcEdit, ntcKey, ntcSeed, marker.threshold_config]
  );
  const ntcRef = useRef(effectiveNtc);

  useEffect(() => {
    editRef.current = editBoundaries;
    offsetRef.current = region?.offset ?? 0;
  }, [editBoundaries, region?.offset]);

  useEffect(() => {
    ntcRef.current = effectiveNtc;
  }, [effectiveNtc]);

  // Plotly's selection event carries no modifier state, so it is read off the
  // mousedown that started the drag.
  const additiveRef = useRef(false);
  useEffect(() => {
    const gd = plotRef.current;
    if (!gd) return;
    const onDown = (event: MouseEvent) => {
      additiveRef.current = event.ctrlKey || event.metaKey || event.shiftKey;
    };
    gd.addEventListener("mousedown", onDown);
    return () => gd.removeEventListener("mousedown", onDown);
  }, []);

  // Drop Plotly's own record of the box that was dragged while leaving the
  // wells selected in the store: `selectedpoints` per trace (what drives the
  // fade) and, in persistent-selection builds, the drawn rectangle. Both
  // otherwise outlive the tool that drew them, because `uirevision` preserves
  // them across every re-render (P33).
  const dropSelectionOutline = useCallback(() => {
    const gd = plotRef.current as PlotlyGraphDiv | null;
    if (!gd || !initialized.current) return;
    const traces = (gd.data ?? []) as { selectedpoints?: unknown }[];
    if (traces.some((trace) => Array.isArray(trace.selectedpoints))) {
      void Plotly.restyle(gd, { selectedpoints: null });
    }
    const selections = gd.layout?.selections;
    if (Array.isArray(selections) && selections.length > 0) {
      void Plotly.relayout(gd, { selections: [] });
    }
  }, []);

  // Switching tools leaves the old tool's selection rectangle on the canvas.
  useEffect(() => {
    dropSelectionOutline();
  }, [editing, dropSelectionOutline]);

  // Writing the marker's thresholds back. Hoisted out of the drag effect
  // because the numeric NTC inputs below commit exactly the same way a drag
  // does -- the corner must not be reachable only by dragging a marker that
  // sits inside the data cloud.
  const persistThresholds = useCallback(
    async (ntcOnly: boolean) => {
      try {
        const ntc = ntcRef.current;
        const current = marker.threshold_config;
        await updateMarker(sessionId, marker.id, {
          threshold_config: completeThresholdConfig(current, {
            ntc_fam_max: ntc.enabled ? ntc.corner.x : null,
            ntc_allele2_max: ntc.enabled ? ntc.corner.y : null,
            // Moving only the NTC corner must not accidentally freeze the
            // current AUTO-generated genotype rays into a strict manual
            // boundary override. Preserve manual cuts only if they already
            // existed; a radial-line drag remains the action that enables them.
            boundaries: ntcOnly ? current?.boundaries ?? null : editRef.current,
            offset: offsetRef.current,
          }),
        });
        await onBoundariesPersisted();
      } catch (err) {
        console.error("Failed to persist marker boundaries:", err);
      }
    },
    [sessionId, marker.id, marker.threshold_config, onBoundariesPersisted]
  );

  // Declaring the assay's dosage ceiling. Committed exactly like the NTC
  // corner: boundaries are preserved only if they were already a manual
  // override, so saying "this assay tops out at 3" never costs the fit.
  const handleDosageMaxApply = useCallback(
    (dosageMax: number | null) => {
      const current = marker.threshold_config;
      void (async () => {
        try {
          await updateMarker(sessionId, marker.id, {
            threshold_config: completeThresholdConfig(current, {
              dosage_max: dosageMax,
            }),
          });
          await onBoundariesPersisted();
        } catch (err) {
          console.error("Failed to persist dosage ceiling:", err);
        }
      })();
    },
    [sessionId, marker.id, marker.threshold_config, onBoundariesPersisted]
  );

  const handleNtcCornerChange = useCallback(
    (corner: { fam: number; allele2: number } | null) => {
      const next = corner
        ? { key: ntcKey, corner: { x: corner.fam, y: corner.allele2 }, enabled: true }
        : { key: ntcKey, corner: ntcSeed, enabled: false };
      ntcRef.current = next;
      setNtcEdit(next);
      void persistThresholds(true);
    },
    [ntcKey, ntcSeed, persistThresholds]
  );

  useEffect(() => {
    if (!plotRef.current) return;

    const typeGroups = new Map<string, ScatterPoint[]>();
    for (const p of scopedPoints) {
      const type = assignmentFor(p.well) || "Unassigned";
      if (!typeGroups.has(type)) typeGroups.set(type, []);
      typeGroups.get(type)!.push(p);
    }

    // Order: dosage classes highest-dosage first, then anything else, then Unassigned.
    const order = [...typeGroups.keys()].sort((a, b) => {
      const da = dosageOfLabel(a, ploidy);
      const db = dosageOfLabel(b, ploidy);
      if (da !== null && db !== null) return db - da;
      if (da !== null) return -1;
      if (db !== null) return 1;
      if (a === "Unassigned") return 1;
      if (b === "Unassigned") return -1;
      return a.localeCompare(b);
    });

    const colors = lightPlotColors();
    const namedMarker = { allele_labels: alleleNames };
    const thresholdLabels = channelLabels({ channel_labels: roleLabels ?? undefined }, allele2Dye);
    const traces: Record<string, unknown>[] = [];
    // Computed in allele space (fam / allele2); `at` is where a point becomes
    // plot x/y so the orientation is applied in exactly one place.
    const at = (p: ScatterPoint) => toPlot({ fam: p.norm_fam, allele2: p.norm_allele2 }, orientation);
    const cornerAt = toPlot({ fam: effectiveNtc.corner.x, allele2: effectiveNtc.corner.y }, orientation);
    for (const typeKey of order) {
      const pts = typeGroups.get(typeKey)!;
      const info = chartCategory(typeKey, ploidy, false);
      traces.push({
        x: pts.map((p) => at(p).x),
        y: pts.map((p) => at(p).y),
        mode: "markers",
        type: "scattergl",
        ...(clusterOutline !== "off" ? { legendgroup: typeKey } : {}),
        name: `${plotlyText(markerCallLabel(typeKey, t, namedMarker))} (n=${pts.length})`,
        customdata: pts.map((p) => p.well),
        text: pts.map(
          (p) =>
            `<b>${t.chartWellAddress}: ${plotlyText(p.well)}</b>${p.sample_name ? " (" + plotlyText(p.sample_name) + ")" : ""}<br>` +
            `${t.chartCall}: ${plotlyText(markerCallLabel(typeKey, t, namedMarker))}<br>${chartStateText(selectedWellSet.has(p.well), roxOutlierWells.includes(p.well), t)}`
        ),
        hoverinfo: "text",
        hovertemplate: "%{text}<extra></extra>",
        marker: {
          size: pts.map((p) =>
            selectedWellSet.has(p.well) ? MARKER_SIZE_SELECTED : typeKey === "NTC" ? MARKER_SIZE_NTC
              : typeKey === NO_AMPLIFICATION ? MARKER_SIZE_NO_AMPLIFICATION : MARKER_SIZE
          ),
          color: info.color,
          symbol: info.symbol,
          opacity: info.opacity,
          line: {
            width: pts.map((p) => chartPointState(selectedWellSet.has(p.well), roxOutlierWells.includes(p.well), false).width),
            color: info.stroke,
          },
        },
        // P33: mirrors ScatterPlot.tsx -- Plotly fades every unselected point
        // to 20% (DESELECTDIM) once a box selection exists and keeps that
        // selection across re-renders, which in threshold-edit mode there was
        // no gesture to clear. Size and outline already mark the selection.
        selected: { marker: { opacity: 1 } },
        unselected: { marker: { opacity: 1 } },
      });
    }

    traces.push({
      x: [cornerAt.x],
      y: [cornerAt.y],
      mode: "markers",
      type: "scatter",
      uid: 'ntc-threshold',
      name: t.chartNtcThreshold,
      // A legend entry explains the corner diamond (and the edit-mode handle);
      // an expert-mode element, like the boundary lines.
      showlegend: expert,
      hovertemplate:
        `${t.chartNtcThreshold}: ${plotlyText(thresholdLabels.fam)} ≤ ${effectiveNtc.corner.x.toFixed(2)}<br>` +
        `${plotlyText(thresholdLabels.allele2)} ≤ ${effectiveNtc.corner.y.toFixed(2)}<extra></extra>`,
      marker: {
        size: editing ? NTC_HANDLE_SIZE : NTC_MARKER_SIZE,
        color: NTC_AMBER,
        symbol: effectiveNtc.enabled ? "diamond" : "diamond-open",
        line: { width: 2, color: colors.markerLineColor },
      },
      // The draggable threshold handle, which used to fade with the data (P33).
      selected: { marker: { opacity: 1 } },
      unselected: { marker: { opacity: 1 } },
    });
    traces.push({ ...boundaryLegendTrace(t.boundaryLines, editing, colors.fontColor), showlegend: expert });

    let ext = 1;
    for (const p of scopedPoints) {
      ext = Math.max(ext, p.norm_fam - origin.fam, p.norm_allele2 - origin.allele2);
    }
    ext *= 1.05;
    const cuts = editRef.current;
    const shapes: Record<string, unknown>[] = cuts.map((r) => {
      const tlen = ext / Math.max(r, 1 - r, 1e-6);
      return orientShape({
        type: "line",
        x0: origin.fam,
        y0: origin.allele2,
        x1: origin.fam + tlen * r,
        y1: origin.allele2 + tlen * (1 - r),
        line: boundaryLineStyle(editing, colors.fontColor),
        layer: "above",
      }, orientation);
    });
    // Drawn from the VISIBLE lower-left corner rather than (0, 0): on raw
    // endpoint RFU the numeric origin is off-canvas under a tight autorange,
    // which left most of the quadrant invisible and its draggable corner
    // marker sitting unexplained in the middle of the data.
    const pointExtents = scopedPoints.map((p) => ({ fam: p.norm_fam, allele2: p.norm_allele2 }));
    const corner = { fam: effectiveNtc.corner.x, allele2: effectiveNtc.corner.y };
    const dataRange = dataBounds(pointExtents, corner);
    // Typed against the displayed axes; bounds stay in allele space here.
    const manualBounds = orientBounds({ xMin, xMax, yMin, yMax }, orientation);
    // `plate` scope: one range for every marker and read (the server extent);
    // until it arrives, or if it fails, the marker's own range is used.
    const bounds = plateBounds
      ? plateRange(axisMode, plateBounds, manualBounds, editing ? corner : null)
      : visibleBounds(
        axisMode,
        dataRange,
        manualBounds,
        origin,
        ntcAxisOffsets,
        // The corner stretches a fitted range only while it is being edited.
        fitBounds(pointExtents, editing ? corner : null)
      );
    // Quadrant and dashed edges exist only in threshold-edit mode, and the
    // edges stop at the data rather than running to the figure edge.
    const reach = dataBounds(pointExtents);
    shapes.push(...ntcThresholdShapes(editing, corner, bounds, { x: reach.xMax, y: reach.yMax })
      .map((shape) => orientShape(shape, orientation)));

    const labels = channelLabels({ channel_labels: roleLabels ?? undefined }, allele2Dye);
    const suffix = normalizationApplied && labels.normalization ? ` / ${labels.normalization}` : "";
    const axes = axisRangeLayout(axisMode, lockAspect, orientBounds(bounds, orientation));

    // Cluster outlines (lib/cluster-outline.ts), prepended: the NTC-handle
    // drag restyles the LAST trace by index.
    const plotBounds = orientBounds(bounds, orientation);
    const spanX = plotBounds.xMax - plotBounds.xMin, spanY = plotBounds.yMax - plotBounds.yMin;
    const span = lockAspect ? { x: Math.max(spanX, spanY), y: Math.max(spanX, spanY) } : { x: spanX, y: spanY };
    const outlineGroups: OutlineGroup[] = [...typeGroups.entries()]
      .filter(([key]) => key === "NTC" || dosageOfLabel(key, ploidy) !== null)
      .map(([key, pts]) => ({
        key,
        color: chartCategory(key, ploidy, false).color,
        control: key === "NTC",
        points: pts.map((p) => ({ ...at(p), well: p.well })),
      }));
    const outlines = clusterOutlineTraces(outlineGroups, clusterOutline, span);
    const outsideTrace = outsideMarkerTrace(outlines.outside, t.clusterOutlineOutside);
    traces.unshift(...outlines.traces, ...(outsideTrace ? [outsideTrace] : []));
    const tooFew = outlines.tooFew.map((key) => markerCallLabel(key, t, namedMarker)).join(", ");
    const outside = outlines.outside.map((o) => o.well).join(", ");
    const famTitle = plotlyText(axisTitle(labels.fam, alleleNames?.fam, suffix));
    const allele2Title = plotlyText(axisTitle(labels.allele2, alleleNames?.allele2, suffix));
    const [xTitle, yTitle] = orientation === "allele2_x" ? [allele2Title, famTitle] : [famTitle, allele2Title];
    const layout: Record<string, unknown> = {
      xaxis: {
        title: { text: xTitle, font: { size: 12, color: colors.fontColor } },
        gridcolor: colors.gridColor,
        zerolinecolor: colors.lineColor,
        ...axes.xaxis,
      },
      yaxis: {
        title: { text: yTitle, font: { size: 12, color: colors.fontColor } },
        gridcolor: colors.gridColor,
        zerolinecolor: colors.lineColor,
        ...axes.yaxis,
      },
      paper_bgcolor: colors.paper_bgcolor,
      plot_bgcolor: colors.plot_bgcolor,
      font: { color: colors.fontColor },
      hovermode: "closest",
      dragmode: editing ? "zoom" : "select",
      // The axis mode is part of what the plot IS, so it must survive the
      // uirevision that otherwise preserves the user's pan/zoom across
      // re-renders -- without it, switching mode would leave the old range in
      // place until the marker changed.
      // Offset/origin changes must invalidate Plotly's preserved pan/zoom;
      // otherwise an explicit new range can be hidden behind the old UI state.
      uirevision: `marker-${marker.id}-${orientation}-${axisMode}-${plateBounds ? "plate" : "own"}-${lockAspect ? "aspect" : "free"}-${normalizationApplied ? "normalized" : "raw"}-${ntcAxisOffsets.x}-${ntcAxisOffsets.y}-${origin.fam}-${origin.allele2}`,
      shapes,
      // Compact legend on its own row above the plot area, below the modebar;
      // nothing is reserved under the axis title.
      margin: { t: LEGEND_MARGIN_TOP, r: 8, b: 44, l: 46 },
      legend: compactLegend(colors),
    };

    const config = {
      responsive: true,
      displayModeBar: PLOTLY_MODEBAR,
      // zoom2d/pan2d stay: picking one well out of a dense cluster needs a
      // zoom first, whichever tool a drag is bound to.
      modeBarButtonsToRemove: ["toImage", "sendDataToCloud"],
    };
    const token = ++exportRender.current;
    clearActiveChart(plotRef.current as HTMLDivElement);
    const revision = useAnalysisStore.getState().result?.analysis_context?.result_revision;
    const analysedAt = useAnalysisStore.getState().result?.analysis_context?.analysed_at;
    const entry = useSessionStore.getState().entryGeneration;
    const ownerId = useAuthStore.getState().user?.id;
    const readText = cycleReadText(scatterProvenance?.cycle, readLabels, t);
    const publishExport = (element: HTMLDivElement) => {
      // Set from the render callback, not the effect body (react-hooks/set-state-in-effect).
      setOutlineNote((prev) => (prev.tooFew === tooFew && prev.outside === outside ? prev : { tooFew, outside }));
      if (token !== exportRender.current || !revision || !scatterProvenance
        || !ownsChartResult(entry, ownerId, revision)) return;
      const wells = scopedPoints.map(point => point.well).sort().join(',');
      setActiveChart({ element, sessionId, resultRevision: revision,
        cycle: scatterProvenance.cycle, useRox: scatterProvenance.useRox, backgroundMode: scatterProvenance.backgroundMode, entry, ownerId,
        caption: `marker ${marker.name}${alleleNames ? ` (${axisTitle(labels.fam, alleleNames.fam)} / ${axisTitle(labels.allele2, alleleNames.allele2)})` : ''}; cycle ${scatterProvenance.cycle}${readText ? ` (${readText})` : ''}; ${scatterProvenance.useRox ? 'reference requested' : 'raw basis'}; background ${scatterProvenance.backgroundMode}; visible wells ${wells}; revision ${revision}; analysed ${analysedAt ?? 'unknown'}`,
        // The marker scope can be re-rendered by selected-only, boundaries,
        // assignments or chart settings without a new result revision. A PNG
        // must be tied to this immutable render, not just its result context.
        identity: `marker:${sessionId}:${entry}:${revision}:${scatterProvenance.cycle}:${scatterProvenance.useRox}:${scatterProvenance.backgroundMode}:${marker.id}:${token}:${wells}` });
    };

    if (!initialized.current) {
      Plotly.newPlot(plotRef.current, traces, layout, config).then(() => {
        initialized.current = true;
        if (plotRef.current) publishExport(plotRef.current);
        const gd = plotRef.current as PlotlyGraphDiv & {
          on?: (
            name: string,
            handler: (data?: {
              points?: Array<{ customdata?: string }>;
              // Plotly hands the originating DOM event to click handlers; the
              // selection modifiers are read from it.
              event?: MouseEvent;
            }) => void
          ) => void;
        };
        if (!gd || !gd.on || eventsBound.current) return;
        eventsBound.current = true;
        // Plotly points have no `data-well`; mirror the hovered well onto the
        // container so a right-click on a point can target it.
        gd.on("plotly_hover", (data) => {
          const well = data?.points?.[0]?.customdata;
          if (well) gd.setAttribute(HOVER_WELL_ATTRIBUTE, well);
        });
        gd.on("plotly_unhover", () => gd.removeAttribute(HOVER_WELL_ATTRIBUTE));

        // ctrl/meta toggles, shift unions, plain replaces -- the same
        // modifiers PlateView already honors. One box at a time cannot express
        // a scattered set of wells, so a new box used to erase the last one.
        gd.on("plotly_click", (data) => {
          const well = data?.points?.[0]?.customdata;
          if (!well) return;
          const event = data.event;
          if (event?.ctrlKey || event?.metaKey) toggleWell(well);
          else if (event?.shiftKey) addWells([well]);
          else selectWell(well, "scatter");
        });
        gd.on("plotly_selected", (data) => {
          const wells = data?.points?.map((p) => p.customdata).filter((w): w is string => !!w) ?? [];
          if (wells.length === 0) return;
          if (additiveRef.current) addWells(wells);
          else selectWells(wells);
        });
        gd.on("plotly_deselect", () => {
          if (!additiveRef.current) clearSelection();
        });
        gd.on("plotly_doubleclick", () => {
          // Plotly clears a selection on double-click only while dragmode is
          // select/lasso; in threshold-edit mode it resets the axes instead
          // and fires no deselect, so the selection outlived the tool (P33).
          clearSelection();
          dropSelectionOutline();
        });
      });
    } else {
      const element = plotRef.current;
      void Promise.resolve(Plotly.react(element, traces, layout, config)).then(() => publishExport(element));
    }
  }, [
    scopedPoints,
    assignmentFor, t, roxOutlierWells,
    ploidy,
    editBoundaries,
    origin,
    allele2Dye,
    roleLabels,
    marker.id,
    marker.name,
    alleleNames,
    readLabels,
    selectedWellSet,
    effectiveNtc,
    selectWell,
    selectWells,
    addWells,
    toggleWell,
    clearSelection,
    axisMode,
    plateBounds,
    lockAspect,
    clusterOutline,
    editing,
    expert,
    orientation,
    normalizationApplied,
    xMin,
    xMax,
    yMin,
    yMax,
    ntcAxisOffsets,
    sessionId,
    scatterProvenance,
    dropSelectionOutline,
  ]);

  useEffect(() => () => { if (plotRef.current) clearActiveChart(plotRef.current); }, []);

  // See the sibling effect in ScatterPlot.tsx: scatterAspect only resizes
  // the CSS-driven container, so the render effect above does not depend on
  // it, and Plotly is nudged to redraw at the new size explicitly rather
  // than relying on its own responsive observer picking up the change.
  useEffect(() => {
    if (!initialized.current || !plotRef.current) return;
    Plotly.Plots.resize(plotRef.current);
  }, [scatterAspect]);

  // P12-PLOT-TOGGLE: see ScatterPlot.tsx's matching effect -- recovers from
  // a first draw made while MultiMarkerAnalysisPanel had the curve view
  // showing instead of this one.
  useEffect(() => {
    if (!active || !initialized.current || !plotRef.current) return;
    Plotly.Plots.resize(plotRef.current);
  }, [active]);

  // Drag a radial boundary line; persists to the marker's threshold_config on
  // release (PUT /markers/{id}) then asks the parent to re-cluster so the
  // override is reflected everywhere (and survives tab-switch/re-cluster --
  // the backend treats a marker's threshold_config.boundaries as authoritative).
  useEffect(() => {
    const gd = plotRef.current as PlotlyGraphDiv | null;
    // Select mode installs nothing, so Plotly sees every mousedown and a
    // selection box can start anywhere on the canvas.
    if (!gd || !editing) return;

    const clientToData = (clientX: number, clientY: number): { x: number; y: number } | null => {
      const fl = gd._fullLayout;
      const xa = fl?.xaxis;
      const ya = fl?.yaxis;
      if (!xa || !ya || !xa._length || !ya._length || !xa.range || !ya.range) return null;
      const bb = gd.getBoundingClientRect();
      const px = clientX - bb.left - (xa._offset ?? 0);
      const py = clientY - bb.top - (ya._offset ?? 0);
      if (px < 0 || py < 0 || px > xa._length || py > ya._length) return null;
      // In allele space (x = fam, y = allele2), whichever way the axes are drawn.
      const { fam, allele2 } = fromPlot({
        x: xa.range[0] + (px / xa._length) * (xa.range[1] - xa.range[0]),
        y: ya.range[1] - (py / ya._length) * (ya.range[1] - ya.range[0]),
      }, orientation);
      return { x: fam, y: allele2 };
    };

    const clientToRatio = (clientX: number, clientY: number): number | null => {
      const data = clientToData(clientX, clientY);
      if (!data) return null;
      // Same origin the rays are anchored at, so the line follows the cursor.
      const fx = Math.max(data.x - originRef.current.fam, 0);
      const fy = Math.max(data.y - originRef.current.allele2, 0);
      const total = fx + fy;
      if (total <= 0) return null;
      return Math.max(0, Math.min(1, fx / total));
    };

    const NEAR = 0.04;

    const onDown = (e: MouseEvent) => {
      const data = clientToData(e.clientX, e.clientY);
      const fl = gd._fullLayout;
      const xa = fl?.xaxis;
      const ya = fl?.yaxis;
      if (data && xa?._length && ya?._length && xa.range && ya.range) {
        // Pixel distance is measured on the plot axes, so compare in plot x/y.
        const here = toPlot({ fam: data.x, allele2: data.y }, orientation);
        const handle = toPlot({ fam: ntcRef.current.corner.x, allele2: ntcRef.current.corner.y }, orientation);
        const dxPx = Math.abs(here.x - handle.x) /
          Math.abs(xa.range[1] - xa.range[0]) * xa._length;
        const dyPx = Math.abs(here.y - handle.y) /
          Math.abs(ya.range[1] - ya.range[0]) * ya._length;
        if (Math.hypot(dxPx, dyPx) <= 18) {
          dragNtcRef.current = true;
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }
      const cuts = editRef.current;
      const r = clientToRatio(e.clientX, e.clientY);
      if (r == null) return;
      let best = -1;
      let bd = Infinity;
      cuts.forEach((c, i) => {
        const d = Math.abs(c - r);
        if (d < bd) {
          bd = d;
          best = i;
        }
      });
      if (best >= 0 && bd < NEAR) {
        dragIndexRef.current = best;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };

    const onMove = (e: MouseEvent) => {
      if (dragNtcRef.current) {
        const data = clientToData(e.clientX, e.clientY);
        if (!data) return;
        const next = {
          key: ntcKey,
          corner: { x: Math.max(0, data.x), y: Math.max(0, data.y) },
          enabled: true,
        };
        ntcRef.current = next;
        const shapeBase = editRef.current.length;
        const nextCorner = { fam: next.corner.x, allele2: next.corner.y };
        void Plotly.relayout(gd, ntcDragRelayout(shapeBase, nextCorner, orientation));
        const handle = toPlot(nextCorner, orientation);
        void Plotly.restyle(
          gd,
          { x: [[handle.x]], y: [[handle.y]], "marker.symbol": "diamond" },
          [gd.data?.length ? gd.data.length - 1 : 0]
        );
        return;
      }
      const idx = dragIndexRef.current;
      if (idx == null) return;
      const cuts = [...editRef.current];
      const r = clientToRatio(e.clientX, e.clientY);
      if (r == null) return;
      const hi = idx > 0 ? cuts[idx - 1] - 0.002 : 0.999;
      const lo = idx < cuts.length - 1 ? cuts[idx + 1] + 0.002 : 0.001;
      cuts[idx] = Math.max(lo, Math.min(hi, r));
      editRef.current = cuts;
      setBoundaryEdit({ key: boundaryKey, cuts });
    };

    const onUp = () => {
      if (!dragNtcRef.current && dragIndexRef.current == null) return;
      const ntcOnly = dragNtcRef.current;
      dragNtcRef.current = false;
      dragIndexRef.current = null;
      if (ntcOnly) setNtcEdit(ntcRef.current);
      void persistThresholds(ntcOnly);
    };

    gd.addEventListener("mousedown", onDown, true);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      gd.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [editing, boundaryKey, ntcKey, persistThresholds, orientation]);

  useEffect(() => {
    const plot = plotRef.current;
    return () => {
      if (plot && initialized.current) {
        Plotly.purge(plot);
        initialized.current = false;
        eventsBound.current = false;
      }
    };
  }, []);

  const labels = channelLabels({ channel_labels: roleLabels ?? undefined }, allele2Dye);

  return (
    <div>
      {/* P12-PLOT-TOGGLE: see ScatterPlot.tsx's identical row for why this
          isn't folded into ScatterViewControls' header. */}
      {viewToggle && <div className="mb-1 xl:mb-px flex justify-end">{viewToggle}</div>}
      <ScatterViewControls
        runHasNtc={runHasNtc}
        dataBounds={dataBounds(
          scopedPoints.map((p) => ({ fam: p.norm_fam, allele2: p.norm_allele2 })),
          { fam: effectiveNtc.corner.x, allele2: effectiveNtc.corner.y }
        )}
        labels={labels}
        ntcCorner={
          effectiveNtc.enabled
            ? { fam: effectiveNtc.corner.x, allele2: effectiveNtc.corner.y }
            : null
        }
        effectiveNtcCorner={{ fam: effectiveNtc.corner.x, allele2: effectiveNtc.corner.y }}
        onNtcCornerChange={handleNtcCornerChange}
        normalizationApplied={normalizationApplied}
        roxOutlierWells={roxOutlierWells}
        hasNormalizationChannel={hasNormalizationChannel}
        dosageCeiling={{
          ploidy,
          applied: region?.dosage_max ?? marker.threshold_config?.dosage_max ?? null,
          observedFrom: region?.offset ?? 0,
          // K observed classes = K-1 internal cuts + 1.
          observedClasses: (region?.boundaries?.length ?? editBoundaries.length) + 1,
          uncertain: region?.offset_uncertain ?? false,
          onApply: handleDosageMaxApply,
        }}
      />
      <div
        data-testid="marker-scatter"
        data-visible-wells={scopedPoints.length}
        ref={plotRef}
        data-well-context
        className="analysis-scatter-canvas bg-white rounded-lg overflow-hidden"
        data-scatter-aspect={scatterAspect}
        style={{ width: "100%", ...scatterAspectVars(scatterAspect) }}
      />
      <ClusterOutlineNote tooFew={outlineNote.tooFew} outside={outlineNote.outside} />
    </div>
  );
}
