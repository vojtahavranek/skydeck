// The example of docs/panels.md, its files taken out of the guide as they stand there, in the real
// window (acceptance 1 of the panels: live data beside a session, and it follows a change of it).
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { gitCheckout } from '../test/helpers/git-checkout.ts';
import { writeExample } from '../test/helpers/panels.ts';
import { S1, S2 } from '../test/helpers/platform.ts';
import { browser } from './helpers/browser.ts';
import { inPanel } from './helpers/panels.ts';
import { clickRow, launched, logOf, PAGE_WAIT_MS } from './helpers/shell.ts';
import { until } from './helpers/terminal.ts';

test('the guide’s example shows live data beside a session and follows the selection', async (t) => {
  const markup = '<img src=x onerror=document.title=1>.txt';
  const folders: string[] = [];
  const { page, problems } = await launched(t, await browser(t), {
    server(d) {
      for (const [id, name, file] of [
        [S1, 'one', markup],
        [S2, 'two', 'second.txt'],
      ] as const) {
        const { root } = gitCheckout(d.s, { name, content: { [file]: '1\n' } });
        writeFileSync(join(root, file), '1\n2\n3\n');
        d.resumable(id, root);
        folders.push(root);
      }
      writeExample(d.deck.places.panelsDir, 'changes');
      return {};
    },
  });
  await clickRow(page, S1);
  await page.click('#panels-button', { timeout: PAGE_WAIT_MS });
  const row = page.locator('.panels-row[data-name="changes"]');
  assert.match(await row.innerText(), /Changes[^]*python3 data\.py[^]*It runs with your rights\./);
  await row.locator('.panels-on').click();

  const panel = inPanel(page);
  await panel.locator('#refresh').waitFor({ timeout: PAGE_WAIT_MS });
  const cells = (): Promise<string[]> => panel.locator('td').allInnerTexts();
  const shows = (what: string, ...texts: string[]): Promise<void> =>
    until(async () => (await cells()).join('|') === texts.join('|'), what, PAGE_WAIT_MS);
  await shows('the file that changed, its name as text', markup, '+2', '-0', '');
  assert.equal(await panel.locator('img').count(), 0);
  const bar = await panel.locator('.bar').boundingBox();
  assert.ok(bar !== null && bar.width === 60 && bar.height === 8, JSON.stringify(bar));

  writeFileSync(join(folders[0] ?? '', markup), '2\n');
  await shows('a change in the folder, with nobody asking', markup, '+1', '-1', '');
  await clickRow(page, S2);
  await shows('the other session’s folder', 'second.txt', '+2', '-0', '');
  writeFileSync(join(folders[1] ?? '', 'second.txt'), '1\n');
  await panel.locator('#refresh').click();
  await panel.locator('#problem', { hasText: 'no changes' }).waitFor({ timeout: PAGE_WAIT_MS });
  const asked = (await logOf(page)).filter((one) => one.e === 'out' && one.t === 'panel-in');
  assert.equal(asked.length, 1, 'Refresh told the program');

  rmSync(join(folders[1] ?? '', '.git'), { recursive: true });
  await panel.locator('#refresh').click();
  await panel
    .locator('#problem', { hasText: 'not a git folder' })
    .waitFor({ timeout: PAGE_WAIT_MS });
  assert.equal(await page.locator('.panel-note').isVisible(), false);
  assert.deepEqual(problems, []);
});
