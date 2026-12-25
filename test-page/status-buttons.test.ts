// The title bar's status buttons (web/buttons.js, src/window/buttons.ts): a configured program's
// state as a button before Switch, its panel with lines and an action (kept across polls), and the
// text the action tells as a toast: once with a small sh script in a temporary folder, then with a
// scripted server, whose buttons are what the test says.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Browser, Page } from 'playwright';

import type { ButtonView } from '../src/window/protocol.ts';
import { S1 } from '../test/helpers/platform.ts';
import { browser, newPage } from './helpers/browser.ts';
import {
  active,
  connection,
  PAGE_WAIT_MS,
  editWorld,
  launched,
  scriptedList,
  showsText,
  TERM_A,
  toZone,
} from './helpers/shell.ts';
import { promptOf, resumeHere, untilScreen } from './helpers/terminal.ts';

const SCRIPT = `#!/bin/sh
if [ "$1" = action ]; then echo '{"notify":"All tunnels are up"}'; exit 0; fi
echo '{"label":"Tunnels 1/2","color":"yellow","lines":[{"text":"staging","color":"green","note":"up"},{"text":"production","color":"red","note":"down"}],"actions":[{"id":"retunnel","label":"Retunnel"}]}'
`;

/** Keeps every line the toast showed, the same one shown twice as two. */
const TOASTS = `(() => {
  window.__toasts = [];
  new MutationObserver((records) => {
    for (const { target } of records) {
      if (target.className === 'toast-text') window.__toasts.push(target.textContent);
    }
  }).observe(document, { childList: true, subtree: true });
})()`;

const button = (more: Partial<ButtonView> = {}): ButtonView => ({
  name: 'Tunnels',
  label: 'Up',
  colour: 'green',
  lines: [{ text: 'staging', colour: 'red', note: null }],
  actions: [
    { id: 'one', label: 'One' },
    { id: 'two', label: 'Two' },
  ],
  busy: null,
  notices: [],
  ...more,
});

/** A page with a terminal on a scripted server that answers each ask with `views`. */
async function buttonsWorld(t: TestContext, chromium: Browser, views: ButtonView[]) {
  const page = await newPage(t, chromium);
  await page.addInitScript(TOASTS);
  await page.setViewportSize({ width: 1280, height: 800 });
  const list = (count: number, title = 'a session') => ({
    ...scriptedList(
      [{ id: S1, terminal: TERM_A, slot: 1, title }],
      [{ id: TERM_A, slot: 1, sessionId: S1 }],
    ),
    statusButtons: count,
  });
  const b = {
    page,
    views,
    list,
    serverId: 'aaaaaaaaaaaaaaaa',
    /** Every act the buttons sent: `ask`, or `<index> <action>`. */
    sent: [] as string[],
    /** While true an ask is kept in `held`, not answered. */
    hold: false,
    held: [] as Record<string, unknown>[],
    /** What an action does: nothing, or a refusal's words. */
    onAction: (): string | null => null,
    asks: () => b.sent.filter((one) => one === 'ask').length,
    actions: () => b.sent.filter((one) => one !== 'ask'),
    /** Two more asks came: the page has drawn the answer to the first of them. */
    async asked() {
      const enough = b.asks() + 2;
      await waitFor(() => b.asks() >= enough, 'two more asks');
    },
    toasts: () => page.evaluate(() => (window as unknown as { __toasts: string[] }).__toasts),
  };
  const w = await editWorld(t, page, list(views.length), { serverId: () => b.serverId });
  let done = 0;
  const pump = setInterval(() => {
    const acts = w.acts();
    for (; done < acts.length; done += 1) {
      const act = acts[done] as Record<string, unknown>;
      if (act['kind'] === 'buttons') {
        b.sent.push('ask');
        if (b.hold) b.held.push(act);
        else w.answer(act, { ok: true, buttons: b.views });
      } else if (act['kind'] === 'button-action') {
        b.sent.push(`${String(act['index'])} ${String(act['action'])}`);
        const error = b.onAction();
        w.answer(act, error === null ? { ok: true } : { ok: false, error });
      }
    }
  }, 10);
  t.after(() => clearInterval(pump));
  await page.waitForSelector('.status-button', { timeout: PAGE_WAIT_MS });
  return { ...w, b };
}

