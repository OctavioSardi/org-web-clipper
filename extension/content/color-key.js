// Which colour a 1-6 key means (1 = yellow … 6 = purple).
// Prefer event.code so this works when the number row does not type "1"-"6"
// unshifted (AZERTY and similar) and when event.key is "Unidentified".
// The numpad counts too. Returns 0 if the event is not a colour key, or if
// Ctrl/Alt/Meta is held (those combinations belong to the page or the browser).
function oclColorIndexFromEvent(e) {
  if (!e || e.ctrlKey || e.altKey || e.metaKey) return 0;
  const m = /^(?:Digit|Numpad)([1-6])$/.exec(e.code || '');
  if (m) return +m[1];
  if (/^[1-6]$/.test(e.key)) return +e.key;
  return 0;
}
if (typeof module !== 'undefined' && module.exports) module.exports = { oclColorIndexFromEvent };
