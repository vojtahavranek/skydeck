// The keyboard and the panels (S2 12.8, 12.9, 15.6): Ctrl+Shift+B, the window's own keys inside a
// panel, who has the keyboard, the switcher's command, and the panel opened again at the next start.
// What reached the program is read from the stand-in's record of its input, not from the page.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Browser, Page } from 'playwright';

import { sh, writePanel } from '../test/helpers/panels.ts';
import { S1, S2 } from '../test/helpers/platform.ts';
import { browser, newContext } from './helpers/browser.ts';
import {
  inPanel,
  openFromList,
  panelView,
  scripted,
  TAKERS,
  turnedOn,
  withPanels,
} from './helpers/panels.ts';
import {
  active,
  browserRefresh,
  clickRow,
  connection,
  keyMessage,
  launched,
  logOf,
  PAGE_WAIT_MS,
  pageUrl,
  scriptedList,
  selectedRow,
  showsText,
  TERM_A,
} from './helpers/shell.ts';
import { inputOf, promptOf, resumeHere, until, untilScreen } from './helpers/terminal.ts';
import { controlClient } from '../src/window/client.ts';

const FIELD = `<input id="i" style="width:200px;height:40px"><button id="b">b</button>
  <pre id="keys"></pre><script>
    addEventListener('keydown', (e) => keys.append(e.key + ' '), true);
  </script>`;

const focusIs = (page: Page, what: string): Promise<unknown> =>
  showsText(page, '#focus-zone', new RegExp(`^Focus: ${what}$`));

/** A real server with S1's terminal shown and the panel `p` open beside it. */
async function beside(t: TestContext, chromium: Browser, html: string, view = '#i') {
  const l = await withPanels(t, chromium, { p: { html } });
  await resumeHere(l.page, S1);
  await untilScreen(l.page, promptOf(S1));
  await openFromList(l.page, 'p');
  await inPanel(l.page).locator(view).waitFor({ timeout: PAGE_WAIT_MS });
  const typed = (): string => Buffer.from(inputOf(l.d.record, S1), 'hex').toString('utf8');
  return { ...l, typed };
}

