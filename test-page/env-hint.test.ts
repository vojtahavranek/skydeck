// The bar of a shell startup file changed after the window's server took its environment (issue
// #234; S2 5.2, 12.1): on every page of the server, naming the file with `~`, `a new terminal` and
// `skydeck window --restart`; its × hides it on every page and leaves the keyboard where it was;
// reloaded, the pages show no bar; a later change of the file shows it on both again; a file name
// that holds markup is shown as text and makes no element. On a real
// test server whose environment was taken two hours ago (SKYDECK_ENV_AT), the sandbox's stand-in
// shell's one startup file, `<home>/.profile`, written in the sandbox. Never a real home or a real
// startup file.
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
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
    // The command is never broken across lines; the file may wrap.
    assert.equal(
      await readPage(
        page,
        () => {
          const command = document.querySelector('#env-hint-text code.whole');
          return command === null ? null : getComputedStyle(command).whiteSpace;
        },
        null,
      ),
      'nowrap',
    );
  }

  // ×: hidden on both, and the keyboard stays where it was: in the list's filter, what is typed
  // before and after the click lands there.
  await toZone(l.page, 'list');
  const before = await zone(l.page);
  await l.page.keyboard.press('/');
  await l.page.keyboard.type('ab');
  await l.page.locator('#env-hint-close').click();
  for (const page of pages) await until(() => barHidden(page), 'the bar hidden');
  await l.page.keyboard.type('cd');
  assert.equal(
    await l.page.locator('#list .list-filter').inputValue(),
    'abcd',
    'the filter kept it',
  );
  await l.page.keyboard.press('Escape');
  await until(
    async () => (await l.page.locator('#list .list-filter').inputValue()) === '',
    'the filter cleared',
  );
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

test('a file name that holds markup is shown as text and makes no element (issue #234)', async (t) => {
  const chromium = await browser(t);
  const takenAt = String(BigInt(Date.now() - 120 * MS_PER_MIN) * 1_000_000n);
  const markup = '<img src=x onerror=alert(1)><b>bold';
  const l = await launched(t, chromium, {
    env: { SKYDECK_ENV_AT: takenAt },
    server: (d) => {
      const zdotdir = join(d.s.home, markup);
      mkdirSync(zdotdir);
      writtenAgo(join(zdotdir, '.zshrc'), 60 * MS_PER_MIN);
      return {
        platform: (p) => ({ ...p, loginShell: '/bin/zsh', env: { ...p.env, ZDOTDIR: zdotdir } }),
      };
    },
  });
  await showsText(l.page, '#env-hint-text', /changed after/);
  assert.deepEqual(
    await readPage(
      l.page,
      () => ({
        elements: [...document.querySelectorAll('#env-hint-text *')].map((one) => one.tagName),
        file: document.querySelector('#env-hint-text code')?.textContent,
      }),
      null,
    ),
    { elements: ['CODE', 'CODE'], file: `~/${markup}/.zshrc` },
  );
  assert.deepEqual(l.problems, []);
});
