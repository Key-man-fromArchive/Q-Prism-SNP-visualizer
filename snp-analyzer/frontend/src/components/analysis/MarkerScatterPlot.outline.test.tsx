import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import Plotly from 'plotly.js-dist-min';
import { MarkerScatterPlot } from './MarkerScatterPlot';
import { useSessionStore } from '@/stores/session-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('plotly.js-dist-min', () => ({
  default: { newPlot: vi.fn(), react: vi.fn(), purge: vi.fn(), restyle: vi.fn(), relayout: vi.fn(), Plots: { resize: vi.fn() } },
}));
vi.mock('./ScatterViewControls', () => ({ ScatterViewControls: () => null }));

const pt = (well: string, fam: number, allele2: number, call: string) => ({
  well, sample_name: null, raw_fam: fam, raw_allele2: allele2, raw_rox: null,
  norm_fam: fam, norm_allele2: allele2, auto_cluster: call, manual_type: null,
});
const points = [
  ...Array.from({ length: 15 }, (_, i) => pt(`A${i + 1}`, 1000 + (i % 5) * 10, 200 + Math.floor(i / 5) * 10, 'Allele 1 Homo')),
  pt('B1', 1000, 800, 'Allele 1 Homo'),
  pt('C1', 600, 600, 'Heterozygous'), pt('C2', 620, 610, 'Heterozygous'),
];
// The per-marker plot reads calls from the marker's region, not auto_cluster.
const region = { assignments: Object.fromEntries(points.map((p) => [p.well, p.auto_cluster])) } as never;
const marker = { id: 'm1', name: 'M1', wells: points.map((p) => p.well), ploidy: 2, allele_labels: { fam: 'WT', allele2: 'MT' } };

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ sessionId: 'run-a', entryGeneration: 3 });
  useAuthStore.setState({ user: { id: 'u', username: 'u', display_name: 'U', role: 'user' } });
  useSettingsStore.getState().resetToDefaults();
  vi.mocked(Plotly.newPlot).mockImplementation(async (node) => { Object.assign(node, { on: vi.fn() }); });
});

type Trace = { uid?: string; legendgroup?: string; x: number[] };

async function traces(): Promise<Trace[]> {
  render(<MarkerScatterPlot sessionId="run-a" marker={marker} region={region}
    points={points} scatterProvenance={{ cycle: 1, useRox: false, backgroundMode: 'none' }}
    allele2Dye="VIC" onBoundariesPersisted={vi.fn()} />);
  await waitFor(() => expect(Plotly.newPlot).toHaveBeenCalled());
  return vi.mocked(Plotly.newPlot).mock.calls[0][1] as unknown as Trace[];
}

it('no outline by default', async () => {
  expect((await traces()).some((t) => t.uid?.startsWith('cluster-outline'))).toBe(false);
});

it('hull outlines come first and the NTC handle stays last', async () => {
  useSettingsStore.getState().setClusterOutline('hull');
  const all = await traces();
  expect(all.slice(0, 2).map((t) => t.uid)).toEqual(['cluster-outline-Allele 1 Homo', 'cluster-outline-Heterozygous']);
  expect(all.find((t) => t.uid === 'ntc-threshold')).toBeTruthy();
  expect(all.findIndex((t) => t.uid === 'ntc-threshold')).toBeGreaterThan(all.findIndex((t) => t.legendgroup === 'Heterozygous' && !t.uid));
});

it('ellipse flags the far well and names it under the plot', async () => {
  useSettingsStore.getState().setClusterOutline('ellipse');
  const all = await traces();
  expect(all.find((t) => t.uid === 'cluster-outline-outside')!.x).toEqual([1000]);
  expect(await screen.findByTestId('cluster-outline-outside')).toHaveTextContent('B1');
});
