// Colour keys must follow the physical 1-6 keys (event.code), not only event.key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { oclColorIndexFromEvent } = createRequire(import.meta.url)('../extension/content/color-key.js');

const ev = (partial) => ({ ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, key: '', code: '', ...partial });

test('US number row: key and code agree', () => {
  assert.equal(oclColorIndexFromEvent(ev({ key: '3', code: 'Digit3' })), 3);
  assert.equal(oclColorIndexFromEvent(ev({ key: '1', code: 'Digit1' })), 1);
  assert.equal(oclColorIndexFromEvent(ev({ key: '6', code: 'Digit6' })), 6);
  assert.equal(oclColorIndexFromEvent(ev({ key: '0', code: 'Digit0' })), 0);
  assert.equal(oclColorIndexFromEvent(ev({ key: '7', code: 'Digit7' })), 0);
});

test('AZERTY / similar: unshifted number row does not type 1-6, but Digit3 still picks colour 3', () => {
  assert.equal(oclColorIndexFromEvent(ev({ key: '"', code: 'Digit3' })), 3);
  assert.equal(oclColorIndexFromEvent(ev({ key: '&', code: 'Digit1' })), 1);
  assert.equal(oclColorIndexFromEvent(ev({ key: 'é', code: 'Digit2' })), 2);
  // Shift+3 on AZERTY types "3" (and code is still Digit3)
  assert.equal(oclColorIndexFromEvent(ev({ key: '3', code: 'Digit3', shiftKey: true })), 3);
});

test('event.key Unidentified still works from event.code', () => {
  assert.equal(oclColorIndexFromEvent(ev({ key: 'Unidentified', code: 'Digit4' })), 4);
});

test('numpad 1-6 counts; numpad 0 / 7 do not', () => {
  assert.equal(oclColorIndexFromEvent(ev({ key: '3', code: 'Numpad3' })), 3);
  assert.equal(oclColorIndexFromEvent(ev({ key: 'Unidentified', code: 'Numpad5' })), 5);
  assert.equal(oclColorIndexFromEvent(ev({ key: '0', code: 'Numpad0' })), 0);
});

test('Ctrl/Alt/Meta leave the key to the page or the browser', () => {
  assert.equal(oclColorIndexFromEvent(ev({ key: '3', code: 'Digit3', ctrlKey: true })), 0);
  assert.equal(oclColorIndexFromEvent(ev({ key: '3', code: 'Digit3', altKey: true })), 0);
  assert.equal(oclColorIndexFromEvent(ev({ key: '3', code: 'Digit3', metaKey: true })), 0);
});

test('Shift+3 on a US layout (key is #) still picks colour 3 from the physical key', () => {
  assert.equal(oclColorIndexFromEvent(ev({ key: '#', code: 'Digit3', shiftKey: true })), 3);
});

test('fallback to event.key when code is missing', () => {
  assert.equal(oclColorIndexFromEvent(ev({ key: '2' })), 2);
  assert.equal(oclColorIndexFromEvent(ev({ key: 'g', code: 'KeyG' })), 0);
  assert.equal(oclColorIndexFromEvent(null), 0);
});