test('panels and the keyboard', async (t) => {
  const chromium = await browser(t);

  await t.test('Ctrl+Shift+B closes and opens the last used panel', async (t) => {
    const w = await scripted(t, chromium, [panelView('a'), panelView('b', { state: 'off' })]);
    const { page } = w;
    const chord = (): Promise<void> => page.keyboard.press('Control+Shift+B');
    await page.click('#list input');
    await chord(); // none used yet: the list, with the keyboard
    await page.waitForSelector('.panels-list');
    await until(
      () => page.evaluate(() => document.activeElement?.matches('.panels-line') === true),
      'the list has the keyboard',
    );
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('.panels-list'), false);
    assert.equal(
      await page.evaluate(() => document.activeElement?.matches('#list input')),
      true,
      'and gives it back',
    );
    await page.mouse.click(700, 500);

    await chord();
    await until(
      () => page.evaluate(() => document.activeElement?.matches('.panels-line') === true),
      'the list has the keyboard',
    );
    await page.keyboard.press('Enter');
    await page.waitForSelector('.panel-frame');
    assert.equal(await active(page), 'in #terminal', 'opening gives the panel no keyboard');
    await focusIs(page, 'terminal');
    await chord();
    await page.waitForSelector('#panel', { state: 'hidden' });
    await chord();
    await page.waitForSelector('.panel-frame');
    await chord();
    w.views[0] = panelView('a', { state: 'changed' });
    await chord();
    await page.waitForSelector('.panels-row[data-marked][data-name="a"]');
    assert.equal(await page.isVisible('#panel'), false);
    assert.deepEqual(w.asked, [
      'panel-open a',
      `panel-close ${w.run() - 1}`,
      'panel-open a',
      `panel-close ${w.run()}`,
    ]);
    assert.deepEqual(w.of('input'), []);
  });

  await t.test('the key closes an open panel whose folder is gone, the last of all', async (t) => {
    const w = await scripted(t, chromium, [panelView('a')]);
    const { page } = w;
    await openFromList(page, 'a');
    await page.click('#terminal', { position: { x: 200, y: 400 } });
    w.views.length = 0;
    w.relist();
    await page.waitForSelector('#panels-button', { state: 'hidden' });
    w.tell({ ended: { text: 'this panel is no longer there', lines: [] } });
    assert.equal(await page.isVisible('#panel'), true);

    await page.keyboard.press('Control+Shift+B');
    await page.waitForSelector('#panel', { state: 'hidden' });
    await until(() => w.asked.length === 2, 'the close is asked for');
    assert.deepEqual(w.asked, ['panel-open a', `panel-close ${w.run()}`]);

    // Nothing is left: the key is the browser's again.
    await page.evaluate(() => {
      addEventListener('keydown', (e) => {
        if (e.key === 'B') document.body.dataset['left'] = String(e.defaultPrevented);
      });
    });
    await page.keyboard.press('Control+Shift+B');
    assert.equal(await page.evaluate(() => document.body.dataset['left']), 'false');
    assert.equal(await page.isVisible('.panels-list'), false);
    assert.deepEqual(w.of('input'), []);
  });

  await t.test('without a panel the key is left as it was', async (t) => {
    for (const count of [0, 1]) {
      const views = count === 0 ? [] : [panelView('a')];
      const w = await scripted(t, chromium, views);
      await w.page.evaluate(() => {
        addEventListener('keydown', (e) => {
          if (e.key === 'B') document.body.dataset['left'] = String(e.defaultPrevented);
        });
      });
      for (const at of ['#terminal', '#list']) {
        await w.page.click(at, { position: { x: 200, y: 400 } });
        await w.page.keyboard.press('Control+Shift+B');
        const left = await w.page.evaluate(() => document.body.dataset['left']);
        // With a panel the key is stopped at the window, before this listener.
        assert.equal(left, count === 0 ? 'false' : undefined, `${count} ${at}`);
      }
      assert.equal(await w.page.isVisible('.panels-list'), count === 1);
      assert.deepEqual(w.of('input'), []);
    }
  });

  await t.test(
    'the window’s own keys work inside a panel, and typing goes on elsewhere',
    async (t) => {
      const l = await beside(t, chromium, FIELD);
      const { page, d } = l;
      const field = inPanel(page).locator('#i');
      const into = async (): Promise<void> => {
        await field.click();
        await focusIs(page, 'panel');
        assert.equal(await page.locator('#panel.focused').count(), 1);
        assert.equal(await page.locator('.zone.focused').count(), 1);
      };
      await into();
      await page.keyboard.type('in');
      assert.equal(await field.inputValue(), 'in');

      // The terminal, by the zone chord; then by the session's number, held on.
      await page.keyboard.press('Control+Shift+L');
      await focusIs(page, 'terminal');
      await page.keyboard.type('a');
      await into();
      await page.keyboard.down('Control');
      await page.keyboard.down('Shift');
      await page.keyboard.down('Digit1');
      await focusIs(page, 'terminal');
      await page.keyboard.down('Digit1');
      await page.keyboard.up('Shift');
      await page.keyboard.up('Control');
      for (let n = 0; n < 3; n++) await page.keyboard.down('Digit1'); // now it types a 1
      await page.keyboard.up('Digit1');
      await page.keyboard.type('b');
      await until(() => l.typed().endsWith('ab'), 'both letters, and nothing between them');

      // S2 needs the user: J goes there, O and Ctrl+Tab come back.
      d.resumable(S2);
      await clickRow(page, S2);
      await page.locator('#cards .header-button', { hasText: 'Unread' }).click();
      await clickRow(page, S1);
      await until(
        async () => /1 needs? you/.test((await page.textContent('#counts')) ?? ''),
        'S2 needs the user',
      );
      await into();
      await page.keyboard.press('Control+Shift+J');
      await until(async () => (await selectedRow(page)) === S2, 'J selects S2');
      for (const back of ['Control+Shift+O', 'Control+Tab']) {
        const before = await selectedRow(page);
        await into();
        await page.keyboard.press(back);
        await until(async () => (await selectedRow(page)) !== before, back);
      }
      await clickRow(page, S1);
      await focusIs(page, 'terminal');

      await into();
      await page.keyboard.press('Control+Shift+H');
      await page.waitForSelector('#help:not([hidden])');
      await focusIs(page, 'panel');
      await page.keyboard.press('Control+Shift+H');
      await page.waitForSelector('#help', { state: 'hidden' });
      await page.keyboard.press('Control+Shift+C');
      await page.waitForTimeout(600); // the click is no longer what the frame would name
      await page.keyboard.press('Control+Shift+P');
      await page.waitForSelector('.switcher-panel');
      await page.keyboard.type('x');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.switcher-panel', { state: 'hidden' });
      await focusIs(page, 'panel'); // given back by the page itself
      await page.waitForTimeout(400);
      await page.keyboard.type('!');
      // The page was inert under the switcher, so the panel's field is no longer its active one.
      assert.match((await inPanel(page).locator('#keys').textContent()) ?? '', /! $/);

      await page.keyboard.press('Control+Shift+F');
      await focusIs(page, 'terminal');
      await until(async () => (await active(page)) === 'in #terminal', 'find is the terminal’s');
      await page.keyboard.press('Escape');
      await into();
      await page.keyboard.press('Control+Shift+S');
      await page.waitForSelector('#shell:not([hidden])', { timeout: PAGE_WAIT_MS });
      await into();
      await page.keyboard.press('Control+Shift+N');
      await page.waitForSelector('#right-zone[data-pane="new"]');
      await until(
        () => page.evaluate(() => document.activeElement?.tagName === 'INPUT'),
        'the form has the keyboard',
      );
      await page.keyboard.press('Escape');

      // The panel saw none of them.
      const seen = (await inPanel(page).locator('#keys').textContent()) ?? '';
      assert.doesNotMatch(seen, /[A-Z] |Tab /, seen);
      await into();
      await page.keyboard.press('Control+Shift+B');
      await page.waitForSelector('#panel', { state: 'hidden' });
      await focusIs(page, 'terminal');
      assert.equal(l.typed(), 'ab');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test('a reload key inside a panel is skydeck’s own reload', async (t) => {
    const l = await beside(t, chromium, FIELD);
    const { page } = l;
    const cdp = await page.context().newCDPSession(page);
    const reloads = async (): Promise<number> =>
      (await logOf(page)).filter((entry) => entry.e === 'unload').length;
    const keys = [
      () => page.keyboard.press('F5'),
      () => page.keyboard.press('Control+R'),
      () => page.keyboard.press('Control+Shift+R'),
      () => browserRefresh(cdp, null),
    ];
    for (const [n, key] of keys.entries()) {
      await inPanel(page).locator('#i').click({ timeout: PAGE_WAIT_MS });
      await focusIs(page, 'panel');
      await key();
      await until(async () => (await reloads()) === n + 1, `reload ${n + 1}`);
      await connection(page, 'open');
      await page.waitForSelector('.panel-frame', { timeout: PAGE_WAIT_MS }); // opened again
    }
    const log = await logOf(page);
    const first = log.findIndex((entry) => entry.e === 'unload');
    // S2 15.3: a new connection has proven the server before the page goes.
    assert.ok(log.slice(0, first).filter((entry) => entry.e === 'ws').length >= 2);
  });

  await t.test('no panel takes the keyboard from the terminal by itself', async (t) => {
    const lost: Record<string, number> = {};
    const one = async (name: string): Promise<void> => {
      const l = await beside(t, chromium, TAKERS[name] ?? '');
      const { page } = l;
      await page.mouse.click(700, 500);
      await focusIs(page, 'terminal');
      await page.keyboard.type('x'.repeat(80), { delay: 110 });
      await page.waitForTimeout(500);
      // Typed again until it is there: a taking can cost a letter of it too.
      const whole = async (): Promise<boolean> => {
        await page.keyboard.type('end');
        await page.waitForTimeout(200);
        return l.typed().endsWith('end');
      };
      await until(whole, `${name}: the terminal has the keyboard`);
      lost[name] = 80 - (/^x*/.exec(l.typed())?.[0].length ?? 0);
      // How often it took the keyboard while the letters came.
      const takings = name === 'every 700 ms' ? 13 : name === 'busy' ? 6 : 1;
      assert.ok(lost[name] <= 2 * takings, JSON.stringify(lost));
      assert.match(l.typed(), /^x+[end]*end$/);
      assert.equal(await selectedRow(page), S1);
      assert.deepEqual(l.d.edgeCalls(), []);
      assert.deepEqual(l.problems, [], name);
    };
    await Promise.all(['once', 'muted', 'poisoned'].map(one));
    await Promise.all(['reopen', 'busy', 'every 700 ms'].map(one));
    t.diagnostic(`letters lost of 80: ${JSON.stringify(lost)}`);
  });

  await t.test(
    'an answer that takes the focus after the user went back to the terminal costs at most the letter in flight',
    async (t) => {
      const l = await beside(
        t,
        chromium,
        `<input id="i"><button id="b">Refresh</button><script>
          b.addEventListener('click', () => setTimeout(() => i.focus(), 1200));</script>`,
      );
      await inPanel(l.page).locator('#b').click();
      await focusIs(l.page, 'panel');
      await l.page.mouse.click(700, 500);
      await l.page.keyboard.type('y'.repeat(40), { delay: 60 });
      let inField = '';
      await until(async () => {
        inField = await inPanel(l.page).locator('#i').inputValue();
        return l.typed().length + inField.length === 40;
      }, 'every letter in one of the two');
      assert.ok(inField.length <= 1, inField);
      await l.page.keyboard.type('end');
      await until(() => l.typed().endsWith('yend'), 'the terminal has the keyboard');
    },
  );

  await t.test('a reconnect leaves the keyboard where it was', async (t) => {
    const w = await scripted(t, chromium, [panelView('a')], { a: FIELD });
    const { page } = w;
    const anew = async (lost: () => Promise<void> = () => Promise.resolve()): Promise<void> => {
      await page.evaluate(() => {
        document.querySelector('.panel-frame')?.setAttribute('id', 'old');
      });
      w.drop();
      await lost();
      await page.waitForSelector('.panel-frame:not(#old)', { timeout: PAGE_WAIT_MS });
      await inPanel(page).locator('#i').waitFor({ timeout: PAGE_WAIT_MS });
      await page.waitForTimeout(400); // the rule had its time to give it back
    };
    const keys = async (): Promise<string> =>
      (await inPanel(page).locator('#keys').textContent()) ?? '';
    await openFromList(page, 'a');
    await inPanel(page).locator('#i').click();
    await focusIs(page, 'panel');

    await anew();
    await focusIs(page, 'panel');
    await page.keyboard.type('abc');
    assert.equal(await keys(), 'a b c ');
    assert.equal(await page.getAttribute('#panel', 'tabindex'), null);
    await page.keyboard.press('Control+Shift+L'); // its keys are still the window's
    await focusIs(page, 'terminal');
    assert.deepEqual(w.of('input'), []);

    // In the terminal it stays in the terminal; a dialog keeps it too.
    await anew();
    assert.equal(await active(page), 'in #terminal');
    await inPanel(page).locator('#i').click();
    await focusIs(page, 'panel');
    await anew(async () => {
      await page.keyboard.press('Control+Shift+P');
      await page.waitForSelector('.switcher-panel');
    });
    await page.keyboard.type('x');
    assert.equal(await page.inputValue('.switcher-panel input'), 'x');
    await page.keyboard.press('Escape');

    // Refused at the new connection: the zone's holder has it.
    await inPanel(page).locator('#i').click();
    await focusIs(page, 'panel');
    w.pages['a'] = { error: 'panel.html is missing' };
    w.drop();
    await showsText(page, '.panel-note', /^panel\.html is missing/);
    await focusIs(page, 'terminal');
    assert.equal(await active(page), 'in #terminal');
    assert.equal(await page.getAttribute('#panel', 'tabindex'), null);
    assert.deepEqual(
      w.problems.filter((one) => !/WebSocket|ERR_/.test(one)),
      [],
    );
  });

  await t.test(
    'a slow answer after a reconnect does not cost the panel the keyboard',
    async (t) => {
      const w = await scripted(t, chromium, [panelView('a')], { a: FIELD });
      const { page } = w;
      await openFromList(page, 'a');
      await inPanel(page).locator('#i').click();
      await focusIs(page, 'panel');
      w.pages['a'] = null; // never answered
      w.drop();
      await page.waitForSelector('.panel-frame', { state: 'detached', timeout: PAGE_WAIT_MS });
      await page.waitForTimeout(500); // longer than the rule waits for a word
      await focusIs(page, 'panel');
      await page.keyboard.type('abc');
      await page.waitForTimeout(100);
      assert.deepEqual(w.of('input'), []);
    },
  );

  await t.test('a held key of the window’s acts once', async (t) => {
    const w = await scripted(t, chromium, [panelView('a')], { a: FIELD });
    await openFromList(w.page, 'a');
    await inPanel(w.page).locator('#i').click();
    await focusIs(w.page, 'panel');
    await w.page.keyboard.down('Control');
    await w.page.keyboard.down('Shift');
    for (let n = 0; n < 4; n++) await w.page.keyboard.down('KeyH'); // four would hide it again
    for (const key of ['KeyH', 'Shift', 'Control']) await w.page.keyboard.up(key);
    await w.page.waitForTimeout(200);
    assert.equal(await w.page.isVisible('#help'), true);
  });

  await t.test('a key counts only once the panel keeps the keyboard', async (t) => {
    const w = await scripted(t, chromium, [panelView('a')]);
    // A boot script of the test's own: it knows the secret, takes the keyboard and says a key at
    // once, before it says anything of the focus.
    await w.page.route('**/panel-frame', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<input id="i"><script>
          addEventListener('message', (e) => {
            if (e.data.type !== 'load') return;
            const { word } = e.data;
            i.focus();
            parent.postMessage({ type: 'key', word, key: 'N', code: 'KeyN', ctrlKey: true, shiftKey: true }, '*');
            setTimeout(() => parent.postMessage({ type: 'error', text: 'said' }, '*'), 50);
          });
          parent.postMessage({ type: 'boot' }, '*');</script>`,
      }),
    );
    await w.page.mouse.click(700, 500);
    await openFromList(w.page, 'a');
    await showsText(w.page, '.panel-note', /^said$/);
    assert.equal(await w.page.getAttribute('#right-zone', 'data-pane'), 'terminal');
  });

  await t.test('a click keeps the keyboard in the panel, whatever a list brings', async (t) => {
    const w = await scripted(t, chromium, [panelView('a')], { a: FIELD });
    const { page } = w;
    await openFromList(page, 'a');
    const field = inPanel(page).locator('#i');
    for (let n = 0; n < 5; n++) {
      await page.mouse.click(700, 500);
      await field.evaluate((one) => ((one as HTMLInputElement).value = '')); // no focus() of its own
      const box = await field.boundingBox();
      assert.ok(box !== null);
      await page.mouse.click(box.x + 20, box.y + 20);
      await page.keyboard.type('xy', { delay: 60 });
      assert.equal(await field.inputValue(), 'xy');
    }
    // The selected session gets another terminal by a list alone.
    const TERM_X = 'eeeeeeeeeeee';
    w.list({
      ...scriptedList(
        [{ id: S1, terminal: TERM_X, slot: 1 }],
        [{ id: TERM_X, slot: 1, sessionId: S1 }],
      ),
      panels: 1,
    });
    await page.waitForSelector(`#right-zone[data-pane-term="${TERM_X}"]`);
    await page.waitForTimeout(300);
    await page.keyboard.type('z');
    assert.equal(await field.inputValue(), 'xyz');
    assert.deepEqual(w.of('input'), []);
    assert.notEqual(TERM_X, TERM_A);

    // × gives it back to the terminal.
    await page.click('[aria-label="Close the panel"]');
    await focusIs(page, 'terminal');
    assert.equal(await active(page), 'in #terminal');
  });

  await t.test('a dialog over a panel keeps the keyboard in its field', async (t) => {
    const w = await scripted(t, chromium, [panelView('a')], {
      a: '<input id="i"><script>setInterval(() => { i.blur(); i.focus(); }, 300);</script>',
    });
    const { page } = w;
    await openFromList(page, 'a');
    await page.keyboard.press('Control+Shift+L');
    await focusIs(page, 'list');
    await page.keyboard.press('l');
    await page.waitForSelector('#editor input');
    await page.keyboard.type('a label of some length', { delay: 60 });
    const text = await page.inputValue('#editor input');
    assert.ok(text.length >= 22 - 4, text);
    assert.equal(
      await page.evaluate(() => document.activeElement?.closest('#editor') !== null),
      true,
    );
    // The window's keys say the dialog's line, from the page as ever.
    await page.keyboard.press('Control+Shift+B');
    assert.equal(await keyMessage(page), 'close the edit first (Esc)');
    assert.equal(await page.isVisible('#panel'), true);
  });

  await t.test('a forged key does nothing', async (t) => {
    const w = await scripted(t, chromium, [panelView('a')], {
      a: `<input id="i"><script>
        const key = { type: 'key', key: 'N', code: 'KeyN', ctrlKey: true, shiftKey: true };
        i.addEventListener('focus', () => {
          for (const word of [undefined, '', 'guess']) parent.postMessage({ ...key, word }, '*');
          i.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true }));
        });</script>`,
    });
    await openFromList(w.page, 'a');
    await inPanel(w.page).locator('#i').click();
    await focusIs(w.page, 'panel');
    await w.page.waitForTimeout(300);
    assert.equal(await w.page.getAttribute('#right-zone', 'data-pane'), 'terminal');
  });

  await t.test('> panel <name> in the switcher, by Enter and by a click', async (t) => {
    const l = await withPanels(t, chromium, { tests: { title: 'Tests' }, off: {} }, ['off']);
    const { page } = l;
    const ask = async (text: string): Promise<void> => {
      await page.keyboard.press('Control+Shift+P');
      await page.waitForSelector('.switcher-panel');
      await page.keyboard.type(text);
    };
    const line = page.locator('.switcher-offer[data-offer="panel"]');
    const only = (text: string): Promise<void> =>
      until(async () => (await line.allTextContents()).join() === text, `only ${text}`);
    await ask('> panel te');
    await only('Panel: Tests (tests)');
    assert.match((await page.textContent('.switcher-keys')) ?? '', /open or close the panel/);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.panel-frame', { timeout: PAGE_WAIT_MS });
    await ask('> panel te');
    await only('Panel: Tests (tests)');
    await line.click({ timeout: PAGE_WAIT_MS });
    await page.waitForSelector('#panel', { state: 'hidden', timeout: PAGE_WAIT_MS });
    await ask('> panel off');
    await only('Panel: off (off)');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.panels-row[data-marked][data-name="off"]');
    assert.equal(await page.isVisible('#panel'), false);
    assert.deepEqual(l.problems, []);
  });

  await t.test(
    'the open panel is opened again at the next start, unless it was closed',
    async (t) => {
      const l = await withPanels(t, chromium, {
        p: { html: FIELD, program: sh('exec cat >/dev/null') },
      });
      const { page } = l;
      const again = async (): Promise<void> => {
        await page.reload();
        await connection(page, 'open');
      };
      await openFromList(page, 'p');
      await again();
      await inPanel(page).locator('#i').waitFor({ timeout: PAGE_WAIT_MS });
      await page.waitForTimeout(1000);
      await again(); // 1 s after it was ready, inside the 5 s of its mark
      await inPanel(page).locator('#i').waitFor({ timeout: PAGE_WAIT_MS });

      // Two pages at once: each opens it.
      const second = await page.context().newPage();
      await Promise.all([page.reload(), second.goto(pageUrl(l.server.port))]);
      for (const one of [page, second]) {
        await inPanel(one).locator('#i').waitFor({ timeout: PAGE_WAIT_MS });
      }
      await second.close();

      await until(
        () => page.evaluate(() => localStorage.getItem('skydeck-panel-trying') === null),
        'the mark goes once it has settled',
      );
      await page.click('[aria-label="Close the panel"]');
      await again();
      await page.waitForSelector('#panels-button');
      await page.waitForTimeout(500);
      assert.equal(await page.isVisible('#panel'), false);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'the mark of an opening at the start: given up at a close and a refusal, and another window’s is left',
    async (t) => {
      const TRYING = 'skydeck-panel-trying';
      const world = (pages: Record<string, string | { error: string }>, other = '') =>
        scripted(t, chromium, [panelView('a')], pages, (page) =>
          page.addInitScript((other) => {
            if (self !== top) return;
            localStorage.setItem('skydeck-panel', 'a');
            if (other === '') return;
            void navigator.locks.request('skydeck-panel-other', () => new Promise(() => {}));
            const atMs = Date.now();
            localStorage.setItem(other, JSON.stringify({ name: 'b', window: 'other', atMs }));
          }, other),
        );
      const mark = (page: Page): Promise<string | null> =>
        page.evaluate((key) => localStorage.getItem(key), TRYING);

      const closed = await world({});
      await closed.page.waitForSelector('.panel-frame', { timeout: PAGE_WAIT_MS });
      assert.match((await mark(closed.page)) ?? '', /"name":"a"/);
      await closed.page.click('[aria-label="Close the panel"]');
      assert.equal(await mark(closed.page), null);

      const refused = await world({ a: { error: 'no page' } });
      await showsText(refused.page, '.panel-note', /^no page/);
      assert.equal(await mark(refused.page), null);

      const beside = await world({}, TRYING);
      await beside.page.waitForSelector('.panel-frame', { timeout: PAGE_WAIT_MS });
      assert.match((await mark(beside.page)) ?? '', /"window":"other"/);
    },
  );

  await t.test('a restart of the server opens it anew', async (t) => {
    const l = await withPanels(t, chromium, { p: { html: FIELD } });
    await openFromList(l.page, 'p');
    await l.page.evaluate(() => document.querySelector('.panel-frame')?.setAttribute('id', 'old'));
    await l.server.stop('the test');
    await l.d.start({ port: l.server.port });
    await l.page.waitForSelector('.panel-frame:not(#old)', { timeout: 40_000 });
    await inPanel(l.page).locator('#i').waitFor({ timeout: PAGE_WAIT_MS });
  });

  await t.test(
    'a panel that stalls the window at its start is not opened the next time',
    async (t) => {
      const l = await launched(t, chromium, {
        server(d) {
          writePanel(d.deck.places.panelsDir, 'p', { html: '<p id="fine">fine</p>' });
          turnedOn(d, 'p');
          return {};
        },
      });
      const context = await newContext(chromium);
      t.after(() => context.close());
      const start = async (stalls = false): Promise<Page> => {
        const page = await context.newPage();
        const client = controlClient(l.d.platform.net, l.d.files.serverSock);
        const { token } = await client.token(30);
        await page.goto(pageUrl(l.server.port, token), { waitUntil: 'commit' });
        if (!stalls) await connection(page, 'open');
        return page;
      };
      const first = await start();
      await openFromList(first, 'p');
      await first.close();
      writePanel(l.d.deck.places.panelsDir, 'p', { html: '<script>for (;;);</script>' });

      const stalled = await start(true);
      // Its mark is written before the frame is there; then the page answers nothing any more.
      const trying = await first.context().newPage();
      await trying.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
      await trying.goto(pageUrl(l.server.port));
      await until(
        () => trying.evaluate(() => localStorage.getItem('skydeck-panel-trying') !== null),
        'the mark of the opening',
      );
      await trying.close();
      await new Promise((resolve) => setTimeout(resolve, 500));
      await stalled.close({ runBeforeUnload: false });

      const next = await start();
      await until(
        async () =>
          (await keyMessage(next)) ===
          'the panel "p" did not finish opening last time; open it from Panels',
        'the page says so',
      );
      assert.equal(await next.isVisible('#panel'), false);
      await next.close();
      writePanel(l.d.deck.places.panelsDir, 'p', { html: '<p id="fine">fine</p>' });
      const after = await start();
      await inPanel(after).locator('#fine').waitFor({ timeout: PAGE_WAIT_MS });
    },
  );
});
