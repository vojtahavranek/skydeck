// The installed Edge app (S2 5.3): its id worked out from the port, and what the profile folder on
// a stand-in C: drive says about it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { DEFAULT_CONFIG } from '../../src/platform/config.ts';
import type { Platform } from '../../src/platform/types.ts';
import { appPayload, appState, appToOpen, edgeAppId, macApp } from '../../src/window/edge-app.ts';
import { installMacApp } from '../helpers/mac-app.ts';
import { testPlatform } from '../helpers/platform.ts';

const PROFILE = 'C:\\Users\\me\\edge profile';
const ID = edgeAppId(47613);

/** A platform with a stand-in C: drive, and where Edge keeps the app ID in the profile there. */
function machine(t: TestContext): { platform: Platform; drive: string; folder: string } {
  const { platform, sandbox } = testPlatform(t);
  const drive = join(sandbox.root, 'c');
  mkdirSync(drive);
  const profile = join(drive, 'Users', 'me', 'edge profile');
  return {
    platform: { ...platform, env: { ...platform.env, SKYDECK_TEST_MNT_C: drive } },
    drive,
    folder: join(profile, 'Default', 'Web Applications', 'Manifest Resources', ID),
  };
}

test('edgeAppId: the first 16 bytes of the SHA-256 of the SHA-256 of the address, as letters a to p', () => {
  assert.equal(edgeAppId(47613), 'mdnijgbgmkckcefloeocankncokdilia');
  for (const port of [1, 47000, 65535]) {
    const once = createHash('sha256').update(`http://127.0.0.1:${port}/`).digest();
    const hex = createHash('sha256').update(once).digest('hex').slice(0, 32);
    const letters = [...hex].map((digit) => 'abcdefghijklmnop'[parseInt(digit, 16)]).join('');
    assert.equal(edgeAppId(port), letters);
  }
});

test('appState: installed with something in its folder, absent with an empty folder, a file or none', (t) => {
  const { platform, folder } = machine(t);
  assert.equal(appState(platform, PROFILE, ID), 'absent', 'no profile yet');
  mkdirSync(folder, { recursive: true });
  assert.equal(appState(platform, PROFILE, ID), 'absent', 'an empty folder');
  writeFileSync(join(folder, 'icon'), '');
  assert.equal(appState(platform, PROFILE, ID), 'installed');
  assert.equal(appState(platform, PROFILE, edgeAppId(1)), 'absent', 'another app');
  rmSync(folder, { recursive: true });
  writeFileSync(folder, 'a file');
  assert.equal(appState(platform, PROFILE, ID), 'absent', 'a file');
});

test('appState: unknown for a drive that is not there, a path WSL cannot read, and an error', (t) => {
  const { platform, drive, folder } = machine(t);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'icon'), '');
  assert.equal(appState(platform, 'D:\\edge', ID), 'unknown');
  assert.equal(appState(platform, 'C:\\Users\\..\\edge', ID), 'unknown');
  const failing: Platform = {
    ...platform,
    files: {
      ...platform.files,
      stat: (path) => {
        if (path === folder) throw Object.assign(new Error('denied'), { code: 'EACCES' });
        return platform.files.stat(path);
      },
    },
  };
  assert.equal(appState(failing, PROFILE, ID), 'unknown');
  rmSync(drive, { recursive: true });
  assert.equal(appState(platform, PROFILE, ID), 'unknown', 'the drive is not mounted');
});

test('appToOpen without an id opens an app only when it is known to be installed', (t) => {
  const { platform, drive, folder } = machine(t);
  const window = { ...DEFAULT_CONFIG.window };
  assert.deepEqual(appToOpen(platform, window, PROFILE, 47613), { id: null, note: null });
  mkdirSync(join(folder, 'Icons'), { recursive: true });
  assert.deepEqual(appToOpen(platform, window, PROFILE, 47613), { id: ID, note: null });
  assert.deepEqual(appToOpen(platform, window, PROFILE, 47614), { id: null, note: null });
  rmSync(drive, { recursive: true });
  assert.deepEqual(appToOpen(platform, window, PROFILE, 47613), { id: null, note: null });
});

test('appPayload: installed or not, null when the profile cannot be found or looked at; "off" is said beside it', (t) => {
  const { platform, drive, folder } = machine(t);
  const window = { ...DEFAULT_CONFIG.window, profileDir: PROFILE };
  const off = { ...window, appId: 'off' };
  assert.deepEqual(appPayload(platform, window, 47613), { installed: false, off: false });
  mkdirSync(join(folder, 'Icons'), { recursive: true });
  assert.deepEqual(appPayload(platform, window, 47613), { installed: true, off: false });
  assert.deepEqual(appPayload(platform, off, 47613), { installed: true, off: true });
  const underived = { ...window, profileDir: null };
  assert.deepEqual(appPayload(platform, underived, 47613), { installed: null, off: false });
  rmSync(drive, { recursive: true });
  assert.deepEqual(appPayload(platform, off, 47613), { installed: null, off: true });
});

// ---------------------------------------------------------------------------------------------
// A Mac

test('macApp: the app of this port in this profile, under any name and any browser', (t) => {
  const { platform } = testPlatform(t);
  const profile = join(platform.homeDir, 'a & b', 'browser-profile');
  assert.equal(macApp(platform, profile, 47613), null, 'no Applications folder');

  installMacApp(platform.homeDir, '/home/me/Library/Chrome', 47613);
  installMacApp(platform.homeDir, profile, 47614, { name: 'other port.app' });
  installMacApp(platform.homeDir, `${profile}-2`, 47613, { name: 'other profile.app' });
  assert.equal(macApp(platform, profile, 47613), null);

  const folder = 'Brave Browser Apps.localized';
  const app = installMacApp(platform.homeDir, profile, 47613, { folder, name: 'skydeck 1.app' });
  assert.equal(macApp(platform, profile, 47613), app);

  // The browser writes the real path.
  mkdirSync(profile, { recursive: true });
  const link = join(platform.homeDir, 'link');
  symlinkSync(profile, link);
  const real = installMacApp(platform.homeDir, realpathSync(profile), 47613, {
    folder,
    name: 'skydeck 1.app',
  });
  assert.equal(macApp(platform, link, 47613), real);
  assert.equal(macApp(platform, `${profile}/`, 47613), real, 'a slash at the end');
});

test('macApp: what cannot be read is passed over', (t) => {
  const { platform } = testPlatform(t);
  const profile = join(platform.homeDir, 'browser-profile');
  const other = installMacApp(platform.homeDir, '/other', 47613, { name: 'a.app' });
  const app = installMacApp(platform.homeDir, profile, 47613);
  const refusing = (part: string): Platform => ({
    ...platform,
    files: {
      ...platform.files,
      readText(path) {
        if (path.startsWith(part)) throw Object.assign(new Error('no'), { code: 'EACCES' });
        return platform.files.readText(path);
      },
    },
  });
  assert.equal(macApp(refusing(other), profile, 47613), app);
  assert.equal(macApp(refusing(app), profile, 47613), null);
});
