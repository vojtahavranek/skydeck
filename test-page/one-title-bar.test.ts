// One title bar (S2 12.12, issue #255): skydeck installed as an app in Edge, where the page's title
// bar takes the place of Edge's (`display-mode: window-controls-overlay`). Headless Chromium has no
// such window and cannot be told to act as one, so the page gets the real web/style.css with that
// media condition and Edge's `env()` values replaced by a window whose own buttons take 138 px
// (three of them) or 230 px (with an app's menu and the title bar's toggle); a style sheet with
// nothing to replace fails. What Edge itself does with it is manual check W3.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Browser, Page } from 'playwright';

import type { ButtonView } from '../src/window/protocol.ts';
import { MAX_BUTTONS } from '../src/platform/config.ts';
import { S1 } from '../test/helpers/platform.ts';
import { tourSteps } from '../web/tour-text.js';
import { browser, newPage } from './helpers/browser.ts';
import { editWorld, PAGE_WAIT_MS, readPage, scriptedList, TERM_A } from './helpers/shell.ts';

const CSS = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
const OVERLAY = '(display-mode: window-controls-overlay)';
/** Edge's title bar is this high at 100 %; the page's own is 34. */
const AREA_HEIGHT = 33;

type Mode = 'window-controls-overlay' | 'standalone' | 'browser';

/** `css` with each of `pairs`' texts replaced, each of them there. */
function replaced(css: string, pairs: [string, string][]): string {
  for (const [from, to] of pairs) {
    assert.ok(css.includes(from), `style.css has ${from}`);
    css = css.replaceAll(from, to);
  }
  return css;
}

/** The style sheet as Edge applies it while its own buttons take `taken` px at the right, and what
 *  it keeps for itself `left` px at the left. */
const overlayCss = (taken: number, left = 0): string =>
  replaced(CSS, [
    [`@media ${OVERLAY} {`, '@media all {'],
    [`@media ${OVERLAY} and (max-width: 780px) {`, '@media (max-width: 780px) {'],
    ['env(titlebar-area-x, 0)', `${left}px`],
    ['env(titlebar-area-width, 100%)', `calc(100vw - ${taken + left}px)`],
    ['env(titlebar-area-height, 34px)', `${AREA_HEIGHT}px`],
  ]);

/** The page's `matchMedia` answers for a window in `mode`, and in another one once the page gets the
 *  event `test-display-mode` with it, as when the user turns the app's title bar off or on; every
 *  other query is Chromium's. */
function displayMode(mode: string): void {
  const real = window.matchMedia.bind(window);
  const answers: { asked: string; answer: EventTarget }[] = [];
  window.addEventListener('test-display-mode', (event) => {
    const before = mode;
    mode = (event as CustomEvent<string>).detail;
    for (const { asked, answer } of answers) {
      if ((asked === before) !== (asked === mode)) answer.dispatchEvent(new Event('change'));
    }
  });
  window.matchMedia = (query) => {
    const asked = /^\(display-mode: ([a-z-]+)\)$/.exec(query)?.[1];
    if (asked === undefined) return real(query);
    const answer = new EventTarget();
    Object.defineProperty(answer, 'matches', { get: () => asked === mode });
    answers.push({ asked, answer });
    return answer as MediaQueryList;
  };
}

const view = (name: string, label: string, colour: ButtonView['colour']): ButtonView => ({
  name,
  label,
  colour,
  lines: [{ text: 'staging', colour: 'red', note: null }],
  actions: [{ id: 'one', label: 'One' }],
  busy: null,
  notices: [],
});
/** The most the configuration allows, one of them with a label far longer than its room. */
const MOST: ButtonView[] = [
  view('Tunnels', 'Tunnels 1/2', 'yellow'),
  view('CI', 'CI: main is green', 'green'),
  view('Deploys', 'the deploy of the staging environment waits for its approval', 'red'),
  view('Mail', 'Mail 12', 'grey'),
];

const TICK = 'the last refresh failed: the database is locked by another program';

