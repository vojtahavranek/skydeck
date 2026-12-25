// The panels in the window (S2 7.12, 12.6, 15.6; web/panels.js): the list under `Panels` and what
// it says before a program runs, the one open panel, what a panel's page may ask of the window, and
// its width. On a scripted server where the drawing is meant, on a real one with real programs else.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Page } from 'playwright';

import { PIDS, programPids, sh, writePanel } from '../test/helpers/panels.ts';
import { S1, S2 } from '../test/helpers/platform.ts';
import { browser, newPage } from './helpers/browser.ts';
import { MARKUP, sink, trying, WAYS_OUT } from './helpers/hostile-panel.ts';
import {
  inPanel,
  openFromList,
  panelFrameOf,
  panelView,
  scripted,
  TAKERS,
  untilNote,
  withPanels,
} from './helpers/panels.ts';
import {
  active,
  clickRow,
  connection,
  editWorld,
  logOf,
  PAGE_WAIT_MS,
  scriptedList,
  TERM_A,
} from './helpers/shell.ts';
import { resumeHere, until } from './helpers/terminal.ts';

/** Shows the session's title and each line of the program as text; `Say` sends a message. */
const SHOW = `<h1 id="who"></h1><pre id="data"></pre><button id="say">Say</button>
  <script>
    skydeck.on('session', (s) => { who.textContent = s === null ? 'none' : s.id; });
    skydeck.on('data', (d) => { data.append(JSON.stringify(d) + '\\n'); });
    say.addEventListener('click', () => skydeck.send({ say: 'hi' }));
  </script>`;
/** Says each line it reads. */
const ECHO = `${PIDS} while IFS= read -r line; do printf '%s\\n' "$line"; done`;

const columns = (page: Page): Promise<number[]> =>
  page.evaluate(() =>
    getComputedStyle(document.querySelector('.main') as HTMLElement)
      .gridTemplateColumns.split(' ')
      .map(parseFloat),
  );
const reopened = async (page: Page, press: () => Promise<void>): Promise<void> => {
  await page.evaluate(() => {
    document.querySelector('.panel-frame')?.setAttribute('data-old', '');
  });
  await press();
  await page.waitForSelector('.panel-frame:not([data-old])', { timeout: PAGE_WAIT_MS });
};
const closed = async (page: Page): Promise<boolean> =>
  (await logOf(page)).some((entry) => entry.e === 'close');

