// Cluster outlines on the scatter (docs/planning/cluster-outline-2026-12-10/PLAN.md):
// off by default; "Convex hull" and "95% ellipse" add filled outline traces at
// the START of the trace list (the NTC handle restyles the last one), and the
// choice is a persisted setting.
import { test, expect, type Page } from '@playwright/test';
import { login } from './helpers';

const shot = (name: string) => process.env.E2E_SHOTS_DIR
  ? `${process.env.E2E_SHOTS_DIR}/${name}` : test.info().outputPath(name);

type PlotNode = HTMLElement & { data?: { uid?: string; type?: string; fill?: string }[] };
const uids = (page: Page) => page.locator('#scatter-plot').evaluate((node) =>
  ((node as PlotNode).data ?? []).map((t) => t.uid ?? ''));
const outlineCount = async (page: Page) => (await uids(page)).filter((u) => u.startsWith('cluster-outline-')).length;

test('cluster outline: off by default, hull and ellipse drawn under the points, persisted', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await login(page);
  await page.locator('#example-select').selectOption('2');
  await page.locator('#tab-results').click();
  await expect(page.locator('#scatter-plot .xtitle').first()).toBeVisible();

  const select = page.getByTestId('cluster-outline-select').first();
  await expect(select).toHaveValue('off');
  expect(await outlineCount(page)).toBe(0);

  await select.selectOption('hull');
  await expect.poll(() => outlineCount(page)).toBeGreaterThan(0);
  const hull = await uids(page);
  const firstPoints = hull.findIndex((u) => !u.startsWith('cluster-outline'));
  expect(hull.slice(0, firstPoints).every((u) => u.startsWith('cluster-outline-'))).toBe(true);
  expect(hull[hull.length - 1].startsWith('cluster-outline')).toBe(false);
  await page.locator('#scatter-plot').screenshot({ path: shot('cluster-outline-hull.png') });

  await select.selectOption('ellipse');
  await expect.poll(async () => (await uids(page)).some((u) => u.startsWith('cluster-outline-'))).toBe(true);
  await page.locator('#scatter-plot').screenshot({ path: shot('cluster-outline-ellipse.png') });

  await page.reload();
  await page.locator('#tab-results').click();
  await expect(page.getByTestId('cluster-outline-select').first()).toHaveValue('ellipse');

  await page.getByTestId('cluster-outline-select').first().selectOption('off');
  await expect.poll(() => outlineCount(page)).toBe(0);
});
