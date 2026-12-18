// The title bar's status buttons (web/buttons.js, src/window/buttons.ts): a configured program's
// state as a button before Switch, its panel with lines and an action (kept across polls), and the text the action
// tells as a toast. The program is a small sh script in a temporary folder.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { browser, newPage } from './helpers/browser.ts';
import { PAGE_WAIT_MS, editWorld, launched, scriptedList, showsText } from './helpers/shell.ts';

const SCRIPT = `#!/bin/sh
if [ "$1" = action ]; then echo '{"notify":"All tunnels are up"}'; exit 0; fi
echo '{"label":"Tunnels 1/2","color":"yellow","lines":[{"text":"staging","color":"green","note":"up"},{"text":"production","color":"red","note":"down"}],"actions":[{"id":"retunnel","label":"Retunnel"}]}'
`;

test('the status buttons', async (t) => {
  const chromium = await browser(t);
  const dir = mkdtempSync(join(tmpdir(), 'skydeck-buttons-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'tunnels');
  writeFileSync(script, SCRIPT);
  chmodSync(script, 0o755);

  await t.test('a button before Switch, its panel, an action and its toast', async (t) => {
    const l = await launched(t, chromium, {
      config: { buttons: [{ name: 'Tunnels', command: [script], every: 5 }] },
    });
    await showsText(l.page, '.status-button', /^Tunnels 1\/2$/);
    const before = await l.page.evaluate(
      () => document.querySelector('.status-button')?.nextElementSibling?.id ?? '',
    );
    assert.equal(before, 'switch-button');
    assert.equal(await l.page.getAttribute('.status-button .status-dot', 'data-colour'), 'yellow');
    await l.page.click('.status-button');
    await showsText(l.page, '.status-panel', /staging.*up.*production.*down.*Retunnel/s);
    const action = await l.page.$('.status-action');
    await l.page.waitForTimeout(6500);
    assert.equal(
      await action?.evaluate((node) => node.isConnected),
      true,
      'a poll that brings the same state keeps the panel’s buttons',
    );
    await l.page.click('.status-action');
    await l.page.waitForFunction(
      () => document.getElementById('toast')?.textContent?.includes('All tunnels are up') === true,
      null,
      { timeout: PAGE_WAIT_MS },
    );
    assert.deepEqual(l.problems, []);
  });

  await t.test('a list without buttons stops the asking', async (t) => {
    const page = await newPage(t, chromium);
    const asks = (w: { acts(): Record<string, unknown>[] }): number =>
      w.acts().filter((act) => act['kind'] === 'buttons').length;
    const w = await editWorld(t, page, { ...scriptedList([], []), statusButtons: 1 });
    const deadline = Date.now() + PAGE_WAIT_MS;
    while (asks(w) < 2) {
      assert.ok(Date.now() < deadline, 'the page asks for the buttons, again after 3 s');
      await page.waitForTimeout(100);
    }
    w.list({ ...scriptedList([], []), statusButtons: 0 });
    await page.waitForTimeout(300);
    const before = asks(w);
    await page.waitForTimeout(3500);
    assert.equal(asks(w), before, 'no ask after the list said there are none');
  });
});
