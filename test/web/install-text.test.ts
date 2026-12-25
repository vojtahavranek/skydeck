// The settings screen's row `skydeck as an app` (web/install-text.js, S2 12.13): its words for
// every state, and which state wins when several hold.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { installRow } from '../../web/install-text.js';
import type { InstallState } from '../../web/install-text.js';

const NOTHING: InstallState = {
  asApp: false,
  offered: false,
  asking: false,
  inTab: false,
  app: { installed: null, off: false },
};
const INSTALLED = { installed: true, off: false };
const HINT = 'A window of its own, with one title bar.';
const INSTALL = { button: 'install', text: 'Install', hint: HINT };
const ASKING = { button: 'asking', text: 'Install', hint: HINT };
const IN_PROFILE = { button: null, text: 'Installed', hint: 'skydeck window opens it.' };
const IN_TAB = {
  button: null,
  text: 'Not from this tab',
  hint: 'Run skydeck window and install it there.',
};
const NOT_OFFERED = {
  button: null,
  text: 'Not offered now',
  hint: 'Press F5 and look here again. If it stays so, the install guide says what to do.',
};

test('each state alone', () => {
  assert.equal(installRow({ ...NOTHING, asApp: true }), null);
  assert.deepEqual(installRow({ ...NOTHING, offered: true }), INSTALL);
  assert.deepEqual(installRow({ ...NOTHING, asking: true }), ASKING);
  assert.deepEqual(installRow({ ...NOTHING, app: INSTALLED }), IN_PROFILE);
  assert.deepEqual(installRow({ ...NOTHING, app: { installed: true, off: true } }), {
    ...IN_PROFILE,
    hint: 'window.appId is "off": skydeck window opens the plain window.',
  });
  assert.deepEqual(installRow({ ...NOTHING, inTab: true }), IN_TAB);
  assert.deepEqual(installRow(NOTHING), NOT_OFFERED);
  for (const app of [
    { installed: false, off: false },
    { installed: false, off: true },
  ]) {
    assert.deepEqual(installRow({ ...NOTHING, app }), NOT_OFFERED);
  }
});

test('the order: the app itself, the offer, the open question, installed, a tab', () => {
  const all: InstallState = {
    asApp: true,
    offered: true,
    asking: true,
    inTab: true,
    app: INSTALLED,
  };
  assert.equal(installRow(all), null);
  assert.deepEqual(installRow({ ...all, asApp: false }), INSTALL);
  assert.deepEqual(installRow({ ...all, asApp: false, offered: false }), ASKING);
  const rest = { ...all, asApp: false, offered: false, asking: false };
  assert.deepEqual(installRow(rest), IN_PROFILE);
  assert.deepEqual(installRow({ ...rest, app: NOTHING.app }), IN_TAB);
});
