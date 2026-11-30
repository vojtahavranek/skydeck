// The bar of a shell startup file changed after the window's server took its environment (issue
// #234; S2 5.2, 12.1): on every page of the server, naming the file with `~`, `a new terminal` and
// `skydeck window --restart`; its × hides it on every page and leaves the keyboard where it was;
// reloaded, the pages show no bar; a later change of the file shows it on both again. On a real
// test server whose environment was taken two hours ago (SKYDECK_ENV_AT), the sandbox's stand-in
// shell's one startup file, `<home>/.profile`, written in the sandbox. Never a real home or a real
// startup file.
import assert from 'node:assert/strict';
import { utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Page } from 'playwright';

import { S1 } from '../test/helpers/platform.ts';
import { browser } from './helpers/browser.ts';
import {
  connection,
  launched,
  pageUrl,
  readPage,
  showsText,
  toZone,
  zone,
} from './helpers/shell.ts';
import { until } from './helpers/terminal.ts';

const MS_PER_MIN = 60_000;

/** Writes `path` with its modification time `msAgo` milliseconds ago (whole seconds). */
function writtenAgo(path: string, msAgo: number): void {
  writeFileSync(path, 'export SOMETHING=1\n');
  const seconds = Math.floor((Date.now() - msAgo) / 1000);
  utimesSync(path, seconds, seconds);
}

function barHidden(page: Page): Promise<boolean> {
  return readPage(page, () => document.getElementById('env-hint')?.hidden === true, null);
}

test('the bar of a changed shell startup file (issue #234, S2 5.2, 12.1)', async (t) => {
  const chromium = await browser(t);
  const takenAt = String(BigInt(Date.now() - 120 * MS_PER_MIN) * 1_000_000n);
  let profile = '';
  const l = await launched(t, chromium, {
    env: { SKYDECK_ENV_AT: takenAt },
    server: (d) => {
      profile = join(d.s.home, '.profile');
      writtenAgo(profile, 60 * MS_PER_MIN);
      return { envHintEveryMs: 100 };
    },
  });
  l.d.resumable(S1);
  const other = await l.page.context().newPage();
  await other.goto(pageUrl(l.server.port));
  await connection(other, 'open');
  const pages = [l.page, other];

  for (const page of pages) {
    const text = await showsText(page, '#env-hint-text', /^~\/\.profile changed after/);
    assert.match(text, /a new terminal/);
    assert.match(text, /skydeck window --restart/);
    assert.match(text, /New sessions here do not have the change yet/);
    assert.deepEqual(
      await readPage(
        page,
        () => [...document.querySelectorAll('#env-hint-text code')].map((one) => one.textContent),
        null,
      ),
      ['~/.profile', 'skydeck window --restart'],
    );
  }

  // ×: hidden on both, and the keyboard stays where it was.
  await toZone(l.page, 'list');
  const before = await zone(l.page);
  await l.page.locator('#env-hint-close').click();
  for (const page of pages) await until(() => barHidden(page), 'the bar hidden');
  assert.equal(await zone(l.page), before, 'the focus zone as it was');

  // Reloaded, connected and listed: still hidden.
  for (const page of pages) {
    await page.reload();
    await connection(page, 'open');
    await until(
      () => readPage(page, (id) => document.querySelector(`#list [data-id="${id}"]`) !== null, S1),
      'S1 listed after the reload',
    );
    assert.equal(await barHidden(page), true, 'no bar after the reload');
  }

  // A later change of the file: shown on both again.
  writtenAgo(profile, 30 * MS_PER_MIN);
  for (const page of pages) {
    await showsText(page, '#env-hint-text', /^~\/\.profile changed after/);
  }
  assert.deepEqual(l.problems, []);
});