interface World {
  page: Page;
  /** Edge's own buttons take `px` from now on, and `left` px at the left are Edge's too. */
  taken(px: number, left?: number): Promise<void>;
}

async function world(
  t: TestContext,
  chromium: Browser,
  mode: Mode,
  views: ButtonView[] = [],
  panels = 0,
): Promise<World> {
  const page = await newPage(t, chromium);
  await page.addInitScript(displayMode, mode);
  let css = mode === 'window-controls-overlay' ? overlayCss(138) : CSS;
  await page.route(/\/web\/style\.css(\?|$)/, (route) =>
    route.fulfill({ contentType: 'text/css; charset=utf-8', body: css }),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  const w = await editWorld(t, page, {
    ...scriptedList(
      [{ id: S1, terminal: TERM_A, slot: 1, title: 'a session' }],
      [{ id: TERM_A, slot: 1, sessionId: S1 }],
    ),
    statusButtons: views.length,
    panels,
  });
  let done = 0;
  const pump = setInterval(() => {
    const acts = w.acts();
    for (; done < acts.length; done += 1) {
      const act = acts[done];
      if (act?.['kind'] === 'buttons') w.answer(act, { ok: true, buttons: views });
    }
  }, 10);
  t.after(() => clearInterval(pump));
  await page.waitForFunction(
    (count) => document.querySelectorAll('.status-button').length === count,
    views.length,
    { timeout: PAGE_WAIT_MS },
  );
  return {
    page,
    async taken(px, left) {
      css = overlayCss(px, left);
      await page.evaluate(async () => {
        const link = [...document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')].find(
          (one) => new URL(one.href).pathname.endsWith('/web/style.css'),
        );
        if (link === undefined) throw new Error('no style.css');
        const again = link.cloneNode() as HTMLLinkElement;
        again.href = `${link.href.split('?')[0]}?${Math.random()}`;
        const loaded = new Promise((resolve, reject) => {
          again.onload = resolve;
          again.onerror = reject;
        });
        link.after(again);
        await loaded;
        link.remove();
      });
    },
  };
}

/** Shows everything the title bar can hold, or only what is always there. */
async function fill(page: Page, all: boolean): Promise<void> {
  await readPage(
    page,
    ({ all, tick }) => {
      for (const id of ['tick', 'keepalive', 'notify-on', 'update-button']) {
        const part = document.getElementById(id);
        if (part === null) throw new Error(id);
        part.hidden = !all;
      }
      const text = document.getElementById('tick');
      if (text !== null) text.textContent = tick;
      const counts = document.getElementById('counts');
      if (counts !== null) counts.textContent = all ? '2 need you · 5 working · 12 idle' : '1 idle';
    },
    { all, tick: TICK },
  );
}

interface Part {
  name: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Whether all its text finds room. */
  whole: boolean;
  /** A click in its middle meets it. */
  hit: boolean;
}
interface Bar {
  width: number;
  height: number;
  left: number;
  spacer: number;
  parts: Part[];
  /** What is seen of the keys in `Switch…`. */
  keys: 'whole' | 'none' | 'a part';
}

const barOf = (page: Page): Promise<Bar> =>
  readPage(
    page,
    () => {
      const bar = document.querySelector<HTMLElement>('.titlebar');
      const spacer = bar?.querySelector('.spacer');
      const button = document.getElementById('switch-button');
      const kbd = button?.querySelector('kbd');
      if (!bar || !spacer || !button || !kbd) throw new Error('no title bar');
      const box = bar.getBoundingClientRect();
      const parts = [...bar.children]
        .filter((one): one is HTMLElement => one instanceof HTMLElement && one !== spacer)
        .filter((one) => !one.hidden && !one.classList.contains('status-panel'))
        .map((one) => {
          const rect = one.getBoundingClientRect();
          const at = document.elementFromPoint(
            (rect.left + rect.right) / 2,
            (rect.top + rect.bottom) / 2,
          );
          const text = one.querySelector('.status-button-label') ?? one;
          return {
            name: one.id !== '' ? one.id : `${one.className} ${one.textContent}`,
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            whole: text.scrollWidth <= text.clientWidth,
            hit: at !== null && one.contains(at),
          };
        });
      const keys = kbd.getBoundingClientRect();
      const around = button.getBoundingClientRect();
      const inside =
        keys.top >= around.top && keys.bottom <= around.bottom && keys.right <= around.right;
      const lines = document.createRange();
      lines.selectNodeContents(kbd);
      return {
        width: box.width,
        height: box.height,
        left: box.left,
        spacer: spacer.getBoundingClientRect().width,
        parts,
        keys:
          keys.top >= around.bottom || keys.left >= around.right
            ? 'none'
            : inside && lines.getClientRects().length === 1
              ? 'whole'
              : 'a part',
      };
    },
    null,
  );

const part = (bar: Bar, name: string): Part => {
  const found = bar.parts.find((one) => one.name.includes(name));
  assert.ok(found !== undefined, `${name} is in the title bar`);
  return found;
};
const CONTROLS = [
  'status-button',
  'panels-button',
  'notify-on',
  'update-button',
  'switch-button',
  'settings-button',
];
const isControl = (one: Part): boolean => CONTROLS.some((name) => one.name.includes(name));

test('one title bar', async (t) => {
  const chromium = await browser(t);

  for (const mode of ['standalone', 'window-controls-overlay', 'browser'] as const) {
    await t.test(`the words of the key bar and the tour: ${mode}`, async (t) => {
      const { page } = await world(t, chromium, mode);
      const words = mode === 'browser' ? 'tab' : 'app';
      assert.equal(await page.getAttribute('html', 'data-display'), words);
      const hints = await page.locator('.keybar .hint:visible').allTextContents();
      const app = ['Ctrl+Tab previous', 'Ctrl+Shift+N new'];
      const tab = ['Ctrl+Shift+O previous', '+ New'];
      assert.deepEqual(
        hints.filter((hint) => [...app, ...tab].includes(hint)),
        words === 'app' ? app : tab,
      );

      await page.keyboard.press('Control+Shift+H');
      await page.getByRole('button', { name: 'Take the tour' }).click();
      const steps = tourSteps(words);
      const other = tourSteps(words === 'app' ? 'tab' : 'app');
      const at = steps.findIndex(
        (step, i) => JSON.stringify(step.lines) !== JSON.stringify(other[i]?.lines),
      );
      assert.ok(at >= 0, 'a step speaks of the mode');
      for (let i = 0; i < at; i++) await page.keyboard.press('Enter');
      const wanted = steps[at];
      assert.ok(wanted !== undefined);
      assert.deepEqual(
        await page.locator('.tour-panel .tour-line').allTextContents(),
        wanted.lines.map((line) =>
          line
            .map((one) => (typeof one === 'string' ? one : (Object.values(one)[0] ?? '')))
            .join(''),
        ),
      );
    });
  }

  for (const panels of [0, 1]) {
    const what = panels === 0 ? 'without' : 'with';
    const title = `every control stays inside the room Edge gives, can be clicked and keeps a part of itself; 40 px stay empty: ${what} panels`;
    await t.test(title, async (t) => {
      assert.equal(MOST.length, MAX_BUTTONS, 'the most status buttons the configuration allows');
      const w = await world(t, chromium, 'window-controls-overlay', MOST, panels);
      for (const [taken, left] of [
        [138, 0],
        [230, 0],
        [138, 40],
      ] as const) {
        await w.taken(taken, left);
        for (const all of [true, false]) {
          await fill(w.page, all);
          for (const width of [560, 700, 779, 780, 781, 900, 1280]) {
            await w.page.setViewportSize({ width, height: 800 });
            const bar = await barOf(w.page);
            const where = `${width} px, ${taken} taken, ${left} at the left, ${all ? 'all' : 'little'} shown`;
            const said = `${where}: ${JSON.stringify(bar)}`;
            assert.equal(bar.width, width - taken - left, said);
            assert.equal(bar.height, AREA_HEIGHT, said);
            assert.equal(bar.left, left, said);
            assert.notEqual(bar.keys, 'a part', said);
            assert.ok(bar.spacer >= 40, said);
            const controls = bar.parts.filter(isControl);
            assert.equal(controls.length, MOST.length + (all ? 4 : 2) + panels, said);
            let from: number = left;
            for (const one of bar.parts) {
              assert.ok(one.left >= from - 0.01, `${one.name} lies on another part, ${said}`);
              from = one.right;
              assert.ok(one.right <= width - taken, `${one.name} runs out, ${said}`);
              assert.ok(one.top >= 0 && one.bottom <= AREA_HEIGHT, `${one.name}, ${said}`);
            }
            for (const one of controls) {
              assert.ok(one.right - one.left >= 22, `${one.name} is too small, ${said}`);
              assert.ok(one.hit, `${one.name} takes no click, ${said}`);
            }
            assert.ok(part(bar, 'settings-button').whole, `the gear, ${said}`);
          }
        }
      }
    });
  }

  await t.test(
    'what gives way, in order: the counts and the notices, then the keys in Switch, then the labels',
    async (t) => {
      const { page } = await world(
        t,
        chromium,
        'window-controls-overlay',
        MOST.filter((one) => one.name !== 'Deploys'),
      );
      await fill(page, true);
      const early = ['counts', 'tick', 'keepalive'];
      const late = ['Tunnels', 'CI', 'Mail', 'notify-on', 'update-button'];
      const seen = new Set<string>();
      for (let width = 2000; width >= 560; width -= 20) {
        await page.setViewportSize({ width, height: 800 });
        const bar = await barOf(page);
        const said = `${width} px: ${JSON.stringify(bar)}`;
        const texts = early.every((name) => part(bar, name).whole);
        const labels = late.every((name) => part(bar, name).whole);
        assert.notEqual(bar.keys, 'a part', said);
        const keys = bar.keys === 'whole';
        if (texts) assert.ok(keys, `the keys went before the texts gave way, ${said}`);
        if (keys) assert.ok(labels, `a label shrank before the keys went, ${said}`);
        seen.add(`${texts ? 'texts ' : ''}${keys ? 'keys ' : ''}${labels ? 'labels' : ''}`);
      }
      assert.deepEqual([...seen], ['texts keys labels', 'keys labels', 'labels', '']);
    },
  );

  await t.test('what is cut short says itself whole, as tooltip and as name', async (t) => {
    const { page } = await world(t, chromium, 'window-controls-overlay', MOST);
    await fill(page, true);
    await page.setViewportSize({ width: 560, height: 800 });
    const whole: [string, string][] = [
      ['#counts', '2 need you · 5 working · 12 idle'],
      ['#tick', TICK],
      ['#keepalive', 'WSL is not kept running'],
      ['#notify-on', 'Turn on notifications'],
      ['#update-button', 'Update available'],
      ['#switch-button', '⌕ Switch… Ctrl+Shift+P'],
    ];
    const tooltips = (): Promise<string[]> =>
      readPage(
        page,
        (selectors) =>
          selectors.map((one) => document.querySelector<HTMLElement>(one)?.title ?? 'not there'),
        whole.map(([selector]) => selector),
      );
    const texts = whole.map(([, text]) => text);
    assert.deepEqual(await tooltips(), texts);
    // The user turns Edge's own title bar on while the window is open, and off again.
    const turn = (mode: Mode): Promise<void> =>
      readPage(
        page,
        (detail) => {
          window.dispatchEvent(new CustomEvent('test-display-mode', { detail }));
        },
        mode,
      );
    await turn('standalone');
    assert.deepEqual(
      await tooltips(),
      texts.map(() => ''),
      'the plain window has none',
    );
    await turn('window-controls-overlay');
    assert.deepEqual(await tooltips(), texts, 'and one title bar has them again');
    for (const name of ['Turn on notifications', 'Update available', '⌕ Switch… Ctrl+Shift+P']) {
      assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1, name);
    }
    const buttons = page.locator('.status-button');
    for (const [i, one] of MOST.entries()) {
      const title = (await buttons.nth(i).getAttribute('title')) ?? '';
      assert.equal(title.split('\n')[0], one.label);
      const name = (await buttons.nth(i).getAttribute('aria-label')) ?? '';
      assert.ok(name.includes(one.label), name);
    }

    const plain = await world(t, chromium, 'standalone');
    await fill(plain.page, true);
    for (const [selector] of whole) {
      assert.equal(
        await plain.page.locator(selector).evaluate((one) => (one as HTMLElement).title),
        '',
        `${selector} has no tooltip of its own in the plain window`,
      );
    }
  });

  await t.test(
    'what moves the window: the bar, the name, the counts, the notices; no control, and nothing that lies over the bar',
    async (t) => {
      const w = await world(t, chromium, 'window-controls-overlay', MOST, 1);
      const { page } = w;
      await fill(page, true);
      /** What Edge makes of the regions: each laid-out one in the page's order, a later one over
       *  an earlier one. Whether the point moves the window. */
      const moves = (x: number, y: number): Promise<boolean> =>
        readPage(
          page,
          ({ x, y }) => {
            let drag = false;
            for (const one of document.querySelectorAll('*')) {
              const region = getComputedStyle(one).getPropertyValue('app-region');
              const box = one.getBoundingClientRect();
              if (region === 'none' || box.width === 0 || box.height === 0) continue;
              if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) continue;
              drag = region === 'drag';
            }
            return drag;
          },
          { x, y },
        );
      const middle = async (selector: string): Promise<[number, number]> => {
        const box = await page.locator(selector).first().boundingBox();
        assert.ok(box !== null, selector);
        return [box.x + box.width / 2, box.y + box.height / 2];
      };
      const drags = ['.logo', '#counts', '#tick', '#keepalive', '.titlebar .spacer'];
      const clicks = [
        '#notify-on',
        '#update-button',
        '#panels-button',
        '#switch-button',
        '#settings-button',
        ...MOST.map((_, i) => `:nth-match(.status-button, ${i + 1})`),
      ];
      for (const one of drags) assert.equal(await moves(...(await middle(one))), true, one);
      for (const one of clicks) assert.equal(await moves(...(await middle(one))), false, one);

      // The status buttons' panel, a part of the bar.
      await page.locator('.status-button').first().click();
      const panel = await page.locator('.status-panel').boundingBox();
      assert.ok(panel !== null && panel.y < AREA_HEIGHT, 'the panel reaches into the bar');
      assert.equal(await moves(panel.x + panel.width / 2, panel.y + 0.5), false, 'the panel');
      await page.locator('.status-button').first().click();
      await page.locator('.status-panel').waitFor({ state: 'hidden', timeout: PAGE_WAIT_MS });

      await page.click('#panels-button');
      const list = await page.locator('.panels-list').boundingBox();
      assert.ok(list !== null && list.y < AREA_HEIGHT, 'the list reaches into the bar');
      assert.equal(await moves(list.x + list.width / 2, list.y + 0.5), false, 'the list of panels');
      await page.click('#panels-button');

      // With each layer over the whole window open, nothing of the bar moves it.
      const [x, y] = await middle('.titlebar .spacer');
      const layers: [string, () => Promise<void>, string][] = [
        ['the switcher', () => page.click('#switch-button'), '.switcher-scrim'],
        ['a dialog', () => page.click('#settings-button'), '#settings .edit-scrim'],
        [
          'the tour',
          async () => {
            await page.keyboard.press('Control+Shift+H');
            await page.getByRole('button', { name: 'Take the tour' }).click();
          },
          '.tour-scrim',
        ],
      ];
      for (const [name, open, scrim] of layers) {
        await open();
        await page.locator(scrim).waitFor({ timeout: PAGE_WAIT_MS });
        assert.equal(await moves(x, y), false, `${name} takes the click`);
        await page.keyboard.press('Escape');
        await page.locator(scrim).waitFor({ state: 'hidden', timeout: PAGE_WAIT_MS });
        assert.equal(await moves(x, y), true, `the bar moves the window again after ${name}`);
      }
    },
  );
});
