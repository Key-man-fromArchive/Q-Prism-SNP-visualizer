import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import Plotly from 'plotly.js-dist-min';
import { ScatterPlot } from './ScatterPlot';
import { getScatter } from '@/lib/api';
import { useAnalysisStore } from '@/stores/analysis-store';
import { useSessionStore } from '@/stores/session-store';
import { useSelectionStore } from '@/stores/selection-store';
import { useDataStore } from '@/stores/data-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useAuthStore } from '@/stores/auth-store';
import { useNavigationStore } from '@/stores/navigation-store';
import type { ScatterPoint, ScatterResponse } from '@/types/api';

vi.mock('plotly.js-dist-min', () => ({
  default: { newPlot: vi.fn(), react: vi.fn(), purge: vi.fn(), restyle: vi.fn(), relayout: vi.fn(), Plots: { resize: vi.fn() } },
}));
vi.mock('@/lib/api', () => ({ getScatter: vi.fn(), runClustering: vi.fn() }));
vi.mock('./ScatterViewControls', () => ({ ScatterViewControls: () => null }));

const pt = (well: string, fam: number, allele2: number, call: string): ScatterPoint => ({
  well, sample_name: null, raw_fam: fam, raw_allele2: allele2, raw_rox: null,
  norm_fam: fam, norm_allele2: allele2, auto_cluster: call, manual_type: null,
}) as ScatterPoint;

// 15 tight Allele-1 wells on a grid plus one far one; 3 hets (too few for an
// ellipse); 2 NTC.
const homo = Array.from({ length: 15 }, (_, i) => pt(`A${i + 1}`, 1000 + (i % 5) * 10, 200 + Math.floor(i / 5) * 10, 'Allele 1 Homo'));
const points = [
  ...homo,
  pt('B1', 1000, 800, 'Allele 1 Homo'),
  pt('C1', 600, 600, 'Heterozygous'), pt('C2', 620, 610, 'Heterozygous'), pt('C3', 610, 590, 'Heterozygous'),
  pt('D1', 50, 40, 'NTC'), pt('D2', 60, 45, 'NTC'),
];
const response: ScatterResponse = { cycle: 1, allele2_dye: 'VIC', points };

type Trace = { uid?: string; legendgroup?: string; type?: string; name?: string; x: number[] };
const lastTraces = (): Trace[] => {
  const calls = [...vi.mocked(Plotly.newPlot).mock.calls, ...vi.mocked(Plotly.react).mock.calls];
  return calls[calls.length - 1][1] as unknown as Trace[];
};
const outlineUids = () => lastTraces().filter((t) => t.uid?.startsWith('cluster-outline')).map((t) => t.uid);

beforeEach(() => {
  vi.clearAllMocks();
  useAnalysisStore.getState().clear();
  useAuthStore.setState({ user: null });
  useSessionStore.setState({ sessionId: 'run-a', wellGroups: null });
  useSelectionStore.setState({ currentCycle: 1, selectedGroup: null, selectedWells: [], focusSelectedWells: false });
  useDataStore.setState({ scatterPoints: [], wellTypeAssignments: {}, plateWells: points.map((p) => ({ well: p.well })) as never });
  useNavigationStore.setState({ qualityTarget: null, qualityLease: null, qualityNavigating: false });
  useSettingsStore.getState().resetToDefaults();
  vi.mocked(getScatter).mockResolvedValue(response);
  vi.mocked(Plotly.newPlot).mockImplementation(async (node) => { Object.assign(node, { on: vi.fn() }); });
  vi.mocked(Plotly.react).mockResolvedValue(undefined as never);
});

it('draws no outline and leaves legend groups alone by default', async () => {
  render(<ScatterPlot />);
  await waitFor(() => expect(Plotly.newPlot).toHaveBeenCalled());
  expect(useSettingsStore.getState().clusterOutline).toBe('off');
  expect(outlineUids()).toEqual([]);
  expect(lastTraces().some((t) => t.legendgroup)).toBe(false);
});

it('hull: one outline per call and NTC, prepended so the NTC handle stays the last trace', async () => {
  useSettingsStore.getState().setClusterOutline('hull');
  render(<ScatterPlot />);
  await waitFor(() => expect(Plotly.newPlot).toHaveBeenCalled());
  await waitFor(() => expect(outlineUids()).toHaveLength(3));
  const traces = lastTraces();
  expect(traces.slice(0, 3).map((t) => t.uid)).toEqual(outlineUids());
  expect(traces[traces.length - 1].uid).toBe('ntc-threshold');
  const homoTrace = traces.find((t) => t.type === 'scattergl' && t.x.length === 16)!;
  expect(homoTrace.legendgroup).toBe('Allele 1 Homo');
  expect(screen.queryByTestId('cluster-outline-note')).toBeNull();
});

it('ellipse: big calls only, far well ringed and named, small call reported', async () => {
  useSettingsStore.getState().setClusterOutline('ellipse');
  render(<ScatterPlot />);
  await waitFor(() => expect(Plotly.newPlot).toHaveBeenCalled());
  await waitFor(() => expect(outlineUids()).toEqual(['cluster-outline-Allele 1 Homo', 'cluster-outline-outside']));
  const ring = lastTraces().find((t) => t.uid === 'cluster-outline-outside')!;
  expect(ring.x).toEqual([1000]);
  expect(await screen.findByTestId('cluster-outline-outside')).toHaveTextContent('B1');
  expect(screen.getByTestId('cluster-outline-too-few')).toBeInTheDocument();
});

it('re-renders when the mode changes', async () => {
  render(<ScatterPlot />);
  await waitFor(() => expect(Plotly.newPlot).toHaveBeenCalled());
  act(() => useSettingsStore.getState().setClusterOutline('hull'));
  await waitFor(() => expect(outlineUids()).toHaveLength(3));
  act(() => useSettingsStore.getState().setClusterOutline('off'));
  await waitFor(() => expect(outlineUids()).toEqual([]));
});
