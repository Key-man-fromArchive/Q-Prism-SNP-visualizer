import { expect, it } from 'vitest';
import { pickerAccept } from './file-accept';

const nav = (userAgent: string, platform: string, maxTouchPoints: number) =>
  ({ userAgent, platform, maxTouchPoints }) as Navigator;
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15';

it.each([
  ['iPhone', nav('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/27.2 Mobile/15E148 Safari/604.1', 'iPhone', 5)],
  ['iPad with a desktop user agent', nav(MAC_UA, 'MacIntel', 5)],
])('leaves the picker unfiltered on %s', (_name, device) => {
  expect(pickerAccept('.eds,.pcrd', device)).toBeUndefined();
});

it.each([
  ['Mac', nav(MAC_UA, 'MacIntel', 0)],
  ['touch-screen Windows', nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0', 'Win32', 10)],
  ['Android', nav('Mozilla/5.0 (Linux; Android 16) Chrome/159.0.0.0 Mobile', 'Linux armv81', 5)],
])('keeps the filter on %s', (_name, device) => {
  expect(pickerAccept('.eds,.pcrd', device)).toBe('.eds,.pcrd');
});
