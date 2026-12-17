// config.json `window.oneLineHeader` (web/app.js sets `data-header`, web/cards.css draws it): the
// session's header is one line with it, four without.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { S1 } from '../test/helpers/platform.ts';
import { browser } from './helpers/browser.ts';
import { launched } from './helpers/shell.ts';
import { promptOf, resumeHere, untilScreen } from './helpers/terminal.ts';

test('the one-line header', async (t) => {
  const chromium = await browser(t);

  await t.test('with window.oneLineHeader the header is one line; without it, four', async (t) => {
    const heights: number[] = [];
    for (const oneLineHeader of [true, false]) {
      const l = await launched(t, chromium, { window: { oneLineHeader } });
      await l.page.setViewportSize({ width: 1400, height: 900 });
      l.d.resumable(S1);
      await resumeHere(l.page, S1);
      await untilScreen(l.page, promptOf(S1));
      heights.push(
        await l.page.evaluate(
          () => document.querySelector('#cards .card-header')?.getBoundingClientRect().height ?? 0,
        ),
      );
      assert.deepEqual(l.problems, []);
    }
    const [one = 0, four = 0] = heights;
    assert.ok(one <= 40, `one line: ${one} px`);
    assert.ok(four > 60, `four lines: ${four} px`);
  });
});
