/**
 * iOS matches `accept` by registered file type, not by filename, so instrument
 * extensions it has no type for (.eds, .pcrd, .rdml) are greyed out in the
 * picker and cannot be chosen. Extensions are still checked after selection
 * and by the server; on iOS the picker filter is simply left off.
 */
function isIOS(nav: Navigator): boolean {
  if (/iPad|iPhone|iPod/.test(nav.userAgent)) return true;
  // iPadOS Safari presents itself as a Mac; no real Mac has a touch screen.
  return nav.platform === 'MacIntel' && nav.maxTouchPoints > 1;
}

export function pickerAccept(extensions: string, nav: Navigator = window.navigator): string | undefined {
  return isIOS(nav) ? undefined : extensions;
}