async function waitFor(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = performance.now() + PAGE_WAIT_MS;
  while (!(await check())) {
    assert.ok(performance.now() < deadline, what);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The label of the status button or action that has the keyboard; '' for anything else. */
const focused = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const element = document.activeElement;
    return element?.matches('.status-button, .status-action') === true
      ? (element.textContent ?? '')
      : '';
  });
const panelShown = (page: Page): Promise<boolean> => page.isVisible('.status-panel');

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

  await t.test(
    'a Ctrl+click on a link in the terminal opens it and closes the panel, also under the program’s mouse reporting',
    async (t) => {
      const l = await launched(t, chromium, {
        config: { buttons: [{ name: 'Tunnels', command: [script], every: 5 }] },
      });
      const { page, d } = l;
      d.resumable(S1);
      await resumeHere(page, S1);
      await untilScreen(page, promptOf(S1));
      for (const line of ['/mouse', '/red https://example.com/panel']) {
        await page.keyboard.type(line);
        await page.keyboard.press('Enter');
      }
      await untilScreen(page, /^https:\/\/example\.com\/panel$/m);
      await showsText(page, '.status-button', /^Tunnels 1\/2$/);
      await page.click('.status-button');
      await showsText(page, '.status-panel', /staging/);
      const link = page
        .locator('#terminal .tv-term:not([hidden]) .xterm-rows > div', {
          hasText: /^https:\/\/example\.com\/panel\s*$/,
        })
        .last();
      const box = await link.boundingBox();
      assert.ok(box !== null, 'the link is on the screen');
      await page.mouse.move(box.x + 60, box.y + box.height / 2);
      await page.waitForSelector('#terminal .xterm-screen.xterm-cursor-pointer', {
        timeout: PAGE_WAIT_MS,
      });
      assert.equal(await panelShown(page), true, 'open until the press');
      await page.keyboard.down('Control');
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up('Control');
      await waitFor(
        () => d.edgeCalls().some((args) => args.includes('https://example.com/panel')),
        'the link opened',
      );
      assert.equal(await panelShown(page), false, 'the panel is closed');
      assert.deepEqual(l.problems, []);
    },
  );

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

  await t.test('a text is told once in a window, a new server’s always', async (t) => {
    const second = button({ name: 'VPN' });
    const { b, drop } = await buttonsWorld(t, chromium, [
      button({
        notices: [
          { seq: 1, text: 'old' },
          { seq: 2, text: 'first' },
        ],
      }),
      second,
    ]);
    await waitFor(async () => (await b.toasts()).length > 0, 'the first text');
    await b.asked();
    assert.deepEqual(await b.toasts(), ['Tunnels: first'], 'the last one, and once');
    const both = [
      button({
        notices: [
          { seq: 2, text: 'first' },
          { seq: 4, text: 'later' },
        ],
      }),
      { ...second, notices: [{ seq: 3, text: 'second' }] },
    ];
    b.views = both;
    await waitFor(async () => (await b.toasts()).length > 1, 'the later texts');
    assert.deepEqual((await b.toasts()).slice(1), ['VPN: second · Tunnels: later']);

    await b.page.reload();
    await connection(b.page, 'open');
    await b.asked();
    assert.deepEqual(await b.toasts(), [], 'a reload tells nothing again');

    b.serverId = 'bbbbbbbbbbbbbbbb';
    b.views = [button({ notices: [{ seq: 1, text: 'from the new server' }] })];
    drop();
    await waitFor(async () => (await b.toasts()).length > 0, "the new server's text");
    assert.deepEqual(await b.toasts(), ['Tunnels: from the new server']);
  });

  await t.test('the first texts of a server that had none are all told', async (t) => {
    const { b } = await buttonsWorld(t, chromium, [button()]);
    await b.asked();
    b.views = [
      button({
        notices: [
          { seq: 1, text: 'from the action' },
          { seq: 2, text: 'from the read' },
        ],
      }),
    ];
    await waitFor(async () => (await b.toasts()).length > 0, 'the texts');
    assert.deepEqual(await b.toasts(), ['Tunnels: from the action · Tunnels: from the read']);
  });

  await t.test('a held key presses once', async (t) => {
    const { b } = await buttonsWorld(t, chromium, [button()]); // an action ends at once
    const { page } = b;
    /** `key` held for `presses` keydowns, all but the first repeats, each once the page is idle. */
    const hold = async (key: string, presses: number): Promise<void> => {
      for (let i = 0; i < presses; i += 1) {
        await page.keyboard.down(key);
        await page.waitForTimeout(50);
      }
      await page.keyboard.up(key);
    };
    await page.locator('.status-button').focus();
    await hold('Enter', 2);
    assert.equal(await panelShown(page), true, 'the button opens its panel and leaves it open');
    await page.keyboard.press('Tab');
    await hold('Enter', 5);
    await page.keyboard.press('Tab');
    await hold('Space', 5);
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter'); // its act comes after whatever the held keys sent
    await waitFor(() => b.actions().at(-1) === '0 one' && b.actions().length > 2, 'the last press');
    assert.deepEqual(b.actions(), ['0 one', '0 two', '0 one']);
  });

  await t.test('from one open panel to a look-alike one; Esc on the button', async (t) => {
    const { b } = await buttonsWorld(t, chromium, [button(), button({ name: 'VPN' })]);
    const { page } = b;
    const expanded = () =>
      page
        .locator('.status-button')
        .evaluateAll((all) => all.map((one) => one.getAttribute('aria-expanded')));
    await page.locator('.status-button').nth(0).click();
    await showsText(page, '.status-panel-head', /^Tunnels$/);
    assert.deepEqual(await expanded(), ['true', 'false']);
    await page.locator('.status-button').nth(1).click();
    await showsText(page, '.status-panel-head', /^VPN$/);
    assert.deepEqual(await expanded(), ['false', 'true']);
    await page.locator('.status-button').nth(1).focus();
    await page.keyboard.press('Escape');
    assert.equal(await panelShown(page), false);
    assert.equal(await focused(page), 'Up');
    assert.deepEqual(await expanded(), ['false', 'false']);
  });

  await t.test('the panel by keyboard, and what a screen reader is told', async (t) => {
    const { b } = await buttonsWorld(t, chromium, [button()]);
    const { page } = b;
    b.onAction = () => {
      b.views = [button({ busy: 'Two' })];
      return null;
    };
    const named = page.getByRole('button', { name: 'Tunnels: Up, green', exact: true });
    await named.focus();
    assert.equal(await named.getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('Enter');
    assert.equal(await named.getAttribute('aria-expanded'), 'true');
    const panel = page.getByRole('group', { name: 'Tunnels', exact: true });
    assert.equal(await panel.getByRole('img', { name: 'red', exact: true }).count(), 1);
    await page.keyboard.press('Tab');
    assert.equal(await focused(page), 'One');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await showsText(page, '.status-panel-head', /Two…/);
    const busy = page.getByRole('button', { name: 'Tunnels: Up, green, Two…', exact: true });
    assert.equal(await busy.count(), 1);
    assert.equal(await focused(page), 'Two', 'the redraw leaves the keyboard on the action');
    assert.equal(
      await page.getByRole('button', { name: 'Two', exact: true, disabled: true }).count(),
      1,
    );
    await page.keyboard.press('Enter');
    b.views = [button({ actions: [{ id: 'one', label: 'One' }] })];
    await waitFor(async () => (await page.locator('.status-action').count()) === 1, 'the redraw');
    assert.deepEqual(b.actions(), ['0 two'], 'a busy action sends nothing');
    assert.equal(await focused(page), 'Up', 'its action gone, the button has the keyboard');
    await page.keyboard.press('Tab');
    assert.equal(await focused(page), 'One');
    await page.keyboard.press('Escape');
    assert.equal(await panelShown(page), false);
    assert.equal(await focused(page), 'Up');
    assert.equal(await named.getAttribute('aria-expanded'), 'false');
  });

  await t.test('by mouse: the terminal keeps the keyboard', async (t) => {
    const { b } = await buttonsWorld(t, chromium, [button(), button({ name: 'VPN', label: 'On' })]);
    const { page } = b;
    await toZone(page, 'terminal');
    await waitFor(async () => (await active(page)) === 'in #terminal', 'the terminal has it');
    await page.locator('.status-button').nth(1).click();
    assert.equal(await active(page), 'in #terminal');
    b.onAction = () => 'VPN is busy: One';
    await page.click('.status-action');
    assert.equal(await active(page), 'in #terminal');
    await showsText(page, '#toast .toast-text', /^VPN is busy: One$/);
    await page.click('.status-action');
    await waitFor(() => b.actions().length === 2, 'both actions');
    assert.deepEqual(b.actions(), ['1 one', '1 one'], "the second button's");
    const between = b.sent.slice(b.sent.indexOf('1 one') + 1, b.sent.lastIndexOf('1 one'));
    assert.ok(between.includes('ask'), 'an ask follows an action at once');
    await page.locator('.status-button').nth(1).click();
    assert.equal(await panelShown(page), false, 'a second click closes it');
    await page.locator('.status-button').nth(0).click();
    assert.equal(await panelShown(page), true);
    await page.click('#terminal');
    assert.equal(await panelShown(page), false, 'a click elsewhere closes it');
    await page.click('.status-button');
    assert.equal(await panelShown(page), true);
    await page.evaluate(() => dispatchEvent(new Event('blur')));
    assert.equal(await panelShown(page), false, 'a click into a panel’s frame closes it');
  });

  await t.test(
    'an open panel follows the answers; the list starts and ends the asking',
    async (t) => {
      const w = await buttonsWorld(t, chromium, [button()]);
      const { b } = w;
      const { page } = b;
      await page.click('.status-button');
      await showsText(page, '.status-panel', /staging/);
      b.views = [
        button({ lines: [{ text: 'production', colour: null, note: null }], busy: 'One' }),
      ];
      await showsText(page, '.status-panel', /One….*production/s);

      b.views = [button()];
      await waitFor(async () => (await page.locator('[aria-disabled]').count()) === 0, 'not busy');
      const before = b.sent.length;
      for (let i = 1; i <= 5; i += 1) w.list(b.list(1, `list ${i}`));
      await showsText(page, '#list', /list 5/);
      await page.click('.status-action'); // sent after whatever the lists made the page send
      await waitFor(() => b.actions().length === 1, 'the action');
      const asks = b.sent.slice(before, b.sent.indexOf('0 one'));
      assert.ok(asks.length < 5, `not an ask for each of the five lists: ${asks.length}`);

      b.hold = true;
      b.held.length = 0;
      await waitFor(() => b.held.length > 0, 'an ask not answered yet');
      w.list(b.list(0, 'none'));
      await showsText(page, '#list', /none/);
      assert.equal(await page.locator('.status-button').count(), 0);
      assert.equal(await panelShown(page), false);
      for (const act of b.held) w.answer(act, { ok: true, buttons: b.views });
      w.list(b.list(0, 'after the answer'));
      await showsText(page, '#list', /after the answer/);
      assert.equal(await page.locator('.status-button').count(), 0, 'a late answer draws nothing');
    },
  );

  await t.test('the panel of every button is inside a narrow window', async (t) => {
    const labels = ['Tunnels 3/3', 'VPN connected', 'Database ok', 'Backup 2 h ago'];
    const { b } = await buttonsWorld(
      t,
      chromium,
      labels.map((label, i) => button({ name: `B${i}`, label })),
    );
    for (const width of [900, 700]) {
      await b.page.setViewportSize({ width, height: 800 });
      for (const at of labels.keys()) {
        await b.page.locator('.status-button').nth(at).click();
        await showsText(b.page, '.status-panel-head', new RegExp(`^B${at}$`));
        const box = await b.page.locator('.status-panel').boundingBox();
        assert.ok(
          box !== null && box.x >= 0 && box.x + box.width <= width,
          `button ${at} at ${width} px: ${JSON.stringify(box)}`,
        );
      }
    }
  });

  await t.test('a long label and many actions fit', async (t) => {
    const { b } = await buttonsWorld(t, chromium, [
      button({
        label: 'L'.repeat(200),
        actions: Array.from({ length: 6 }, (_, i) => ({ id: `a${i}`, label: `${i}`.repeat(20) })),
      }),
    ]);
    const gear = await b.page.locator('#settings-button').boundingBox();
    assert.ok(gear !== null && gear.x + gear.width <= 1280, JSON.stringify(gear));
    const width = (await b.page.locator('.status-button').boundingBox())?.width ?? 0;
    assert.ok(width > 0 && width <= 200, `one button takes ${width} px`);
    assert.match((await b.page.getAttribute('.status-button', 'title')) ?? '', /^L{200}\nstaging$/);
    await b.page.click('.status-button');
    const [content, box] = await b.page.evaluate(() => {
      const panel = document.querySelector('.status-panel');
      return [panel?.scrollWidth ?? 0, panel?.clientWidth ?? 0];
    });
    assert.ok(box > 0 && content <= box, `${content} in ${box}`);
    const heights = await b.page
      .locator('.status-action')
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
    assert.ok(Math.max(...heights) < 35, `each action's label on one line: ${heights.join()}`);
  });
});
