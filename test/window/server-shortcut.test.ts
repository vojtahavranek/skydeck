// The shortcut in the Start menu through the server (S2 5.6, 6.3): `welcome` says whether THIS
// skydeck's is there, as the server found it once, at the end of its start. In the test process
// (A19) on the sandbox's platform, whose C: drive is a folder of the sandbox.
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Platform } from '../../src/platform/types.ts';
import { connectTestPage, serverSandbox } from '../helpers/window.ts';
import type { ServerSandbox, StartOptions } from '../helpers/window.ts';
import { putShortcut, shortcutPath } from '../helpers/window-shortcut.ts';

const sandboxed = (t: TestContext): ServerSandbox =>
  serverSandbox(t, { env: { WSL_DISTRO_NAME: 'Test' } });

/** What the welcome of a server started now says; the server is stopped again. */
async function said(
  t: TestContext,
  d: ServerSandbox,
  options: StartOptions = {},
): Promise<boolean | undefined> {
  const { server } = await d.start(options);
  const page = await connectTestPage(t, d, server);
  await server.stop('the test asks once');
  return page.welcome.shortcut;
}

test("this skydeck's shortcut is there: welcome says so; without one it says no", async (t) => {
  const d = sandboxed(t);
  assert.equal(await said(t, d), false);
  putShortcut(d);
  assert.equal(await said(t, d), true);
});

test("another skydeck's, one skydeck did not write, and one that cannot be read: no", async (t) => {
  const d = sandboxed(t);
  putShortcut(d, { env: { ...d.platform.env, WSL_DISTRO_NAME: 'Other' } });
  assert.equal(await said(t, d), false, 'of another distribution');
  writeFileSync(shortcutPath(d), 'theirs');
  assert.equal(await said(t, d), false, 'not a shortcut');
  rmSync(shortcutPath(d));
  putShortcut(d);
  const denied = (platform: Platform): Platform => ({
    ...platform,
    files: {
      ...platform.files,
      lstat(path) {
        if (path === shortcutPath(d)) throw Object.assign(new Error('no'), { code: 'EACCES' });
        return platform.files.lstat(path);
      },
    },
  });
  assert.equal(await said(t, d, { platform: denied }), false, 'an error reads as no');
  assert.equal(await said(t, d), true, 'the same file, read');
});

test('one written while the server runs is named after its next start, not before', async (t) => {
  const d = sandboxed(t);
  const { server } = await d.start();
  assert.equal((await connectTestPage(t, d, server)).welcome.shortcut, false);
  putShortcut(d);
  assert.equal((await connectTestPage(t, d, server)).welcome.shortcut, false);
  await server.stop('the test restarts it');
  assert.equal(await said(t, d), true);
});
