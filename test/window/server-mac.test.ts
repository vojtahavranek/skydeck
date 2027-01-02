// The window's server on a Mac (platform.system 'mac', on any system): without Apple's developer
// tools neither git nor python3 is started, which there would open an install window with nobody
// at the keyboard. In the test process, on stand-ins of xcode-select and of the two stubs.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { realPlatform } from '../../src/platform/real.ts';
import { controlClient } from '../../src/window/client.ts';
import { gitCheckout, gitTestEnv } from '../helpers/git-checkout.ts';
import { installMacApp } from '../helpers/mac-app.ts';
import { updateSeam } from '../helpers/update.ts';
import { connectTestPage, serverSandbox, WAIT_MS } from '../helpers/window.ts';

describe('the welcome', () => {
  test('says that the server runs on a Mac; elsewhere it holds no such field', async (t) => {
    const d = serverSandbox(t);
    for (const system of ['mac', 'linux', undefined] as const) {
      const server = await d.start({ platform: (p) => ({ ...p, system }) });
      const { welcome } = await connectTestPage(t, d, server.server);
      if (system === 'mac') assert.equal(welcome.system, 'mac');
      else assert.equal(Object.hasOwn(welcome, 'system'), false);
      await server.server.stop('the next one starts');
    }
  });
});

describe('skydeck as an app', () => {
  test('act settings: installed once the browser wrote the app of this server’s port; no shortcut, and none is added', async (t) => {
    const d = serverSandbox(t);
    const { server } = await d.start({ platform: (p) => ({ ...p, system: 'mac' }) });
    const page = await connectTestPage(t, d, server);
    const settings = async () => (await page.act({ kind: 'settings' })).settings;
    assert.deepEqual((await settings())?.app, { installed: false, off: false });

    const profile = join(d.deck.places.stateDir, 'browser-profile');
    installMacApp(d.platform.homeDir, profile, server.port);
    assert.deepEqual((await settings())?.app, { installed: true, off: false });
    assert.equal((await settings())?.shortcut, null);
    assert.equal((await page.act({ kind: 'shortcut-add' })).ok, false);
  });
});

describe('a server on a Mac without the developer tools', () => {
  test('its start, its check for a newer skydeck and a check asked for start no stub; it says what it says without a python3 and a git', async (t) => {
    const d = serverSandbox(t, { window: { updateCheck: 'daily' } });
    const c = gitCheckout(d.s);
    const mark = join(d.s.root, 'a-stub-ran');
    const stubs = join(d.s.root, 'stubs');
    mkdirSync(stubs);
    const names = ['git', 'python3'].map((name) => join(stubs, name));
    for (const stub of names)
      writeFileSync(stub, `#!/bin/sh\necho x >>'${mark}'\n`, { mode: 0o755 });
    const xcodeSelect = join(d.s.root, 'xcode-select');
    writeFileSync(xcodeSelect, '#!/bin/sh\nexit 2\n', { mode: 0o755 });
    const mac = realPlatform({
      system: 'mac',
      refuseWindows: true,
      developerTools: { xcodeSelect, stubs: names },
    });
    const server = await d.start({
      platform: (p) => ({
        ...p,
        system: 'mac',
        runner: mac.runner,
        processes: mac.processes,
        env: { ...p.env, ...gitTestEnv(d.s), ...updateSeam(d.s, c), PATH: stubs },
      }),
    });

    const status = await controlClient(d.platform.net, d.files.serverSock).status();
    assert.deepEqual(status.python, { found: false, version: null });
    const page = await connectTestPage(t, d, server.server);
    const asked = await page.act({ kind: 'update-check' }, WAIT_MS);
    assert.equal(asked.update?.check?.state, 'cannot', JSON.stringify(asked));
    assert.match(JSON.stringify(asked.update), /git was not found on PATH/);
    assert.equal(existsSync(mark), false, 'no stub was started');
  });
});