test('panels in the window', async (t) => {
  const chromium = await browser(t);

  await t.test('without a panel nothing of them shows', async (t) => {
    const look = async (more: Record<string, unknown>) => {
      const page = await newPage(t, chromium);
      await page.setViewportSize({ width: 1400, height: 800 });
      await editWorld(t, page, {
        ...scriptedList(
          [{ id: S1, terminal: TERM_A, slot: 1 }],
          [{ id: TERM_A, slot: 1, sessionId: S1 }],
        ),
        ...more,
      });
      await page.waitForSelector(`#list [data-id="${S1}"]`);
      return page.evaluate(() => ({
        bar: [...document.querySelectorAll('.titlebar > *')]
          .filter((one) => one.checkVisibility())
          .map((one) => one.id || one.className),
        text: document.body.innerText,
        main: getComputedStyle(document.querySelector('.main') as HTMLElement).gridTemplateColumns,
        shown: [...document.querySelectorAll('.main > *')]
          .filter((one) => one.checkVisibility())
          .map((one) => one.id),
      }));
    };
    const without = await look({});
    assert.deepEqual(without, await look({ panels: 0 }));
    assert.deepEqual(without.bar, ['logo', 'counts', 'spacer', 'switch-button', 'settings-button']);
    assert.equal(without.main, '400px 1000px');
    assert.deepEqual(without.shown, ['list-zone', 'right-zone', 'list-handle']);
    assert.doesNotMatch(without.text, /panel/i);
  });

  await t.test(
    'the list says what a panel runs before it is turned on; then it shows live data and follows the session',
    async (t) => {
      const l = await withPanels(
        t,
        chromium,
        {
          echo: { title: 'An <b>echo</b>', program: sh(ECHO), html: SHOW },
          other: { title: 'Other', html: '<p>other</p>' },
        },
        ['echo'],
      );
      const { page, d } = l;
      await resumeHere(page, S1);
      await page.click('#panels-button');
      const row = page.locator('.panels-row[data-name="echo"]');
      const text = (await row.innerText()).replace(/\s+/g, ' ');
      assert.ok(text.startsWith('An <b>echo</b> echo new · off Runs /bin/sh -c '), text);
      assert.ok(text.includes(`In ${l.folder('echo')} From this folder; skydeck did not`), text);
      assert.ok(text.endsWith('It runs with your rights. Turn on and open'), text);
      assert.deepEqual(d.platform.files.list(l.folder('echo')), ['panel.html', 'panel.json']);

      await row.locator('.panels-on').click();
      const panel = inPanel(page);
      await panel.locator('#who', { hasText: S1 }).waitFor({ timeout: PAGE_WAIT_MS });
      const program = await programPids(t, l.folder('echo'));
      await panel.locator('#data', { hasText: S1 }).waitFor({ timeout: PAGE_WAIT_MS });
      assert.equal(await page.textContent('.panel-title'), 'An <b>echo</b>');
      assert.equal(await page.isVisible('.panels-list'), false);

      await panel.locator('#say').click();
      const said = '{"type":"message","message":{"say":"hi"}}';
      await panel.locator('#data', { hasText: said }).waitFor({ timeout: PAGE_WAIT_MS });

      d.resumable(S2, join(d.s.home, 'elsewhere'));
      await page.click('#panels-button');
      const again = page.locator('.panels-row[data-name="echo"] .panels-state');
      await until(async () => (await again.textContent()) === 'open', 'the panel is said open');
      await page.keyboard.press('Escape');
      await clickRow(page, S2);
      await panel.locator('#who', { hasText: S2 }).waitFor({ timeout: PAGE_WAIT_MS });

      // Another panel takes its place, and its program ends.
      await openFromList(page, 'other');
      await panel.locator('p', { hasText: 'other' }).waitFor({ timeout: PAGE_WAIT_MS });
      await until(() => program.alive() === 0, 'the first panel’s program ended');
      assert.equal(await page.locator('.panel-frame').count(), 1);
      await page.click('[aria-label="Close the panel"]');
      assert.equal(await page.isVisible('#panel'), false);
      assert.equal((await columns(page)).length, 2);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test('Reload takes the changed files; Turn off ends it', async (t) => {
    const l = await withPanels(t, chromium, {
      p: { program: ['./run.sh'], html: SHOW },
    });
    const { page } = l;
    const script = join(l.folder('p'), 'run.sh');
    const say = (n: number): void =>
      writeFileSync(script, `#!/bin/sh\n${PIDS} echo '{"n":${n}}'; exec cat >/dev/null\n`, {
        mode: 0o755,
      });
    say(1);
    await openFromList(page, 'p');
    await inPanel(page).locator('#data', { hasText: '{"n":1}' }).waitFor();
    const first = await programPids(t, l.folder('p'));
    say(2);
    writeFileSync(join(l.folder('p'), 'panel.html'), `${SHOW}<p id="new">new</p>`);
    writeFileSync(
      join(l.folder('p'), 'panel.json'),
      JSON.stringify({ title: 'New title', program: ['./run.sh'] }),
    );
    assert.equal(await page.textContent('.panel-title'), 'p');

    await reopened(page, () => page.click('.panel-head >> text=Reload'));

    await inPanel(page).locator('#data', { hasText: '{"n":2}' }).waitFor();
    await inPanel(page).locator('#new').waitFor();
    const titles = await page.evaluate(() => [
      document.querySelector('.panel-title')?.textContent,
      document.querySelector('.panel-title')?.getAttribute('title'),
      document.querySelector('#panel')?.getAttribute('aria-label'),
      document.querySelector('.panel-frame')?.getAttribute('title'),
    ]);
    assert.deepEqual(titles, Array(4).fill('New title'));
    assert.equal(await page.getAttribute('.panel-frame', 'tabindex'), '-1');
    assert.equal(await inPanel(page).locator('#data', { hasText: '{"n":1}' }).count(), 0);
    const second = await programPids(t, l.folder('p'), 2);
    await until(() => first.alive() === 0, 'the first run ended');

    await page.click('#panels-button');
    await page.click('.panels-row >> text=Turn off');
    await untilNote(page, /^it was turned off/);
    await until(() => second.alive() === 0, 'the second run ended');
  });

  await t.test(
    'an end, a missing program, bad JSON and a long line are said, and skydeck goes on',
    async (t) => {
      const l = await withPanels(t, chromium, {
        ends: { program: sh("echo '{}'; echo one >&2; echo two >&2; exit 4"), html: SHOW },
        missing: { program: ['no-such-program'], html: SHOW },
        text: { program: sh('echo plain words; exec cat >/dev/null'), html: SHOW },
        long: {
          program: [
            'python3',
            '-c',
            'import sys; print("x" * 300000, flush=True); sys.stdin.read()',
          ],
        },
      });
      const { page } = l;
      await openFromList(page, 'ends');
      const end = await untilNote(page, /status 4/);
      assert.equal(end, 'the program ended (status 4)one\ntwoStart again');
      await inPanel(page).locator('#data', { hasText: '{}' }).waitFor();
      await reopened(page, () => page.click('text=Start again'));
      await untilNote(page, /status 4/);

      await openFromList(page, 'missing');
      await untilNote(page, /^the program "no-such-program" was not found; .*Start again$/);
      await openFromList(page, 'text');
      await untilNote(page, /^a line that is not JSON was left out: plain words$/);
      await openFromList(page, 'long');
      await untilNote(page, /^a line longer than 256 KB was left out$/);
      assert.equal(await closed(page), false);
      await connection(page, 'open');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test('Start again after the program changed opens the list at the panel', async (t) => {
    const l = await withPanels(t, chromium, {
      a: {},
      p: { program: sh('exec cat >/dev/null'), html: SHOW },
    });
    const { page, d } = l;
    await openFromList(page, 'p');
    writePanel(d.deck.places.panelsDir, 'p', { program: sh('exec sleep 60') });
    await untilNote(page, /^it was changed or updated; turn it on again/);

    await page.click('text=Start again');

    const row = page.locator('.panels-row[data-marked]');
    await row.waitFor({ timeout: PAGE_WAIT_MS });
    assert.match((await row.innerText()).replace(/\s+/g, ' '), /^p p off: it changed Runs .*sleep/);
    assert.equal(await page.isVisible('#panel'), false);
  });

  await t.test(
    'a program that changed under the click is not turned on; the list says so',
    async (t) => {
      const l = await withPanels(t, chromium, { p: { program: sh('exec sleep 61') } }, ['p']);
      const { page, d } = l;
      await page.click('#panels-button');
      const row = page.locator('.panels-row[data-name="p"]');
      await until(async () => /sleep 61/.test(await row.innerText()), 'the program is shown');
      writePanel(d.deck.places.panelsDir, 'p', { program: sh('exec sleep 62') });

      await row.locator('.panels-on').click();

      await until(async () => /sleep 62/.test(await row.innerText()), 'the new program is shown');
      assert.equal(
        await page.textContent('.panels-list > .panels-problem'),
        'this panel changed since it was shown; look again',
      );
      assert.equal(await page.isVisible('#panel'), false);
      await row.locator('.panels-on').click();
      await page.waitForSelector('.panel-frame', { timeout: PAGE_WAIT_MS });
    },
  );

  await t.test('no drag of the page’s own ends at the frame', async (t) => {
    const w = await scripted(t, chromium, [panelView('a')]);
    const { page } = w;
    w.list({
      ...scriptedList(
        [
          { id: S1, terminal: TERM_A, slot: 1 },
          { id: S2, terminal: null, slot: null },
        ],
        [{ id: TERM_A, slot: 1, sessionId: S1 }],
        null,
        [{ id: 'cccccccccccc', of: TERM_A }],
      ),
      panels: 1,
    });
    await openFromList(page, 'a');
    await page.mouse.click(700, 500);
    await page.keyboard.press('Control+Shift+S');
    await page.waitForSelector('#shell-bar:not([hidden])', { timeout: PAGE_WAIT_MS });
    const events = (): Promise<string> =>
      page.locator('.panel-frame').evaluate((one) => getComputedStyle(one).pointerEvents);
    for (const from of ['#list-handle', '#shell-bar', `#list [data-id="${S1}"]`]) {
      assert.equal(await events(), 'auto', from);
      const box = await page.locator(from).boundingBox();
      assert.ok(box !== null, from);
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 10, y + 10, { steps: 3 });
      assert.equal(await events(), 'none', from);
      await page.mouse.move(x, y);
      await page.mouse.up();
    }
    assert.equal(await events(), 'auto');
  });

  await t.test('the width: dragged over the frame, kept, and given back', async (t) => {
    const l = await withPanels(t, chromium, { p: { html: SHOW } });
    const { page } = l;
    await resumeHere(page, S1);
    const sized = (): number =>
      l.server.hub.list().find((term) => term.expectedSessionId === S1)?.cols ?? 0;
    const wide = sized();
    await openFromList(page, 'p');
    assert.deepEqual(await columns(page), [400, 594, 6, 400]);
    await until(() => sized() < wide, 'the terminal is narrower');
    const narrow = sized();

    const drag = async (to: number): Promise<void> => {
      const bar = await page.locator('#panel-bar').boundingBox();
      assert.ok(bar !== null);
      await page.mouse.move(bar.x + 3, 400);
      await page.mouse.down();
      for (const share of [0.3, 0.6, 1]) await page.mouse.move(bar.x + 3 + to * share, 400);
      const frame = page.locator('.panel-frame');
      assert.equal(await frame.evaluate((one) => getComputedStyle(one).pointerEvents), 'none');
      await page.mouse.up();
    };
    await drag(100); // over the frame
    assert.deepEqual(await columns(page), [400, 694, 6, 300]);
    await until(() => sized() > narrow, 'the terminal follows');
    await drag(-900);
    assert.deepEqual(await columns(page), [400, 320, 6, 674], 'the right side keeps its room');
    await drag(100);
    assert.deepEqual(await columns(page), [400, 420, 6, 574]);

    await page.reload();
    await connection(page, 'open');
    if (!(await page.isVisible('#panel'))) await openFromList(page, 'p');
    assert.deepEqual(await columns(page), [400, 420, 6, 574]);
    await page.dblclick('#panel-bar');
    assert.deepEqual(await columns(page), [400, 594, 6, 400]);
    await page.setViewportSize({ width: 800, height: 600 });
    assert.deepEqual(await columns(page), [400, 154, 6, 240], 'a narrow window');
    await page.setViewportSize({ width: 1400, height: 800 });
    await page.click('[aria-label="Close the panel"]');
    await until(() => sized() === wide, 'the terminal has its width again');
    assert.deepEqual(l.problems, []);
  });

  await t.test('a problem is said in place of the button, a refusal in the panel', async (t) => {
    const w = await scripted(
      t,
      chromium,
      [
        panelView('a', { state: 'new', problem: 'panel.json is not JSON' }),
        panelView('b'),
        panelView('c'),
      ],
      { b: { error: 'panel.html is not UTF-8' } },
    );
    await openFromList(w.page, 'c');
    await w.page.click('#panels-button');
    const row = w.page.locator('.panels-row[data-name="a"]');
    assert.match(await row.innerText(), /panel\.json is not JSON$/);
    assert.equal(await row.locator('button').count(), 0);
    await w.page.click('.panels-row[data-name="b"] .panels-line');
    await untilNote(w.page, /^panel\.html is not UTF-8Start again$/);
    assert.equal(await w.page.locator('.panel-frame').count(), 0);

    // The last folder goes: the button with it, and its list.
    await w.page.click('#panels-button');
    w.views.length = 0;
    w.relist();
    await w.page.waitForSelector('#panels-button', { state: 'hidden', timeout: PAGE_WAIT_MS });
    assert.equal(await w.page.isVisible('.panels-list'), false);
  });

  await t.test('Esc, a click elsewhere and a click into a panel close the list', async (t) => {
    const w = await scripted(t, chromium, [panelView('a')]);
    const { page } = w;
    await openFromList(page, 'a');
    const shown = (): Promise<boolean> => page.isVisible('.panels-list');
    for (const away of [
      () => page.keyboard.press('Escape'),
      () => page.mouse.click(700, 500),
      () => page.click('#panels-button'),
      () => inPanel(page).locator('p').click(),
    ]) {
      await page.click('#panels-button');
      assert.equal(await shown(), true);
      // Esc is for the button's own keyboard; a mouse click gave it none.
      await page.focus('#panels-button');
      await away();
      await until(async () => !(await shown()), 'the list is closed');
    }
  });

  await t.test(
    'a message the server would refuse stays in the page, and the connection open',
    async (t) => {
      const w = await scripted(t, chromium, [panelView('a')], {
        a: `<script>
          const LIMIT = 16384;
          const text = (bytes) => 'é'.repeat((bytes - 2) / 2);
          const cycle = {}; cycle.self = cycle;
          const steps = {
            most: () => skydeck.send(text(LIMIT)),
            over: () => skydeck.send(text(LIMIT) + 'x'),
            undefined: () => skydeck.send(undefined),
            bigint: () => skydeck.send(1n),
            cycle: () => skydeck.send(cycle),
            http: () => skydeck.open('http://example.com/'),
            far: () => skydeck.open('https://example.com/' + 'a'.repeat(2048 - 20 + 1)),
            many: () => { for (let n = 0; n < 60; n++) skydeck.send(n); },
            odd: () => { for (const m of [null, 5, 'x', {}, { type: 'key' }, { type: 'load' }, { type: 'got' }]) parent.postMessage(m, '*'); },
            error: () => { throw new Error('mine'); },
            last: () => skydeck.send('last'),
          };
          skydeck.on('data', (name) => steps[name]());
        </script>`,
      });
      await openFromList(w.page, 'a');
      const left: Record<string, RegExp> = {
        over: /longer than 16 KB/,
        undefined: /not JSON/,
        bigint: /not JSON/,
        cycle: /not JSON/,
        http: /not a plain https address/,
        far: /longer than 2048 characters/,
        error: /^Uncaught Error: mine$/,
        many: /more than 50 messages in a second/,
      };
      w.tell({ session: null, lines: ['"most"', '"odd"'] });
      await until(() => w.of('panel-in').length === 1, 'the longest one arrives');
      const longest = w.of('panel-in')[0]?.['line'] as string;
      assert.equal(Buffer.byteLength(longest), 16_384);
      for (const [step, note] of Object.entries(left)) {
        w.tell({ lines: [JSON.stringify(step)] });
        await untilNote(w.page, note);
        w.tell({ note: 'between' });
        await untilNote(w.page, /^between$/);
      }
      await w.page.waitForTimeout(1000);
      const before = w.of('panel-in').length;
      assert.ok(before <= 51, String(before));
      w.tell({ lines: ['"last"'] });
      await until(() => w.of('panel-in').length === before + 1, 'the next one arrives');
      assert.equal(w.of('panel-in').at(-1)?.['line'], '"last"');
      assert.equal(w.of('panel-got').length, 2 + Object.keys(left).length);
      assert.equal(await closed(w.page), false);
      // Nor does the page listen to another window than the frame, itself included.
      await w.page.evaluate(() => postMessage({ type: 'open', url: 'https://example.com/' }, '*'));
      await w.page.waitForTimeout(100);
      assert.equal(await w.page.isVisible('.panel-offer'), false);
      assert.deepEqual(
        w.problems.filter((one) => !one.includes('mine')),
        [],
      );
    },
  );

  await t.test(
    'lines wait for the panel’s scripts; how it ended stays over later notes; colours follow',
    async (t) => {
      const w = await scripted(t, chromium, [panelView('a')], {
        a: `${SHOW}<style>h1 { color: light-dark(rgb(1, 1, 1), rgb(2, 2, 2)) }</style>`,
      });
      const { page } = w;
      await page.emulateMedia({ colorScheme: 'light' });
      await page.route('**/panel-frame', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        await route.continue();
      });
      await openFromList(page, 'a');
      w.tell({ session: null, lines: ['1'] });
      w.tell({ lines: ['2'], ended: { text: 'the program ended (status 0)', lines: [] } });
      w.tell({ note: 'later' });
      await inPanel(page).locator('#data', { hasText: '1\n2' }).waitFor({ timeout: PAGE_WAIT_MS });
      await until(() => w.of('panel-got').length === 2, 'each message is answered');
      assert.equal(await page.textContent('.panel-note-text'), 'the program ended (status 0)');
      const colour = (): Promise<string> =>
        inPanel(page)
          .locator('h1')
          .evaluate((one) => getComputedStyle(one).color);
      assert.equal(await colour(), 'rgb(1, 1, 1)');
      await page.emulateMedia({ colorScheme: 'dark' });
      await until(async () => (await colour()) === 'rgb(2, 2, 2)', 'the panel is dark');

      // A message of an opening that is over is not this one's.
      w.send({ t: 'panel', run: w.run() - 1, note: 'old', ended: { text: 'old', lines: [] } });
      w.tell({ lines: ['3'] });
      await inPanel(page).locator('#data', { hasText: '3' }).waitFor();
      assert.equal(await page.textContent('.panel-note-text'), 'the program ended (status 0)');
    },
  );

  await t.test(
    'a lost connection: the panel stays, and the next connection opens it anew',
    async (t) => {
      const w = await scripted(t, chromium, [panelView('a')], { a: SHOW });
      await openFromList(w.page, 'a');
      w.tell({ session: null, lines: ['1'] });
      await inPanel(w.page).locator('#data', { hasText: '1' }).waitFor();
      await reopened(w.page, async () => {
        w.drop();
        await untilNote(w.page, /^not connected$/);
        assert.equal(await inPanel(w.page).locator('#data').textContent(), '1\n');
      });
      assert.deepEqual(w.asked, ['panel-open a', 'panel-open a']);
      assert.equal(await w.page.isVisible('.panel-note'), false);

      // Reload without a connection, and a connection lost before the answer: both are said.
      w.pages['a'] = null;
      const waits = async (): Promise<void> => {
        await untilNote(w.page, /^not connected$/);
        assert.equal(await w.page.locator('text=Start again').count(), 0);
        await until(() => w.page.isHidden('.panel-note'), 'the next connection');
      };
      w.drop();
      await untilNote(w.page, /^not connected$/);
      await w.page.click('.panel-head >> text=Reload');
      assert.equal(await w.page.textContent('.panel-note'), 'not connected');
      await waits();
      w.drop();
      await waits();
    },
  );

  await t.test('a panel that loads its frame again, or says so, is given nothing', async (t) => {
    for (const again of ["parent.postMessage({ type: 'boot' }, '*')", 'location.reload()']) {
      const w = await scripted(
        t,
        chromium,
        [panelView('a')],
        {
          a: `<p id="p">first</p><script>
            addEventListener('message', (e) => { if (e.data.type === 'load') p.textContent = 'KNOWN'; });
            setTimeout(() => ${again}, 300);</script>`,
        },
        (page) =>
          page.addInitScript(() => {
            if (self === top) return;
            const loads: unknown[] = [];
            Reflect.set(globalThis, 'loads', loads);
            addEventListener('message', (event) => {
              if ((event.data as { type?: unknown }).type === 'load') loads.push(1);
            });
          }),
      );
      await openFromList(w.page, 'a');
      await untilNote(w.page, /^the panel reloaded its page; press Reload$/);
      await w.page.waitForTimeout(300);
      const frame = await panelFrameOf(w.page);
      const loads = await frame.evaluate(() => (Reflect.get(globalThis, 'loads') as []).length);
      assert.equal(loads, again.startsWith('location') ? 0 : 1, again);
      assert.equal(await frame.locator('text=KNOWN').count(), 0);
    }
  });

  await t.test('a link is offered, and only a click on Open opens it', async (t) => {
    const long = `https://example.com/${'long/'.repeat(30)}end`;
    const w = await scripted(t, chromium, [panelView('a')], {
      a: `<script>skydeck.on('data', (url) => skydeck.open(url));</script>`,
    });
    const { page } = w;
    await page.mouse.click(700, 500); // the terminal
    await openFromList(page, 'a');
    const links = (): string[] => w.asked.filter((one) => one.startsWith('open-link'));
    const shows = (href: string): Promise<void> =>
      until(async () => (await page.getAttribute('.panel-address', 'title')) === href, href);

    w.tell({ session: null, lines: [JSON.stringify(long)] });
    await shows(long);
    assert.match((await page.textContent('.panel-address')) ?? '', /^https:.*….*end$/);
    // At once: the address has just changed under the pointer.
    await page.evaluate(() => (document.querySelector('.panel-open-link') as HTMLElement).click());
    await page.locator('.panel-open-link').click({ force: true });
    assert.deepEqual(links(), []);
    await page.waitForTimeout(600);
    await page.evaluate(() => (document.querySelector('.panel-open-link') as HTMLElement).click());
    assert.deepEqual(links(), [], 'a click the user did not make');
    assert.equal(await active(page), 'in #terminal');
    await page.click('.panel-open-link');
    await until(() => links().length === 1, 'the link is opened');
    assert.deepEqual(links(), [`open-link ${long}`]);
    assert.equal(await page.isVisible('.panel-offer'), false);
    assert.equal(await active(page), 'in #terminal', 'the keyboard stays where it was');

    // The newest replaces the shown one, once that had its second; a swap just before a click.
    await page.waitForTimeout(1000);
    w.tell({
      lines: ['"https://one.example/"', '"https://two.example/"', '"https://three.example/"'],
    });
    await shows('https://one.example/');
    const shownAt = performance.now();
    await shows('https://three.example/');
    assert.ok(performance.now() - shownAt > 700, 'not at once');
    await page.locator('.panel-open-link').click({ force: true });
    await page.waitForTimeout(200);
    assert.equal(links().length, 1);
    await page.click('[aria-label="Do not open the link"]');
    assert.equal(await page.isVisible('.panel-offer'), false);
  });

  await t.test('no panel opens a link while the user types in the terminal', async (t) => {
    for (const name of ['timer', 'muted', 'poisoned', 'reopen']) {
      const w = await scripted(t, chromium, [panelView('a')], { a: TAKERS[name] ?? '' });
      await openFromList(w.page, 'a');
      await w.page.mouse.click(700, 500);
      await w.page.keyboard.type('x'.repeat(40), { delay: 60 });
      assert.deepEqual(w.asked, ['panel-open a'], name);
      assert.equal(await closed(w.page), false, name);
    }
  });

  await t.test('no way out of the frame through skydeck’s own host of it', async (t) => {
    const ways: [string, string, Awaited<ReturnType<typeof sink>>][] = [];
    for (const [name, code] of Object.entries(WAYS_OUT)) {
      const to = await sink(t);
      ways.push([name, trying(code(to.http, to.ice)), to]);
    }
    const plain = await sink(t);
    ways.push(['markup alone', MARKUP(plain.http, plain.ice), plain]);
    const webrtc = await browser(t, { webrtc: true });
    await Promise.all(
      Array.from({ length: 6 }, async (_, lane) => {
        const w = await scripted(t, webrtc, [panelView('a')]);
        const { page } = w;
        await page.context().grantPermissions(['local-network-access']);
        await page.evaluate(() => {
          addEventListener('message', (event) => {
            if ((event.data as { type?: unknown })?.type !== 'report') return;
            document.body.dataset['reports'] = `${document.body.dataset['reports'] ?? ''}x`;
          });
        });
        for (let n = lane; n < ways.length; n += 6) {
          const [name, html, to] = ways[n] as (typeof ways)[number];
          w.pages['a'] = html;
          await page.evaluate(() => delete document.body.dataset['reports']);
          if (await page.isVisible('#panel')) await page.click('.panel-head >> text=Reload');
          else await openFromList(page, 'a');
          await page.waitForSelector('body[data-reports]', { timeout: PAGE_WAIT_MS });
          await page.waitForTimeout(1200);
          assert.deepEqual(to.reached(), { http: [], tcp: 0, udp: 0 }, name);
        }
        assert.equal(page.context().pages().length, 1, 'no window opened');
        assert.equal(await closed(page), false);
        assert.ok(
          w.asked.every((one) => one.startsWith('panel-open')),
          w.asked.join(),
        );
      }),
    );
  });
});
