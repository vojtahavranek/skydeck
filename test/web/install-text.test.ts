// The settings screen's row `skydeck as an app` (web/install-text.js, S2 12.13): its words for
// every state, and which state wins when several hold.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { installRow, withCommand } from '../../web/install-text.js';
import type { InstallState } from '../../web/install-text.js';

const NOTHING: InstallState = {
  asApp: false,
  offered: false,
  asking: false,
  inTab: false,
  app: { installed: null, off: false },
  shortcut: null,
  adding: false,
  added: null,
  failed: null,
};
const INSTALLED = { installed: true, off: false };
const HINT =
  'A window of its own, with one title bar. Say no when Edge offers to pin it or to start it with Windows: Edge’s icon cannot start skydeck’s server, the shortcut of the next step can.';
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
    ...NOTHING,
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

const APP: InstallState = { ...NOTHING, asApp: true, shortcut: { state: 'none', why: null } };
const THERE = { state: 'this', why: null } as const;
const ADD = {
  button: 'add',
  text: 'Add shortcut',
  hint: 'Start skydeck from the Windows Start menu, even when its server is off.',
};

test('in the app: the shortcut, by what is at its place', () => {
  assert.deepEqual(installRow(APP), ADD);
  assert.deepEqual(installRow({ ...APP, adding: true }), { ...ADD, button: 'adding' });
  assert.equal(installRow({ ...APP, shortcut: THERE }), null);
  for (const [state, text] of [
    ['other', 'No shortcut yet'],
    ['foreign', 'No shortcut yet'],
    ['cannot', 'No shortcut from here'],
  ] as const) {
    const why = 'so it is: run skydeck window --shortcut';
    const line = { button: null, text, hint: why };
    assert.deepEqual(installRow({ ...APP, shortcut: { state, why } }), line);
    assert.deepEqual(installRow({ ...APP, shortcut: { state, why }, failed: 'x' }), line);
  }
});

test('in the app: added, and a failure, whatever is there now', () => {
  const added = { button: null, text: 'Added.', hint: 'To pin it: so.' };
  assert.deepEqual(installRow({ ...APP, shortcut: THERE, added: 'To pin it: so.' }), added);
  const failed = {
    button: 'add',
    text: 'Add shortcut',
    hint: 'no. The command for it, in a WSL terminal: skydeck window --shortcut',
    refused: true,
  };
  assert.deepEqual(installRow({ ...APP, failed: 'no' }), failed);
  assert.deepEqual(installRow({ ...APP, shortcut: THERE, failed: 'no' }), failed);
});

test('outside the app the shortcut changes nothing', () => {
  const rest = { ...APP, asApp: false, added: 'a', failed: 'f', adding: true };
  assert.deepEqual(installRow(rest), NOT_OFFERED);
  assert.deepEqual(installRow({ ...rest, offered: true }), INSTALL);
  assert.deepEqual(installRow({ ...rest, app: INSTALLED }), IN_PROFILE);
});

test('withCommand names the command once', () => {
  assert.equal(withCommand('x: skydeck window --shortcut'), 'x: skydeck window --shortcut');
});

test('on a Mac: the offer names the Dock; installed from this page, how the browser’s icon goes; in the app no row', () => {
  const mac = { ...NOTHING, mac: true };
  const hint = 'A window of its own, with skydeck’s icon and name in the Dock and in Cmd+Tab.';
  assert.deepEqual(installRow({ ...mac, offered: true }), { ...INSTALL, hint });
  assert.deepEqual(installRow({ ...mac, asking: true }), { ...ASKING, hint });
  assert.deepEqual(installRow({ ...mac, asApp: true, installedHere: true }), {
    button: null,
    text: 'Installed',
    hint: 'The browser’s own icon stays until you quit it: go to it, press Cmd+Q, then run skydeck window.',
  });
  assert.equal(installRow({ ...mac, asApp: true }), null);
  assert.deepEqual(installRow({ ...mac, app: INSTALLED }), IN_PROFILE);
  assert.deepEqual(installRow(mac), NOT_OFFERED);
});
