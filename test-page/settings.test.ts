// The settings screen in the page (follow-up F36, issue #164; S2 12.13): opened by the title bar's
// gear (F39) and by the switcher's `> settings`. Its row skydeck as an app, with a made-up offer of
// Edge's, and its shortcut, written on the sandbox's stand-in C: drive (the last cases). F39's short screen: four groups (the fourth,
// Updates, F38's), twelve controls (issue #184's Copy on select; Web addresses in replies; the shell startup file hint; #236's Tell sessions about skydeck doctor) under plain labels, each saved as it is picked, a refusal beside it, `after a restart`; then the
// closed Advanced, which holds F36's screen of every other setting: the file's path on top, each
// setting in the server's order under its group, a changeable one in a control that fits it with
// Save and Default, a shown-only one as text with what it names; a save, a refusal beside the
// field, a default; the keyboard (Tab stays inside, Enter saves the field, Esc closes, the keyboard goes
// back where it was); every theme with the contrast rule; a small window that scrolls inside the
// dialog; text as text; a second window of the same server following a change; a broken file. On
// a real test server (helpers/shell.ts `launched`) with the sandbox's config.json, never a real
// home.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import type { Page } from 'playwright';

import { controlClient } from '../src/window/client.ts';
import { edgeAppId } from '../src/window/edge-app.ts';
import { onMac } from '../test/helpers/mac.ts';
import { S1 } from '../test/helpers/platform.ts';
import { putShortcut, shortcutPath } from '../test/helpers/window-shortcut.ts';
import { PALETTES } from '../web/theme-text.js';
import { browser, newPage } from './helpers/browser.ts';
import {
  active,
  connection,
  editWorld,
  launched,
  pageUrl,
  readPage,
  scriptedList,
  showsText,
  shownText,
  toZone,
} from './helpers/shell.ts';
import type { Launched } from './helpers/shell.ts';
import { until } from './helpers/terminal.ts';

function configOf(l: Launched): Record<string, unknown> {
  return JSON.parse(readFileSync(l.d.deck.places.configPath, 'utf8')) as Record<string, unknown>;
}

const row = (key: string): string => `#settings .setting[data-key="${key}"]`;

/** Whether the screen is shown and drawn from this opening's answer. */
async function shown(page: Page): Promise<boolean> {
  return readPage(
    page,
    () =>
      document.getElementById('settings')?.hidden === false &&
      document.querySelectorAll('#settings .setting').length > 0 &&
      // The server's answer of this opening came (`Reading the settings…` gone).
      (document.querySelector('#settings .settings-status') as HTMLElement | null)?.hidden === true,
    null,
  );
}

async function opened(page: Page): Promise<void> {
  await until(() => shown(page), 'the settings screen is shown and drawn');
}

/** Opens the screen's closed Advanced with a click on its button. */
async function advanced(page: Page): Promise<void> {
  await page.locator('#settings .settings-advanced-button').click();
  await until(
    async () =>
      (await readPage(page, () => document.getElementById('settings-advanced')?.hidden, null)) ===
      false,
    'Advanced is open',
  );
}

/** The short screen's row of `key`, and its control. */
const short = (key: string): string => `#settings .short-setting[data-key="${key}"]`;
const shortControl = (key: string): string => `${short(key)} :is(select, input)`;

/** The words beside the short screen's control of `key`. */
async function shortSays(page: Page, key: string, expected: string | RegExp): Promise<void> {
  const deadline = performance.now() + 20_000;
  for (;;) {
    const text = await readPage(
      page,
      (at) => document.querySelector(`${at} .short-message`)?.textContent ?? '',
      short(key),
    );
    if (typeof expected === 'string' ? text === expected : expected.test(text)) return;
    assert.ok(
      performance.now() < deadline,
      `${key}'s words ${String(expected)}; it says ${JSON.stringify(text)}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** From now on counts the `setting-set` acts the page sends (WebSocket.prototype.send, wrapped). */
async function countSets(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    Reflect.set(globalThis, 'testSets', 0);
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"kind":"setting-set"')) {
        Reflect.set(globalThis, 'testSets', Number(Reflect.get(globalThis, 'testSets')) + 1);
      }
      send.call(this, data);
    };
  });
  return () => page.evaluate(() => Number(Reflect.get(globalThis, 'testSets')));
}

/** From now on holds each act of `kind` back by `ms` before it is sent (a slow answer). */
async function holdBack(page: Page, kind: string, ms: number): Promise<void> {
  await page.evaluate(
    ({ kind, ms }) => {
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string' && data.includes(`"kind":"${kind}"`)) {
          setTimeout(() => send.call(this, data), ms);
          return;
        }
        send.call(this, data);
      };
    },
    { kind, ms },
  );
}

async function closed(page: Page): Promise<void> {
  await until(
    async () =>
      (await readPage(page, () => document.getElementById('settings')?.hidden, null)) === true,
    'the settings screen is closed',
  );
}

/** The text of the element `selector` inside the row of `key`. */
function partOf(page: Page, key: string, selector: string): Promise<string> {
  return readPage(
    page,
    ({ at, part }) => document.querySelector(`${at} ${part}`)?.textContent ?? '',
    { at: row(key), part: selector },
  );
}

/** The control's value of `key`. */
function fieldOf(page: Page, key: string): Promise<string> {
  return readPage(
    page,
    (at) =>
      (document.querySelector(`${at} .setting-control`) as HTMLInputElement | null)?.value ?? '',
    row(key),
  );
}

async function messageIs(page: Page, key: string, expected: string | RegExp): Promise<void> {
  const deadline = performance.now() + 20_000;
  for (;;) {
    const text = await partOf(page, key, '.setting-message');
    if (typeof expected === 'string' ? text === expected : expected.test(text)) return;
    assert.ok(
      performance.now() < deadline,
      `${key}'s message ${String(expected)}; it says ${JSON.stringify(text)}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Whether the keyboard is inside the settings screen. */
function keyboardInside(page: Page): Promise<boolean> {
  return readPage(
    page,
    () =>
      document.activeElement !== null &&
      document.getElementById('settings')?.contains(document.activeElement) === true,
    null,
  );
}

/** The relative luminance of a computed `rgb(...)` colour (WCAG 2). */
function luminance(colour: string): number {
  const [r, g, b] = (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map((part) => {
    const c = Number(part) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Init script for skydeck as an app: the page is in a window of `mode`, and in another one once it
 * gets `test-display-mode` with it. Only the test's own `beforeinstallprompt` and `appinstalled`
 * reach the page, never Chromium's. `testOffer()` makes such an offer: each call of
 * its `prompt()` waits for its answer, a function added to `testAnswers`.
 */
function installWorld(mode: string): void {
  const real = window.matchMedia.bind(window);
  const answers: EventTarget[] = [];
  window.matchMedia = (query) => {
    const asked = /^\(display-mode: ([a-z-]+)\)$/.exec(query)?.[1];
    if (asked === undefined) return real(query);
    const answer = new EventTarget();
    Object.defineProperty(answer, 'matches', { get: () => asked === mode });
    answers.push(answer);
    return answer as MediaQueryList;
  };
  window.addEventListener('test-display-mode', (event) => {
    mode = (event as CustomEvent<string>).detail;
    for (const answer of answers) answer.dispatchEvent(new Event('change'));
  });
  for (const type of ['beforeinstallprompt', 'appinstalled']) {
    window.addEventListener(type, (event) => {
      if (event.isTrusted) event.stopImmediatePropagation();
    });
  }
  const answered: Array<(outcome: string | null) => void> = [];
  Reflect.set(globalThis, 'testAnswers', answered);
  Reflect.set(globalThis, 'testOffer', () => {
    const offer = new Event('beforeinstallprompt', { cancelable: true });
    Object.defineProperty(offer, 'prompt', {
      value: () =>
        new Promise((resolve, reject) => {
          answered.push((outcome) =>
            outcome === null ? reject(new Error('no question')) : resolve({ outcome }),
          );
        }),
    });
    return offer;
  });
}

/**
 * Init script after `installWorld`: Edge's offer as early as the page's `load` event, before any
 * listener of that event which the page itself adds.
 */
function offerAtLoad(): void {
  window.addEventListener('load', () => {
    window.dispatchEvent((Reflect.get(globalThis, 'testOffer') as () => Event)());
  });
}

/** Edge's offer (`testOffer`), made now. */
function offerInstall(page: Page): Promise<{ prevented: boolean; outside: number }> {
  return page.evaluate(() => {
    const offer = (Reflect.get(globalThis, 'testOffer') as () => Event)();
    // What the page changes at the event, in the event: the changes outside the settings screen.
    const observer = new MutationObserver(() => {});
    const everything = { subtree: true, childList: true, attributes: true, characterData: true };
    observer.observe(document, everything);
    window.dispatchEvent(offer);
    const settings = document.getElementById('settings');
    const outside = observer.takeRecords().filter((one) => !settings?.contains(one.target)).length;
    observer.disconnect();
    return { prevented: offer.defaultPrevented, outside };
  });
}

/** How often the page made Edge ask. */
const prompts = (page: Page): Promise<number> =>
  page.evaluate(() => (Reflect.get(globalThis, 'testAnswers') as unknown[]).length);

/** The user's answer to Edge's question (`nth`: the last one); null: Edge could not ask. */
const answerInstall = (
  page: Page,
  outcome: 'accepted' | 'dismissed' | null,
  nth = -1,
): Promise<void> =>
  page.evaluate(
    ({ outcome, nth }) => {
      type Answer = (outcome: string | null) => void;
      (Reflect.get(globalThis, 'testAnswers') as Answer[]).at(nth)?.(outcome);
    },
    { outcome, nth },
  );

const APP_ROW = '#settings .short-setting[data-part="app"]';
const APP_BUTTON = `${APP_ROW} button`;

/** The row `skydeck as an app` as the user sees it: its control and its hint; null: not there. */
function appRow(page: Page): Promise<{ control: string; hint: string } | null> {
  return readPage(
    page,
    (at) => {
      const root = document.querySelector<HTMLElement>(at);
      if (root === null || !root.checkVisibility()) return null;
      const [label, ...controls] = [...(root.querySelector('.short-line')?.children ?? [])].filter(
        (one) => one.checkVisibility(),
      );
      const control = controls
        .map((one) => {
          const waits = one.getAttribute('aria-disabled') === 'true' ? ' waits' : '';
          return `${one.tagName === 'BUTTON' ? 'button ' : ''}${one.textContent}${waits}`;
        })
        .join(' + ');
      const group = root.closest('.settings-short-group');
      const last = group?.lastElementChild === root ? '' : ' (not last in its group)';
      const named = label?.textContent === 'skydeck as an app' ? '' : ' (no label)';
      return {
        control: `${control}${last}${named}`,
        hint: root.querySelector('.short-hint')?.textContent ?? '',
      };
    },
    APP_ROW,
  );
}

async function appRowIs(page: Page, expected: Awaited<ReturnType<typeof appRow>>): Promise<void> {
  await until(
    async () => JSON.stringify(await appRow(page)) === JSON.stringify(expected),
    `the row skydeck as an app is ${JSON.stringify(expected)}`,
  );
}

const OWN_WINDOW =
  'A window of its own, with one title bar. Say no when Edge offers to pin it or to start it with Windows: Edge’s icon cannot start skydeck’s server, the shortcut of the next step can.';
const OFFERED = { control: 'button Install', hint: OWN_WINDOW };
const ASKING = { control: 'button Install waits', hint: OWN_WINDOW };
const NOT_OFFERED = {
  control: 'Not offered now',
  hint: 'Press F5 and look here again. If it stays so, the install guide says what to do.',
};

/** Whether the keyboard is on the dialog's first control. */
const onFirstControl = (page: Page): Promise<boolean> =>
  readPage(page, () => document.activeElement?.id === 'settings-mode', null);

/** `launched`, its page loaded again in a window of `mode` (`installWorld`). */
async function inWindow(
  t: Parameters<typeof launched>[0],
  chromium: Parameters<typeof launched>[1],
  mode: 'standalone' | 'window-controls-overlay' | 'browser',
  options: Parameters<typeof launched>[2] = {},
): Promise<Launched> {
  const l = await launched(t, chromium, options);
  await l.page.addInitScript(installWorld, mode);
  await l.page.reload();
  await connection(l.page, 'open');
  return l;
}

/** The Windows user's folders on the stand-in drive, with the Start menu's unless `menu` is false. */
function windowsUser(l: Launched, menu = true): void {
  mkdirSync(join(l.d.cDrive, 'Users/me/AppData/Local/Microsoft/Edge'), { recursive: true });
  if (menu) mkdirSync(dirname(shortcutPath(l.d)), { recursive: true });
}

const LINK =
  'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\skydeck.lnk';
const NOT_OURS = `${LINK} is not a shortcut skydeck wrote (Edge may have made it for the app): move or rename it, then run skydeck window --shortcut again`;
const DISTRO = { env: { WSL_DISTRO_NAME: 'Test' } };
const APP_MODE = 'window-controls-overlay';
const ADD_HINT = 'Start skydeck from the Windows Start menu, even when its server is off.';
const ADD = { control: 'button Add shortcut', hint: ADD_HINT };
const ADDING = { control: 'button Add shortcut waits', hint: ADD_HINT };
const ADDED = {
  control: 'Added.',
  hint: 'To pin it: open Start, type skydeck, right-click it, Pin to taskbar.',
};

/** Opens Settings, or closes it with Esc and opens it again. */
async function openAgain(page: Page): Promise<void> {
  if (await readPage(page, () => document.getElementById('settings')?.hidden === false, null)) {
    await page.keyboard.press('Escape');
    await closed(page);
  }
  await page.locator('#settings-button').click();
  await opened(page);
}

/** The acts about the shortcut the page sends from now on, as text. */
async function shortcutActs(page: Page): Promise<string[]> {
  const sent: string[] = [];
  await page.exposeFunction('testSent', (text: string) => void sent.push(text));
  await page.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('shortcut')) {
        (Reflect.get(globalThis, 'testSent') as (text: string) => void)(data);
      }
      send.call(this, data);
    };
  });
  return sent;
}

/** Presses Tab until the keyboard is on the row's button. */
async function tabToButton(page: Page): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (await readPage(page, (at) => document.activeElement?.matches(at), APP_BUTTON)) return;
    await page.keyboard.press('Tab');
  }
  assert.fail('Tab does not reach the button of the row');
}

test('the settings screen (F36, S2 12.13)', async (t) => {
  const chromium = await browser(t);

  await t.test(
    "the title bar's gear opens it: the short screen, then Advanced, closed, whose button counts the rest; opened, the file's path on top, every other setting in the server's order under its group, a changeable one in its control, a shown-only one as text",
    async (t) => {
      const l = await launched(t, chromium, {
        config: { prRefreshMinutes: 7, window: { links: 'edge' } },
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await showsText(
        l.page,
        '#settings .settings-advanced-button',
        /^Advanced \(17 more settings\)$/,
      );
      const closedAt = await readPage(
        l.page,
        () => ({
          expanded: document
            .querySelector('#settings .settings-advanced-button')
            ?.getAttribute('aria-expanded'),
          hidden: document.getElementById('settings-advanced')?.hidden,
          file: (
            document.querySelector('#settings .settings-file') as HTMLElement
          ).checkVisibility(),
          buttons: [...document.querySelectorAll('#settings button')]
            .filter((one) => (one as HTMLElement).checkVisibility())
            .map((one) => one.textContent),
        }),
        null,
      );
      assert.deepEqual(closedAt, {
        expanded: 'false',
        hidden: true,
        file: false,
        // F38: the group Updates' `Check now`, the short screen's one button.
        buttons: ['Check now', 'Advanced (17 more settings)', 'Close'],
      });
      await advanced(l.page);
      await showsText(
        l.page,
        '#settings .settings-file',
        new RegExp(`${l.d.deck.places.configPath}$`),
      );
      const drawn = await readPage(
        l.page,
        () => ({
          keys: [...document.querySelectorAll('#settings .setting')].map(
            (one) => (one as HTMLElement).dataset['key'],
          ),
          groups: [...document.querySelectorAll('#settings .settings-list .settings-group')].map(
            (one) => one.textContent,
          ),
        }),
        null,
      );
      assert.deepEqual(drawn.keys.slice(0, 3), [
        'wezterm.domain',
        'groupPattern',
        'firstRunDoneAfterDays',
      ]);
      assert.equal(drawn.keys.length, 17);
      for (const key of [
        'terminal',
        'ticketUrl',
        'window.keepAlive',
        'window.links',
        'window.updateCheck',
        'window.copyOnSelect',
        'window.oneLineHeader',
        'window.webAddresses',
        'window.envHint',
        'window.sessionHint',
      ]) {
        assert.ok(!drawn.keys.includes(key), `${key} is on the short screen, not in Advanced`);
      }
      assert.deepEqual(drawn.groups, [
        'Starting sessions',
        'The list',
        'Install',
        'Pull requests',
        'Restore',
        'Claude Code',
        'Tickets',
        'The window',
      ]);
      assert.equal(await fieldOf(l.page, 'prRefreshMinutes'), '7');
      assert.equal(
        await partOf(l.page, 'prRefreshMinutes', '.setting-facts'),
        'default 5 · set in the file',
      );
      assert.equal(await partOf(l.page, 'prRefreshMinutes', '.setting-applies'), 'applies at once');
      assert.equal(
        await readPage(
          l.page,
          (at) => (document.querySelector(`${at} input`) as HTMLInputElement | null)?.type,
          row('prRefreshMinutes'),
        ),
        'number',
      );
      assert.equal(
        await partOf(l.page, 'claudeCommand', '.setting-value'),
        JSON.stringify(l.d.standin),
      );
      assert.equal(
        await partOf(l.page, 'claudeCommand', '.setting-applies'),
        'names a program: it is changed in the file only',
      );
      assert.equal(
        await readPage(
          l.page,
          (at) => document.querySelector(`${at} input, ${at} button`),
          row('claudeCommand'),
        ),
        null,
        'no control, no Save',
      );
      assert.equal(
        await partOf(l.page, 'window.port', '.setting-applies'),
        "is the window's port: it is changed in the file only",
      );
      assert.equal(
        await partOf(l.page, 'wezterm.domain', '.setting-applies'),
        'used by the commands at their next run; the window does not use it',
      );
      assert.equal(await keyboardInside(l.page), true, 'the keyboard is in the screen');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'a save, a refusal beside the field, a default: the file follows each, the messages say when it applies',
    async (t) => {
      const l = await launched(t, chromium, { config: { prRefreshMinutes: 7 } });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await advanced(l.page);
      const field = l.page.locator(`${row('prRefreshMinutes')} .setting-control`);
      await field.fill('9');
      await field.press('Enter');
      await messageIs(l.page, 'prRefreshMinutes', 'Saved: it applies at once.');
      assert.equal(configOf(l)['prRefreshMinutes'], 9);
      assert.equal(
        await partOf(l.page, 'prRefreshMinutes', '.setting-facts'),
        'default 5 · set in the file',
      );

      await field.fill('0');
      await l.page.locator(`${row('prRefreshMinutes')} .setting-save`).click();
      await messageIs(l.page, 'prRefreshMinutes', '"prRefreshMinutes" must be a positive integer');
      assert.equal(await fieldOf(l.page, 'prRefreshMinutes'), '0', 'the text stays in the field');
      assert.equal(configOf(l)['prRefreshMinutes'], 9, 'the file as it was');

      const pattern = l.page.locator(`${row('groupPattern')} .setting-control`);
      await pattern.fill('(');
      await pattern.press('Enter');
      await messageIs(l.page, 'groupPattern', /^"groupPattern" is not a valid regular expression/);

      await l.page.locator(`${row('prRefreshMinutes')} .setting-reset`).click();
      await messageIs(l.page, 'prRefreshMinutes', 'Put back to its default: it applies at once.');
      assert.equal(await fieldOf(l.page, 'prRefreshMinutes'), '5');
      assert.equal(Object.hasOwn(configOf(l), 'prRefreshMinutes'), false);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    "the keyboard: the switcher's > settings opens it, the keyboard on Mode; Tab reaches Advanced's button, Enter and Space open and close it; Tab and Shift+Tab stay inside; Enter saves the field it is in; Esc closes and the keyboard goes back where it was",
    { skip: onMac('a Mac selects, copies and pastes with Cmd, not Ctrl') },
    async (t) => {
      const l = await launched(t, chromium);
      l.d.resumable(S1);
      await toZone(l.page, 'list');
      const before = await active(l.page);
      await l.page.keyboard.press('Control+Shift+P');
      await l.page.keyboard.type('> set');
      await showsText(l.page, '#switcher .switcher-offer[data-offer="settings"]', /^Settings/);
      await l.page.keyboard.press('Enter');
      await opened(l.page);
      await until(() => keyboardInside(l.page), 'the keyboard in the screen');
      assert.equal(await active(l.page), '#settings-mode', 'on the first choice, Mode');
      const onAdvanced = (): Promise<boolean> =>
        readPage(
          l.page,
          () => document.activeElement?.classList.contains('settings-advanced-button') === true,
          null,
        );
      for (let i = 0; i < 20 && !(await onAdvanced()); i++) {
        await l.page.keyboard.press('Tab');
      }
      assert.equal(await onAdvanced(), true, 'Tab reaches Advanced');
      const expanded = (): Promise<string | null | undefined> =>
        readPage(
          l.page,
          () =>
            document
              .querySelector('#settings .settings-advanced-button')
              ?.getAttribute('aria-expanded'),
          null,
        );
      await l.page.keyboard.press('Enter');
      assert.equal(await expanded(), 'true', 'Enter opens it');
      await l.page.keyboard.press('Space');
      assert.equal(await expanded(), 'false', 'Space closes it');
      await l.page.keyboard.press('Enter');
      assert.equal(await expanded(), 'true', 'and opens it again');
      const count = await readPage(
        l.page,
        () =>
          document.querySelectorAll('#settings input, #settings select, #settings button').length,
        null,
      );
      for (let i = 0; i < count + 3; i++) {
        await l.page.keyboard.press('Tab');
        assert.equal(await keyboardInside(l.page), true, `Tab ${i + 1} stays inside`);
      }
      for (let i = 0; i < count + 3; i++) {
        await l.page.keyboard.press('Shift+Tab');
        assert.equal(await keyboardInside(l.page), true, `Shift+Tab ${i + 1} stays inside`);
      }
      await l.page.locator(`${row('restoreBatch')} .setting-control`).focus();
      await l.page.keyboard.press('Control+a');
      await l.page.keyboard.type('2');
      await l.page.keyboard.press('Enter');
      await messageIs(l.page, 'restoreBatch', 'Saved: it applies at once.');
      assert.equal(configOf(l)['restoreBatch'], 2);
      await l.page.keyboard.press('Control+Shift+N');
      await showsText(l.page, '#key-message', /^close the settings first \(Esc\)$/);
      await l.page.keyboard.press('Escape');
      await closed(l.page);
      assert.equal(await active(l.page), before, 'the keyboard back where it was');
      // And from the title bar, with the keyboard in the list: back to the list. Advanced is
      // closed again.
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      assert.equal(await expanded(), 'false', 'Advanced is closed at each opening');
      await l.page.keyboard.press('Escape');
      await closed(l.page);
      assert.equal(await active(l.page), before);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    "a save (Enter, Space on Save), a refusal, Default and another window's change move neither the keyboard nor the dialog's scroll; typing goes on",
    { skip: onMac('a Mac selects, copies and pastes with Cmd, not Ctrl') },
    async (t) => {
      const l = await launched(t, chromium, { config: { prRefreshMinutes: 7 } });
      await l.page.setViewportSize({ width: 1000, height: 600 });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await advanced(l.page);
      const field = l.page.locator(`${row('restoreBatch')} .setting-control`);
      await field.focus();
      const where = (page: Page, selector: string): Promise<{ holds: boolean; top: number }> =>
        readPage(
          page,
          (at) => ({
            holds: document.activeElement === document.querySelector(at),
            top: (document.querySelector('#settings .settings-dialog') as HTMLElement).scrollTop,
          }),
          selector,
        );
      const fieldAt = `${row('restoreBatch')} .setting-control`;
      const start = await where(l.page, fieldAt);
      assert.ok(start.holds && start.top > 0, JSON.stringify(start));
      await l.page.keyboard.press('Control+a');
      await l.page.keyboard.type('2');
      await l.page.keyboard.press('Enter');
      await messageIs(l.page, 'restoreBatch', 'Saved: it applies at once.');
      assert.deepEqual(await where(l.page, fieldAt), start, 'after a save');
      await l.page.keyboard.press('Control+a');
      await l.page.keyboard.type('0');
      await l.page.keyboard.press('Enter');
      await messageIs(l.page, 'restoreBatch', '"restoreBatch" must be a positive integer');
      assert.deepEqual(await where(l.page, fieldAt), start, 'after a refusal');
      await l.page.keyboard.type('3'); // the field still has the keyboard: `03`
      assert.equal(await fieldOf(l.page, 'restoreBatch'), '03');
      const saveAt = `${row('restoreBatch')} .setting-save`;
      await l.page.locator(saveAt).focus();
      const onSave = await where(l.page, saveAt);
      await l.page.keyboard.press('Space');
      await messageIs(l.page, 'restoreBatch', 'Saved: it applies at once.');
      assert.deepEqual(await where(l.page, saveAt), onSave, 'after Space on Save');
      const resetAt = `${row('restoreBatch')} .setting-reset`;
      await l.page.locator(resetAt).focus();
      const onReset = await where(l.page, resetAt);
      await l.page.keyboard.press('Enter');
      await messageIs(l.page, 'restoreBatch', 'Put back to its default: it applies at once.');
      assert.deepEqual(await where(l.page, resetAt), onReset, 'after Default');

      const other = await l.page.context().newPage();
      await other.setViewportSize({ width: 1000, height: 600 });
      await other.goto(pageUrl(l.server.port));
      await connection(other, 'open');
      await other.locator('#settings-button').click();
      await opened(other);
      await advanced(other);
      const typingAt = `${row('restoreMinFreeMb')} .setting-control`;
      await other.locator(typingAt).focus();
      await other.keyboard.press('Control+a');
      await other.keyboard.type('20');
      const typing = await where(other, typingAt);
      const pr = l.page.locator(`${row('prRefreshMinutes')} .setting-control`);
      await pr.fill('11');
      await pr.press('Enter');
      await until(async () => (await fieldOf(other, 'prRefreshMinutes')) === '11', 'B follows');
      assert.deepEqual(await where(other, typingAt), typing, "B's keyboard and scroll stay");
      await other.keyboard.type('48');
      assert.equal(await fieldOf(other, 'restoreMinFreeMb'), '2048', 'the typing goes on');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'a text longer than a request carries (4,096 bytes) is refused before it is sent, in words that name the limit and the file; the connection stays',
    async (t) => {
      const l = await launched(t, chromium);
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await advanced(l.page);
      const before = readFileSync(l.d.deck.places.configPath, 'utf8');
      const field = l.page.locator(`${row('groupPattern')} .setting-control`);
      await field.fill('a'.repeat(5001));
      await field.press('Enter');
      await messageIs(
        l.page,
        'groupPattern',
        'Longer than the window sends (4,096 bytes as UTF-8): change it in the file by hand.',
      );
      await connection(l.page, 'open');
      assert.equal(readFileSync(l.d.deck.places.configPath, 'utf8'), before);
      // 4,096 bytes are sent: the server takes it.
      await field.fill('a'.repeat(4096));
      await field.press('Enter');
      await messageIs(l.page, 'groupPattern', 'Saved: it applies at once.');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'text typed and not saved holds nothing back once the screen is closed: a reload in another dialog passes',
    async (t) => {
      const l = await launched(t, chromium);
      l.d.resumable(S1);
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await advanced(l.page);
      await l.page.locator(`${row('restoreBatch')} .setting-control`).fill('9');
      await l.page.keyboard.press('Escape');
      await closed(l.page);
      await toZone(l.page, 'list');
      await until(
        async () =>
          (await readPage(
            l.page,
            () => document.querySelector('#list [data-selected="true"]'),
            null,
          )) !== null,
        'a row selected',
      );
      await l.page.keyboard.press('l');
      await until(
        async () =>
          (await readPage(l.page, () => document.getElementById('editor')?.hidden, null)) === false,
        'the label dialog',
      );
      const loaded = l.page.waitForEvent('load', { timeout: 15_000 });
      await l.page.keyboard.press('F5');
      await loaded;
      await connection(l.page, 'open');
      assert.deepEqual(
        l.problems.filter((line) => !/reload/i.test(line)),
        [],
      );
    },
  );

  await t.test(
    'Esc closes the top layer only: the key help over the screen first, then the screen',
    async (t) => {
      const l = await launched(t, chromium);
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      const helpShown = (): Promise<boolean> =>
        readPage(l.page, () => document.getElementById('help')?.hidden === false, null);
      await l.page.keyboard.press('Control+Shift+H');
      await until(helpShown, 'the key help over the screen');
      await l.page.keyboard.press('Escape');
      await until(async () => !(await helpShown()), 'the help closed');
      assert.equal(await shown(l.page), true, 'the screen stays');
      await l.page.keyboard.press('Escape');
      await closed(l.page);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'the line under a field goes when its text changes; Save with nothing changed sends nothing; a value with a line break is shown as text, changed in the file',
    async (t) => {
      const l = await launched(t, chromium, {
        config: { groupPattern: '^a\nb', window: { links: 'edge' } },
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await advanced(l.page);
      const before = readFileSync(l.d.deck.places.configPath, 'utf8');
      // Nothing changed: no request, the file as it was (restoreBatch is not in it).
      const batch = l.page.locator(`${row('restoreBatch')} .setting-control`);
      await batch.press('Enter');
      await messageIs(l.page, 'restoreBatch', 'Nothing changed, nothing saved.');
      assert.equal(readFileSync(l.d.deck.places.configPath, 'utf8'), before);
      // The line goes when the field changes.
      await batch.fill('2');
      assert.equal(await partOf(l.page, 'restoreBatch', '.setting-message'), '');
      await batch.press('Enter');
      await messageIs(l.page, 'restoreBatch', 'Saved: it applies at once.');
      await batch.press('3');
      assert.equal(await partOf(l.page, 'restoreBatch', '.setting-message'), '');
      // groupPattern holds a line break: text, a plain line, no field and no Save to write it.
      assert.equal(await partOf(l.page, 'groupPattern', '.setting-value'), JSON.stringify('^a\nb'));
      assert.equal(
        await partOf(l.page, 'groupPattern', '.setting-note'),
        'holds a line break or a control character, which this field cannot show: change it in the file while it does',
      );
      const visible = await readPage(
        l.page,
        (at) =>
          [...document.querySelectorAll(`${at} input, ${at} button`)].filter((one) =>
            (one as HTMLElement).checkVisibility(),
          ).length,
        row('groupPattern'),
      );
      assert.equal(visible, 0);
      assert.equal(configOf(l)['groupPattern'], '^a\nb');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'every theme, light and dark, each colour theme: the texts of the screen hold 4.5 : 1 against their ground',
    async (t) => {
      const l = await launched(t, chromium);
      // A hand edit the running server does not use yet: Advanced's line for it.
      writeFileSync(
        l.d.deck.places.configPath,
        JSON.stringify({ ...configOf(l), restoreMinFreeMb: 2048 }),
      );
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      const ticket = l.page.locator(shortControl('ticketUrl'));
      await ticket.fill('nope');
      await ticket.press('Enter');
      await shortSays(l.page, 'ticketUrl', /^"ticketUrl" must be/);
      // The sandbox's file holds `edge` (its Edge is a stub that records links).
      await l.page.locator(shortControl('window.links')).selectOption('default');
      await shortSays(l.page, 'window.links', 'Saved.');
      await advanced(l.page);
      const refused = l.page.locator(`${row('restoreBatch')} .setting-control`);
      await refused.fill('0');
      await refused.press('Enter');
      await messageIs(l.page, 'restoreBatch', '"restoreBatch" must be a positive integer');
      const combinations: { scheme: 'light' | 'dark'; palette: string }[] = [
        ...PALETTES.light.map((palette) => ({ scheme: 'light' as const, palette })),
        ...PALETTES.dark.map((palette) => ({ scheme: 'dark' as const, palette })),
      ];
      for (const { scheme, palette } of combinations) {
        await l.page.evaluate(
          ({ scheme, palette }) => {
            const html = document.documentElement;
            html.dataset['theme'] = scheme;
            const name = scheme === 'light' ? 'paletteLight' : 'paletteDark';
            if (palette === 'default') delete html.dataset[name];
            else html.dataset[name] = palette;
          },
          { scheme, palette },
        );
        const pairs = await readPage(
          l.page,
          (at) => {
            /** The first ground behind `element` that is not transparent. */
            const ground = (element: Element): string => {
              for (let e: Element | null = element; e !== null; e = e.parentElement) {
                const colour = getComputedStyle(e).backgroundColor;
                if (colour !== 'rgba(0, 0, 0, 0)' && colour !== 'transparent') return colour;
              }
              return getComputedStyle(document.body).backgroundColor;
            };
            const selectors = [
              '#settings .settings-heading',
              `${at.ticket} .short-label`,
              `${at.ticket} .short-control`,
              `${at.ticket} .short-message`,
              `${at.ticket} .short-hint`,
              `${at.links} .short-message`,
              `${at.keepAlive} .short-mark-text`,
              '#settings .settings-advanced-button',
              '#settings .settings-file',
              '#settings .settings-path',
              '#settings .settings-copy',
              '#settings .settings-help',
              '#settings .settings-group',
              `${at.refused} .setting-key`,
              `${at.refused} .setting-meaning`,
              `${at.refused} .setting-control`,
              `${at.refused} .setting-facts`,
              `${at.refused} .setting-applies`,
              `${at.refused} .setting-message`,
              `${at.refused} .setting-reset`,
              `${at.refused} .setting-save`,
              `${at.pending} .setting-pending`,
              `${at.shown} .setting-value`,
              '#settings .settings-close',
              '#settings-button',
            ];
            return selectors.map((selector) => {
              const element = document.querySelector(selector);
              return element === null
                ? { selector, fg: 'missing', bg: 'missing' }
                : { selector, fg: getComputedStyle(element).color, bg: ground(element) };
            });
          },
          {
            refused: row('restoreBatch'),
            pending: row('restoreMinFreeMb'),
            shown: row('claudeCommand'),
            ticket: short('ticketUrl'),
            links: short('window.links'),
            keepAlive: short('window.keepAlive'),
          },
        );
        for (const { selector, fg, bg } of pairs) {
          assert.notEqual(fg, 'missing', `${selector} is drawn`);
          assert.ok(
            contrast(fg, bg) >= 4.5,
            `${scheme} ${palette}: ${selector} ${fg} on ${bg} is ${contrast(fg, bg).toFixed(2)} : 1`,
          );
        }
      }
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'a small window: the dialog stays inside it and scrolls inside itself to its last setting',
    async (t) => {
      const l = await launched(t, chromium);
      await l.page.setViewportSize({ width: 420, height: 320 });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await advanced(l.page);
      const box = await readPage(
        l.page,
        () => {
          const dialog = document.querySelector('#settings .settings-dialog') as HTMLElement;
          const rect = dialog.getBoundingClientRect();
          return {
            top: rect.top,
            left: rect.left,
            right: rect.right,
            bottom: rect.bottom,
            scrolls: dialog.scrollHeight > dialog.clientHeight,
            wide: dialog.scrollWidth > dialog.clientWidth,
            width: innerWidth,
            height: innerHeight,
          };
        },
        null,
      );
      assert.ok(box.top >= 0 && box.left >= 0, JSON.stringify(box));
      assert.ok(box.right <= box.width && box.bottom <= box.height, JSON.stringify(box));
      assert.equal(box.scrolls, true, 'it scrolls inside itself');
      assert.equal(box.wide, false, 'nothing is wider than it');
      const last = l.page.locator(`${row('ticketRefreshMinutes')} .setting-control`);
      await last.scrollIntoViewIfNeeded();
      await last.fill('20');
      const save = l.page.locator(`${row('ticketRefreshMinutes')} .setting-save`);
      await save.scrollIntoViewIfNeeded();
      await save.click();
      await messageIs(l.page, 'ticketRefreshMinutes', /^Saved/);
      const close = l.page.locator('#settings .settings-close');
      await close.scrollIntoViewIfNeeded();
      assert.equal(await close.isVisible(), true, 'the dialog scrolls to its end');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'text as text: a value with markup, a very long one and a right-to-left one are shown and edited as they are',
    async (t) => {
      const markup = '<img src=x onerror="document.title=1">';
      const rtl = 'שלום-[0-9]+';
      const long = `https://tickets.example.com/${'a'.repeat(1900)}/`;
      const l = await launched(t, chromium, {
        config: {
          groupPattern: `${markup}|${rtl}`,
          ticketStatus: [{ match: long, command: [markup, '{key}'] }],
        },
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await advanced(l.page);
      assert.equal(await fieldOf(l.page, 'groupPattern'), `${markup}|${rtl}`);
      const shownValue = await partOf(l.page, 'ticketStatus', '.setting-value');
      assert.equal(shownValue, JSON.stringify([{ match: long, command: [markup, '{key}'] }]));
      assert.equal(
        await readPage(l.page, () => document.querySelectorAll('#settings img').length, null),
        0,
        'no markup was made',
      );
      const wide = await readPage(
        l.page,
        () => {
          const dialog = document.querySelector('#settings .settings-dialog') as HTMLElement;
          return dialog.scrollWidth > dialog.clientWidth;
        },
        null,
      );
      assert.equal(wide, false, 'a long value wraps inside the dialog');
      const field = l.page.locator(`${row('groupPattern')} .setting-control`);
      await field.fill(`${rtl}|x`);
      await field.press('Enter');
      await messageIs(l.page, 'groupPattern', /^Saved/);
      assert.equal(configOf(l)['groupPattern'], `${rtl}|x`);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'a second window of the same server: its open screen follows a change made in the first; a field it is editing keeps its text',
    async (t) => {
      const l = await launched(t, chromium, { config: { prRefreshMinutes: 7 } });
      const other = await l.page.context().newPage();
      await other.goto(pageUrl(l.server.port));
      await connection(other, 'open');
      for (const page of [l.page, other]) {
        await page.locator('#settings-button').click();
        await opened(page);
        await advanced(page);
      }
      const typing = other.locator(`${row('restoreBatch')} .setting-control`);
      await typing.fill('4');
      const field = l.page.locator(`${row('prRefreshMinutes')} .setting-control`);
      await field.fill('11');
      await field.press('Enter');
      await messageIs(l.page, 'prRefreshMinutes', 'Saved: it applies at once.');
      await until(
        async () => (await fieldOf(other, 'prRefreshMinutes')) === '11',
        'the second window follows',
      );
      assert.equal(await fieldOf(other, 'restoreBatch'), '4', 'its own typing stays');
      // Opened again, the second window reads the file as it is now.
      await other.keyboard.press('Escape');
      await closed(other);
      writeFileSync(
        l.d.deck.places.configPath,
        JSON.stringify({ ...configOf(l), restoreMinFreeMb: 2048 }),
      );
      await other.locator('#settings-button').click();
      await opened(other);
      await advanced(other);
      await until(
        async () => (await fieldOf(other, 'restoreMinFreeMb')) === '2048',
        'the hand edit',
      );
      assert.equal(await fieldOf(other, 'restoreBatch'), '3', 'nothing typed before stays');
      assert.equal(
        await partOf(other, 'restoreMinFreeMb', '.setting-pending'),
        'applies after the window restarts: the window uses 4096 until then',
      );
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'a broken file: the screen says at its top what doctor says and that it is mended by hand first; a pick on the short screen and a save in Advanced are refused and the file stays as it was',
    async (t) => {
      const l = await launched(t, chromium);
      const broken = '{ "prRefreshMinutes": 7, }';
      writeFileSync(l.d.deck.places.configPath, broken);
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await showsText(
        l.page,
        '#settings .settings-problem-text',
        new RegExp(
          `^${l.d.deck.places.configPath.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}: not valid JSON`,
        ),
      );
      await showsText(l.page, '#settings .settings-problem-mend', /by hand first/);
      // A pick on the short screen is refused: its words beside it, the switch as it was.
      const keepAlive = l.page.locator(shortControl('window.keepAlive'));
      const was = await keepAlive.isChecked();
      await keepAlive.click();
      await shortSays(
        l.page,
        'window.keepAlive',
        /mend the file by hand first: nothing was changed$/,
      );
      assert.equal(await keepAlive.isChecked(), was, 'the switch shows the value in use again');
      await advanced(l.page);
      const field = l.page.locator(`${row('prRefreshMinutes')} .setting-control`);
      await field.fill('9');
      await field.press('Enter');
      await messageIs(
        l.page,
        'prRefreshMinutes',
        /mend the file by hand first: nothing was changed$/,
      );
      assert.equal(readFileSync(l.d.deck.places.configPath, 'utf8'), broken);
      assert.deepEqual(l.problems, []);
    },
  );
  await t.test(
    'the short screen (F39): four groups, twelve controls (F38: Updates; #184: Copy on select; Web addresses in replies; the shell startup file hint; #236: Tell sessions about skydeck doctor) under plain labels, each showing the file’s value; a hint only under nine (#204: Mode); `after a restart` beside Keep WSL running; no Save, no Default, no line about the default, the file or when a change applies',
    async (t) => {
      const l = await launched(t, chromium, {
        config: {
          ticketUrl: 'https://tickets.example.com/browse/{key}',
          terminal: 'wezterm',
          window: { links: 'edge', keepAlive: 'off' },
        },
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      const screen = await readPage(
        l.page,
        () =>
          [...document.querySelectorAll('#settings .settings-short-group')].map((group) => ({
            group: group.querySelector('.settings-group')?.textContent,
            rows: [...group.querySelectorAll('.short-setting:not([data-part])')].map((one) => {
              const control = one.querySelector('select, input') as
                HTMLSelectElement | HTMLInputElement;
              const visible = (selector: string): string[] =>
                [...one.querySelectorAll(selector)]
                  .filter((part) => (part as HTMLElement).checkVisibility())
                  .map((part) => part.textContent ?? '');
              return {
                label: one.querySelector('label')?.textContent,
                labelled: (one.querySelector('label') as HTMLLabelElement).control === control,
                control:
                  control instanceof HTMLSelectElement
                    ? [...control.options].map((option) => option.textContent)
                    : `${control.type}${control.getAttribute('role') === 'switch' ? ' switch' : ''}`,
                value:
                  control instanceof HTMLInputElement && control.type === 'checkbox'
                    ? control.checked
                    : control.value,
                hint: visible('.short-hint'),
                mark: visible('.short-mark'),
              };
            }),
          })),
        null,
      );
      assert.deepEqual(screen, [
        {
          group: 'Appearance',
          rows: [
            {
              label: 'Mode',
              labelled: true,
              control: ['Auto', 'Light', 'Dark'],
              value: 'system',
              hint: ['Claude Code follows it only with /theme set to Auto.'],
              mark: [],
            },
            {
              label: 'Colour theme',
              labelled: true,
              control: ['Default', 'Iris', 'Fomalhaut'],
              value: 'default',
              hint: ['Light and dark each keep their own.'],
              mark: [],
            },
          ],
        },
        {
          group: 'Links',
          rows: [
            {
              label: 'Open links in',
              labelled: true,
              control: ['The default browser', 'Edge'],
              value: 'edge',
              hint: [],
              mark: [],
            },
            {
              // "links" by default (not in the sandbox's file).
              label: 'Web addresses in replies',
              labelled: true,
              control: ['As links', 'As plain text'],
              value: 'links',
              hint: ['In sessions started after a change.'],
              mark: [],
            },
            {
              label: 'Ticket address',
              labelled: true,
              control: 'text',
              value: 'https://tickets.example.com/browse/{key}',
              hint: ['With {key} where the ticket key goes. Empty: no link.'],
              mark: [],
            },
          ],
        },
        {
          group: 'The window',
          rows: [
            {
              label: 'Keep WSL running',
              labelled: true,
              control: 'checkbox switch',
              value: false,
              hint: [],
              mark: ['after a restart'],
            },
            {
              label: 'Typed commands start sessions in',
              labelled: true,
              control: ['That terminal', 'A WezTerm tab', 'The window'],
              value: 'wezterm',
              hint: ['skydeck resume, new and restore, typed in a terminal.'],
              mark: [],
            },
            {
              // Issue #184: on by default (not in the sandbox's file).
              label: 'Copy on select',
              labelled: true,
              control: 'checkbox switch',
              value: true,
              hint: ['In a session’s terminal; Ctrl+Shift+C copies either way.'],
              mark: [],
            },
            {
              // Off by default (not in the sandbox's file).
              label: 'One-line header',
              labelled: true,
              control: 'checkbox switch',
              value: false,
              hint: ['The session’s header in one line.'],
              mark: [],
            },
            {
              // On by default (not in the sandbox's file).
              label: 'Shell startup file hint',
              labelled: true,
              control: 'checkbox switch',
              value: true,
              hint: ["A bar when one is newer than the window's environment."],
              mark: [],
            },
            {
              // Issue #236: on by default (not in the sandbox's file).
              label: 'Tell sessions about skydeck doctor',
              labelled: true,
              control: 'checkbox switch',
              value: true,
              hint: ['One line of context when a session starts in the window.'],
              mark: [],
            },
          ],
        },
        {
          // F38: the check for a newer skydeck (off in the sandbox), its extra block after it.
          group: 'Updates',
          rows: [
            {
              label: 'Check for updates',
              labelled: true,
              control: ['Off', 'Every 15 minutes', 'Every hour', 'Every day'],
              value: 'off',
              hint: [],
              mark: [],
            },
          ],
        },
      ]);
      const words = await readPage(
        l.page,
        () =>
          [...document.querySelectorAll('#settings .settings-dialog *')]
            .filter(
              (one) =>
                !document.getElementById('settings-advanced')?.contains(one) &&
                one.closest('select') === null &&
                (one as HTMLElement).checkVisibility() &&
                [...one.childNodes].some(
                  (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
                ),
            )
            .map((one) => one.textContent ?? '')
            .join(' | '),
        null,
      );
      assert.doesNotMatch(words, /\bSave\b|\bdefault\b|the file|applies|config\.json/i, words);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'each of the short screen’s keys is saved as it is picked and ends in the file: a choice and the switch at once (how often updates are checked, each of its four values), the ticket address on Enter and when it is left; an unchanged text sends nothing; a refused address keeps its text, shows the reason and changes nothing',
    async (t) => {
      const l = await launched(t, chromium, {
        config: { ticketUrl: 'https://t.example.com/{key}' },
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      const sets = await countSets(l.page);
      const windowOf = (): Record<string, unknown> =>
        (configOf(l)['window'] ?? {}) as Record<string, unknown>;

      // The sandbox's file holds `edge` (its Edge is a stub that records links).
      await l.page.locator(shortControl('window.links')).selectOption('default');
      await shortSays(l.page, 'window.links', 'Saved.');
      assert.equal(windowOf()['links'], 'default');

      await l.page.locator(shortControl('terminal')).selectOption('window');
      await shortSays(l.page, 'terminal', 'Saved.');
      assert.equal(configOf(l)['terminal'], 'window');

      await l.page.locator(shortControl('window.keepAlive')).click();
      await shortSays(l.page, 'window.keepAlive', 'Saved.');
      assert.equal(windowOf()['keepAlive'], 'wsl');
      await l.page.locator(shortControl('window.keepAlive')).click();
      await shortSays(l.page, 'window.keepAlive', 'Saved.');
      assert.equal(windowOf()['keepAlive'], 'off');
      assert.equal(await sets(), 4);

      // The text: unchanged, nothing is sent, on Enter or when it is left.
      const ticket = l.page.locator(shortControl('ticketUrl'));
      await ticket.focus();
      await ticket.press('Enter');
      await l.page.locator(shortControl('terminal')).focus();
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await sets(), 4, 'an unchanged text sends nothing');

      // Enter saves it.
      await ticket.fill('https://tickets.example.com/{key}');
      await ticket.press('Enter');
      await shortSays(l.page, 'ticketUrl', 'Saved.');
      assert.equal(configOf(l)['ticketUrl'], 'https://tickets.example.com/{key}');
      assert.equal(await active(l.page), '#settings-key-ticketUrl', 'the keyboard stays');

      // A refusal: the reason beside it, the text kept, the file as it was; left again, the same
      // text is not sent again.
      const before = readFileSync(l.d.deck.places.configPath, 'utf8');
      await ticket.fill('tickets.example.com/{key}');
      await ticket.press('Enter');
      await shortSays(l.page, 'ticketUrl', /^"ticketUrl" must be null or an http or https address/);
      assert.equal(await ticket.inputValue(), 'tickets.example.com/{key}', 'the text stays');
      assert.equal(readFileSync(l.d.deck.places.configPath, 'utf8'), before, 'nothing changed');
      const refusedAt = await sets();
      await l.page.locator(shortControl('terminal')).focus();
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await sets(), refusedAt, 'the refused text is not sent again when left');

      // Leaving it saves it: an empty one is no link.
      await ticket.fill('');
      await l.page.locator(shortControl('terminal')).focus();
      await shortSays(l.page, 'ticketUrl', 'Saved.');
      assert.equal(Object.hasOwn(configOf(l), 'ticketUrl'), true);
      assert.equal(configOf(l)['ticketUrl'], null);

      // F38: how often the check is made, each value saved at once (off in the sandbox; no check
      // runs in it, as no checkout is named).
      for (const value of ['15min', 'hourly', 'daily', 'off']) {
        const saved = await sets();
        await l.page.locator(shortControl('window.updateCheck')).selectOption(value);
        const deadline = performance.now() + 20_000;
        while (windowOf()['updateCheck'] !== value) {
          assert.ok(performance.now() < deadline, `${value} is not in the file`);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await shortSays(l.page, 'window.updateCheck', 'Saved.');
        assert.equal(await sets(), saved + 1, value);
      }

      // The shell startup file hint: on by default; the switch saves "off", then "on" again.
      for (const value of ['off', 'on']) {
        const saved = await sets();
        await l.page.locator(shortControl('window.envHint')).click();
        const deadline = performance.now() + 20_000;
        while (windowOf()['envHint'] !== value) {
          assert.ok(performance.now() < deadline, `${value} is not in the file`);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await shortSays(l.page, 'window.envHint', 'Saved.');
        assert.equal(await sets(), saved + 1, value);
      }

      // Issue #236, telling sessions about skydeck doctor: on by default; the switch saves
      // "off", then "on" again.
      for (const value of ['off', 'on']) {
        const saved = await sets();
        await l.page.locator(shortControl('window.sessionHint')).click();
        const deadline = performance.now() + 20_000;
        while (windowOf()['sessionHint'] !== value) {
          assert.ok(performance.now() < deadline, `${value} is not in the file`);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await shortSays(l.page, 'window.sessionHint', 'Saved.');
        assert.equal(await sets(), saved + 1, value);
      }
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'a value the running server does not use yet is marked `after a restart`: a hand edit of Open links in, until the file holds what the server uses again; a second window follows a pick',
    async (t) => {
      const l = await launched(t, chromium);
      const other = await l.page.context().newPage();
      await other.goto(pageUrl(l.server.port));
      await connection(other, 'open');
      // The sandbox's file holds `edge`, which the server uses; a hand edit to `default`.
      const config = configOf(l);
      writeFileSync(
        l.d.deck.places.configPath,
        JSON.stringify({
          ...config,
          window: { ...(config['window'] as Record<string, unknown>), links: 'default' },
        }),
      );
      for (const page of [l.page, other]) {
        await page.locator('#settings-button').click();
        await opened(page);
      }
      const mark = (page: Page): Promise<string[]> =>
        readPage(
          page,
          (at) =>
            [...document.querySelectorAll(`${at} .short-mark`)]
              .filter((one) => (one as HTMLElement).checkVisibility())
              .map((one) => one.textContent ?? ''),
          short('window.links'),
        );
      assert.deepEqual(
        await mark(l.page),
        ['after a restart: still “Edge” until then'],
        'the hand edit: the value in use, in the choice’s words',
      );
      assert.equal(await l.page.locator(shortControl('window.links')).inputValue(), 'default');
      // Picked back to the value the server uses, saved at once: no mark; the other window follows.
      await l.page.locator(shortControl('window.links')).selectOption('edge');
      await shortSays(l.page, 'window.links', 'Saved.');
      assert.deepEqual(await mark(l.page), []);
      await until(
        async () => (await other.locator(shortControl('window.links')).inputValue()) === 'edge',
        'the second window follows',
      );
      assert.deepEqual(await mark(other), []);
      assert.deepEqual(l.problems, []);
    },
  );
  await t.test(
    'Esc is the way out without saving: a ticket address typed and not saved is dropped, nothing is sent, the next opening shows the file’s; left by a click on Close it is saved, and a refusal then goes to the key bar',
    async (t) => {
      const l = await launched(t, chromium, {
        config: { ticketUrl: 'https://t.example.com/{key}' },
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      const sets = await countSets(l.page);
      const before = readFileSync(l.d.deck.places.configPath, 'utf8');
      const ticket = l.page.locator(shortControl('ticketUrl'));
      await ticket.fill('https://other.example.com/{key}');
      await l.page.keyboard.press('Escape');
      await closed(l.page);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await sets(), 0, 'nothing is sent');
      assert.equal(readFileSync(l.d.deck.places.configPath, 'utf8'), before, 'the file as it was');
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      assert.equal(await ticket.inputValue(), 'https://t.example.com/{key}', "the file's value");

      // A click on Close leaves the field: a good text is saved.
      await ticket.fill('https://tickets.example.com/{key}');
      await l.page.locator('#settings .settings-close').click();
      await closed(l.page);
      await until(
        async () => configOf(l)['ticketUrl'] === 'https://tickets.example.com/{key}',
        'saved at Close',
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(
        await shownText(l.page, '#key-message'),
        '',
        'a save at Close that worked says nothing',
      );
      // The next opening, its answer held back: leaving the field before the answer came sends
      // the saved text nothing again.
      await holdBack(l.page, 'settings', 500);
      const afterSave = await sets();
      await l.page.locator('#settings-button').click();
      await ticket.focus();
      await l.page.keyboard.press('Tab');
      await opened(l.page);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await sets(), afterSave, 'the text saved at Close is not sent again');
      assert.equal(await ticket.inputValue(), 'https://tickets.example.com/{key}');
      // A refused one: the key bar says so, the file unchanged.
      const saved = readFileSync(l.d.deck.places.configPath, 'utf8');
      await ticket.fill('nope');
      await l.page.locator('#settings .settings-close').click();
      await closed(l.page);
      await showsText(
        l.page,
        '#key-message',
        /^Ticket address was not saved: "ticketUrl" must be null or an http or https address/,
      );
      assert.equal(readFileSync(l.d.deck.places.configPath, 'utf8'), saved, 'nothing changed');
      // The next opening shows the file's value, not the refused text, and leaving it sends
      // nothing.
      const afterRefusal = await sets();
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      assert.equal(await ticket.inputValue(), 'https://tickets.example.com/{key}', "the file's");
      await ticket.focus();
      await l.page.keyboard.press('Tab');
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await sets(), afterRefusal, 'nothing sent');
      assert.deepEqual(l.problems, []);
    },
  );
  await t.test(
    'a change made while an answer waits: Enter then Tab, or Enter twice, in Ticket address, and a choice picked B, A or B, A, B, end in the file and in `Saved.`; with a broken file, two picks ending on the value in use end in the refusal',
    async (t) => {
      const l = await launched(t, chromium, {
        config: { ticketUrl: 'https://t.example.com/{key}' },
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await holdBack(l.page, 'setting-set', 200);
      const sets = await countSets(l.page);
      const ticket = l.page.locator(shortControl('ticketUrl'));
      for (const [address, second] of [
        ['https://one.example.com/{key}', 'Tab'],
        ['https://two.example.com/{key}', 'Enter'],
      ] as const) {
        await ticket.focus();
        await ticket.fill(address);
        await l.page.keyboard.press('Enter');
        await l.page.keyboard.press(second);
        await shortSays(l.page, 'ticketUrl', 'Saved.');
        assert.equal(configOf(l)['ticketUrl'], address, `Enter then ${second}`);
      }
      const terminal = l.page.locator(shortControl('terminal'));
      for (const [picks, end] of [
        [['wezterm', 'window'], 'window'],
        [['here', 'wezterm', 'here'], 'here'],
      ] as const) {
        for (const pick of picks) await terminal.selectOption(pick);
        await shortSays(l.page, 'terminal', 'Saved.');
        await until(async () => configOf(l)['terminal'] === end, `${picks.join(', ')} ends ${end}`);
        assert.equal(await terminal.inputValue(), end);
      }
      assert.ok((await sets()) >= 5, `each change sent: ${await sets()}`);

      // A broken file refuses the first of two picks, the second being the value in use: the
      // refusal is the outcome, the control shows the value in use.
      writeFileSync(l.d.deck.places.configPath, '{ "terminal": "here", }');
      const keepAlive = l.page.locator(shortControl('window.keepAlive'));
      const was = await keepAlive.isChecked();
      await keepAlive.click();
      await keepAlive.click();
      await shortSays(
        l.page,
        'window.keepAlive',
        /mend the file by hand first: nothing was changed$/,
      );
      assert.equal(await keepAlive.isChecked(), was);
      const links = l.page.locator(shortControl('window.links'));
      const in_use = await links.inputValue();
      await links.selectOption(in_use === 'edge' ? 'default' : 'edge');
      await links.selectOption(in_use);
      await shortSays(l.page, 'window.links', /mend the file by hand first: nothing was changed$/);
      assert.equal(await links.inputValue(), in_use);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'the window losing the focus (a blur while the field stays the active element) saves nothing; leaving the field then saves it',
    async (t) => {
      const l = await launched(t, chromium, {
        config: { ticketUrl: 'https://t.example.com/{key}' },
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      const sets = await countSets(l.page);
      const before = readFileSync(l.d.deck.places.configPath, 'utf8');
      const ticket = l.page.locator(shortControl('ticketUrl'));
      await ticket.fill('https://half.example.com/{key}');
      await ticket.evaluate((field) => field.dispatchEvent(new FocusEvent('blur')));
      assert.equal(await active(l.page), '#settings-key-ticketUrl', 'still the active element');
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await sets(), 0, 'nothing is sent');
      assert.equal(readFileSync(l.d.deck.places.configPath, 'utf8'), before);
      assert.equal(await ticket.inputValue(), 'https://half.example.com/{key}', 'the text stays');
      await l.page.keyboard.press('Tab');
      await shortSays(l.page, 'ticketUrl', 'Saved.');
      assert.equal(configOf(l)['ticketUrl'], 'https://half.example.com/{key}');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'another window’s change keeps a ticket address being typed; an address longer than a request carries is refused before it is sent; Tab and Shift+Tab wrap with Advanced closed',
    async (t) => {
      const l = await launched(t, chromium, {
        config: { ticketUrl: 'https://t.example.com/{key}' },
      });
      const other = await l.page.context().newPage();
      await other.goto(pageUrl(l.server.port));
      await connection(other, 'open');
      for (const page of [l.page, other]) {
        await page.locator('#settings-button').click();
        await opened(page);
      }
      const typing = other.locator(shortControl('ticketUrl'));
      await typing.fill('https://typing.example.com/{key}');
      await l.page.locator(shortControl('window.links')).selectOption('default');
      await shortSays(l.page, 'window.links', 'Saved.');
      await until(
        async () => (await other.locator(shortControl('window.links')).inputValue()) === 'default',
        'the other window follows',
      );
      assert.equal(
        await typing.inputValue(),
        'https://typing.example.com/{key}',
        'its typing stays',
      );

      const sets = await countSets(l.page);
      const before = readFileSync(l.d.deck.places.configPath, 'utf8');
      const ticket = l.page.locator(shortControl('ticketUrl'));
      await ticket.fill(`https://long.example.com/${'a'.repeat(5000)}/{key}`);
      await ticket.press('Enter');
      await shortSays(
        l.page,
        'ticketUrl',
        'Longer than the window sends (4,096 bytes as UTF-8): change it in the file by hand.',
      );
      await l.page.locator(shortControl('terminal')).focus();
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await sets(), 0, 'not sent, at Enter nor when left');
      assert.equal(readFileSync(l.d.deck.places.configPath, 'utf8'), before);

      await l.page.locator('#settings .settings-close').focus();
      await l.page.keyboard.press('Tab');
      assert.equal(await active(l.page), '#settings-mode', 'Tab on Close: back to Mode');
      await l.page.keyboard.press('Shift+Tab');
      assert.equal(
        await readPage(
          l.page,
          () => document.activeElement?.classList.contains('settings-close') === true,
          null,
        ),
        true,
        'Shift+Tab on Mode: Close',
      );
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'the first answer of a later opening keeps a text typed before it came; a field not typed in takes the file’s value and sends nothing when left',
    async (t) => {
      const l = await launched(t, chromium, {
        config: { ticketUrl: 'https://t.example.com/{key}' },
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await l.page.keyboard.press('Escape');
      await closed(l.page);
      // Changed behind the screen's back, so the answer brings a new value.
      writeFileSync(
        l.d.deck.places.configPath,
        JSON.stringify({ ...configOf(l), ticketUrl: 'https://file.example.com/{key}' }),
      );
      await holdBack(l.page, 'settings', 800);
      const sets = await countSets(l.page);
      const ticket = l.page.locator(shortControl('ticketUrl'));
      await l.page.locator('#settings-button').click();
      await ticket.fill('https://early.example.com/{key}');
      await opened(l.page);
      assert.equal(await ticket.inputValue(), 'https://early.example.com/{key}', 'kept');
      await l.page.keyboard.press('Tab');
      await shortSays(l.page, 'ticketUrl', 'Saved.');
      assert.equal(configOf(l)['ticketUrl'], 'https://early.example.com/{key}');
      assert.equal(await sets(), 1);

      // Not typed in: the answer draws the file's value, and leaving the field sends nothing.
      await l.page.keyboard.press('Escape');
      await closed(l.page);
      writeFileSync(
        l.d.deck.places.configPath,
        JSON.stringify({ ...configOf(l), ticketUrl: 'https://again.example.com/{key}' }),
      );
      await l.page.locator('#settings-button').click();
      await ticket.focus();
      await opened(l.page);
      assert.equal(await ticket.inputValue(), 'https://again.example.com/{key}', "the file's");
      await l.page.keyboard.press('Tab');
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await sets(), 1, 'nothing more sent');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'Keep WSL running while its change waits for a restart: the mark says the value in use in the switch’s words, both ways; back to the value in use, `after a restart` alone',
    async (t) => {
      const mark = (page: Page): Promise<string> =>
        readPage(
          page,
          (at) => document.querySelector(`${at} .short-mark`)?.textContent ?? '',
          short('window.keepAlive'),
        );
      // The sandbox's server runs with `off`.
      const off = await launched(t, chromium);
      await off.page.locator('#settings-button').click();
      await opened(off.page);
      const offSwitch = off.page.locator(shortControl('window.keepAlive'));
      assert.equal(await mark(off.page), 'after a restart');
      await offSwitch.click();
      await shortSays(off.page, 'window.keepAlive', 'Saved.');
      assert.equal(await mark(off.page), 'after a restart: still off until then');
      await offSwitch.click();
      await shortSays(off.page, 'window.keepAlive', 'Saved.');
      assert.equal(await mark(off.page), 'after a restart');
      assert.deepEqual(off.problems, []);

      // A server started with `wsl` (its keep-alive fails in the sandbox, as in shell.test.ts).
      const on = await launched(t, chromium, { window: { keepAlive: 'wsl' } });
      await on.page.locator('#settings-button').click();
      await opened(on.page);
      const onSwitch = on.page.locator(shortControl('window.keepAlive'));
      assert.equal(await onSwitch.isChecked(), true);
      await onSwitch.click();
      await shortSays(on.page, 'window.keepAlive', 'Saved.');
      assert.equal(await mark(on.page), 'after a restart: still on until then');
    },
  );
  await t.test(
    'a long running ticket address waiting for a restart: its mark wraps beside the field, the dialog does not scroll sideways',
    async (t) => {
      const long = `https://tickets.example.com/${'a'.repeat(400)}/{key}`;
      const l = await launched(t, chromium, { config: { ticketUrl: long } });
      writeFileSync(
        l.d.deck.places.configPath,
        JSON.stringify({ ...configOf(l), ticketUrl: 'https://short.example.com/{key}' }),
      );
      await l.page.setViewportSize({ width: 1000, height: 700 });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      const box = await readPage(
        l.page,
        (at) => {
          const dialog = document.querySelector('#settings .settings-dialog') as HTMLElement;
          const mark = document.querySelector(`${at} .short-mark`) as HTMLElement;
          const field = document.querySelector(`${at} input`) as HTMLElement;
          return {
            text: mark.textContent,
            wide: dialog.scrollWidth > dialog.clientWidth,
            besideField: mark.getBoundingClientRect().left >= field.getBoundingClientRect().right,
            inside: mark.getBoundingClientRect().right <= dialog.getBoundingClientRect().right,
          };
        },
        short('ticketUrl'),
      );
      assert.equal(box.text, `after a restart: still “${long}” until then`);
      assert.deepEqual(
        { wide: box.wide, besideField: box.besideField, inside: box.inside },
        { wide: false, besideField: true, inside: true },
      );
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'skydeck as an app: an offer that came before the screen was opened changes nothing on the page; Install asks once however often it is clicked; on a yes the row goes on to the shortcut at once, the keyboard still on its button, and the connection is the same one',
    async (t) => {
      const l = await launched(t, chromium, DISTRO);
      windowsUser(l);
      let sockets = 0;
      l.page.on('websocket', () => (sockets += 1));
      await l.page.addInitScript(installWorld, 'standalone');
      await l.page.reload();
      await connection(l.page, 'open');

      assert.deepEqual(await offerInstall(l.page), { prevented: true, outside: 0 });
      assert.equal(await prompts(l.page), 0, 'the page asks nothing by itself');
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await appRowIs(l.page, OFFERED);

      // Two clicks in one turn of the page: the second finds the offer used.
      await l.page.locator(APP_BUTTON).focus();
      await l.page.evaluate((at) => {
        const button = document.querySelector<HTMLElement>(at);
        button?.click();
        button?.click();
      }, APP_BUTTON);
      await appRowIs(l.page, ASKING);
      assert.equal(await prompts(l.page), 1);
      await answerInstall(l.page, 'accepted');
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(await appRow(l.page), ASKING, 'a yes waits for the installation');
      await l.page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
      await appRowIs(l.page, ADD);
      assert.equal(
        await readPage(l.page, (at) => document.activeElement?.matches(at), APP_BUTTON),
        true,
      );
      assert.equal(existsSync(shortcutPath(l.d)), false);
      await openAgain(l.page);
      await appRowIs(l.page, ADD);
      assert.equal(await prompts(l.page), 1);
      await l.page.locator(APP_BUTTON).click();
      await appRowIs(l.page, ADDED);
      assert.equal(await prompts(l.page), 1);
      assert.equal(sockets, 1, 'one connection through it all');
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'skydeck as an app: Edge offers once per load, and an offer as early as the page’s load event is not missed',
    async (t) => {
      const l = await launched(t, chromium);
      await l.page.addInitScript(installWorld, 'standalone');
      await l.page.addInitScript(offerAtLoad);
      await l.page.reload();
      await connection(l.page, 'open');
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await appRowIs(l.page, OFFERED);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'skydeck as an app: a no, and a question Edge could not ask, leave the row without its button and the keyboard on the first control, until Edge offers again; Tab and Enter reach the button',
    async (t) => {
      const l = await inWindow(t, chromium, 'standalone');
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await appRowIs(l.page, NOT_OFFERED);
      let asked = 0;
      for (const outcome of ['dismissed', null] as const) {
        assert.equal((await offerInstall(l.page)).outside, 0);
        await appRowIs(l.page, OFFERED);
        for (let i = 0; i < 40; i += 1) {
          if (await readPage(l.page, (at) => document.activeElement?.matches(at), APP_BUTTON)) {
            break;
          }
          await l.page.keyboard.press('Tab');
        }
        const reached = await readPage(
          l.page,
          (at) => {
            const button = document.querySelector<HTMLElement>(at);
            const { outlineStyle, outlineWidth } = getComputedStyle(button as HTMLElement);
            const hint = document.getElementById(button?.getAttribute('aria-describedby') ?? '');
            return { ring: `${outlineWidth} ${outlineStyle}`, described: hint?.textContent };
          },
          APP_BUTTON,
        );
        assert.deepEqual(reached, { ring: '2px solid', described: OWN_WINDOW });
        await l.page.keyboard.press('Enter');
        asked += 1;
        await appRowIs(l.page, ASKING);
        assert.equal(await prompts(l.page), asked);
        await answerInstall(l.page, outcome);
        await appRowIs(l.page, NOT_OFFERED);
        assert.equal(await onFirstControl(l.page), true);
      }
      // An offer that comes while a question is open is not lost with that question's no.
      await offerInstall(l.page);
      await l.page.locator(APP_BUTTON).click();
      await appRowIs(l.page, ASKING);
      await offerInstall(l.page);
      await answerInstall(l.page, 'dismissed');
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(await appRow(l.page), OFFERED);
      // Taken up while the question before it is open: that one's no leaves this one's waiting.
      await l.page.locator(APP_BUTTON).click();
      await appRowIs(l.page, ASKING);
      await offerInstall(l.page);
      await l.page.locator(APP_BUTTON).click();
      await appRowIs(l.page, ASKING);
      assert.equal(await prompts(l.page), asked + 3);
      await answerInstall(l.page, 'dismissed', -2);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(await appRow(l.page), ASKING);
      await answerInstall(l.page, 'dismissed');
      await appRowIs(l.page, NOT_OFFERED);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'skydeck as an app: Installed in a plain window, with other words while window.appId is "off"; with the shortcut there, no row while the title bar is the app’s own',
    async (t) => {
      const l = await inWindow(t, chromium, 'standalone', DISTRO);
      putShortcut(l.d);
      const local = join(l.d.cDrive, 'Users', 'me', 'AppData', 'Local');
      mkdirSync(join(local, 'Microsoft', 'Edge'), { recursive: true });
      const profile = join(local, 'skydeck', 'edge-profile', 'Default');
      const id = edgeAppId(l.server.port);
      mkdirSync(join(profile, 'Web Applications', 'Manifest Resources', id, 'Icons'), {
        recursive: true,
      });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await appRowIs(l.page, { control: 'Installed', hint: 'skydeck window opens it.' });
      await l.page.keyboard.press('Escape');
      await closed(l.page);

      const config = configOf(l);
      const window = { ...(config['window'] as Record<string, unknown>), appId: 'off' };
      writeFileSync(l.d.deck.places.configPath, JSON.stringify({ ...config, window }));
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await appRowIs(l.page, {
        control: 'Installed',
        hint: 'window.appId is "off": skydeck window opens the plain window.',
      });

      const mode = (to: string): Promise<void> =>
        l.page.evaluate((detail) => {
          globalThis.dispatchEvent(new CustomEvent('test-display-mode', { detail }));
        }, to);
      await mode('window-controls-overlay');
      await appRowIs(l.page, null);
      await mode('standalone');
      await until(async () => (await appRow(l.page))?.control === 'Installed', 'the row is back');
      assert.deepEqual(l.problems, []);

      const app = await inWindow(t, chromium, APP_MODE, DISTRO);
      putShortcut(app.d);
      await app.page.locator('#settings-button').click();
      await opened(app.page);
      assert.equal(await appRow(app.page), null);
    },
  );

  await t.test(
    'skydeck as an app on a Mac: Install, and after it how the browser’s icon goes; in the app no row; no word of Edge or Windows',
    async (t) => {
      const l = await inWindow(t, chromium, 'standalone', {
        server: { platform: (p) => ({ ...p, system: 'mac' }) },
      });
      const offered = {
        control: 'button Install',
        hint: 'A window of its own, with skydeck’s icon and name in the Dock and in Cmd+Tab.',
      };
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await appRowIs(l.page, NOT_OFFERED);
      await offerInstall(l.page);
      await appRowIs(l.page, offered);
      await l.page.locator(APP_BUTTON).click();
      await answerInstall(l.page, 'accepted');
      await l.page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
      await appRowIs(l.page, {
        control: 'Installed',
        hint: 'The browser’s own icon stays until you quit it: go to it, press Cmd+Q, then run skydeck window.',
      });
      assert.deepEqual(l.problems, []);

      const app = await inWindow(t, chromium, APP_MODE, {
        server: { platform: (p) => ({ ...p, system: 'mac' }) },
      });
      await app.page.locator('#settings-button').click();
      await opened(app.page);
      assert.equal(await appRow(app.page), null);
    },
  );

  await t.test(
    'skydeck as an app, in a browser’s tab: no offer is taken, the row says where to install it',
    async (t) => {
      const l = await inWindow(t, chromium, 'browser');
      assert.deepEqual(await offerInstall(l.page), { prevented: false, outside: 0 });
      await l.page.locator('#settings-button').click();
      await opened(l.page);
      await appRowIs(l.page, {
        control: 'Not from this tab',
        hint: 'Run skydeck window and install it there.',
      });
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'skydeck as an app: while the settings are awaited, and when they cannot be read, there is no group The window, whatever Edge offers',
    async (t) => {
      const page = await newPage(t, chromium);
      await page.addInitScript(installWorld, 'standalone');
      const w = await editWorld(
        t,
        page,
        scriptedList([{ id: S1, terminal: null, slot: null, title: 'a session' }], []),
      );
      await offerInstall(page);
      const groups = (): Promise<string[]> =>
        readPage(
          page,
          () =>
            [...document.querySelectorAll<HTMLElement>('#settings .settings-short-group')]
              .filter((one) => one.checkVisibility())
              .map((one) => one.dataset['group'] ?? ''),
          null,
        );
      await page.locator('#settings-button').click();
      const asked = async (): Promise<Record<string, unknown>> => {
        let found: Record<string, unknown> | undefined;
        await until(() => {
          found = w.acts().find((act) => act['kind'] === 'settings');
          return Promise.resolve(found !== undefined);
        }, 'the page asks for the settings');
        return found ?? {};
      };
      const act = await asked();
      assert.deepEqual(await groups(), ['appearance', 'updates']);
      assert.equal(await appRow(page), null);
      w.answer(act, { ok: false, error: 'the settings cannot be read' });
      await showsText(page, '#settings .settings-status', /^the settings cannot be read$/);
      assert.deepEqual(await groups(), ['appearance', 'updates']);
      assert.equal(await appRow(page), null);
    },
  );

  await t.test(
    'skydeck as an app, the shortcut: Add shortcut by the keyboard sends one act without a field however often it is pressed; then how to pin it, in sight, the keyboard on the first control; no row at the next opening, in another page and after a reload',
    async (t) => {
      const l = await inWindow(t, chromium, APP_MODE, DISTRO);
      windowsUser(l);
      const other = await newPage(t, chromium);
      await other.addInitScript(installWorld, APP_MODE);
      const client = controlClient(l.d.platform.net, l.d.files.serverSock);
      await other.goto(pageUrl(l.server.port, (await client.token(30)).token));
      await connection(other, 'open');
      await openAgain(other);
      await appRowIs(other, ADD);

      await l.page.setViewportSize({ width: 1000, height: 420 });
      await openAgain(l.page);
      await appRowIs(l.page, ADD);
      const sent = await shortcutActs(l.page);
      await holdBack(l.page, 'shortcut-add', 500);
      await tabToButton(l.page);
      assert.equal(existsSync(shortcutPath(l.d)), false, 'nothing is written without a click');
      await l.page.keyboard.press('Enter');
      await appRowIs(l.page, ADDING);
      await l.page.keyboard.press('Enter');
      await l.page.locator(APP_BUTTON).click({ force: true });
      await appRowIs(l.page, ADDED);
      assert.equal(await onFirstControl(l.page), true);
      const live = await readPage(
        l.page,
        (at) =>
          ['.short-line > span:last-child', '.short-hint'].map((part) => {
            const one = document.querySelector(`${at} ${part}`);
            return [one?.textContent, one?.getAttribute('aria-live')];
          }),
        APP_ROW,
      );
      assert.deepEqual(live, [
        [ADDED.control, 'polite'],
        [ADDED.hint, 'polite'],
      ]);
      const inSight = await readPage(
        l.page,
        (at) => {
          const hint = document.querySelector(`${at} .short-hint`)?.getBoundingClientRect();
          const dialog = document.querySelector('#settings .settings-dialog');
          const box = dialog?.getBoundingClientRect();
          return {
            scrolled: (dialog?.scrollTop ?? 0) > 0,
            seen: hint && box ? hint.top >= box.top && hint.bottom <= box.bottom : false,
          };
        },
        APP_ROW,
      );
      assert.deepEqual(inSight, { scrolled: true, seen: true });
      assert.equal(sent.length, 1);
      const { t: type, id, ...rest } = JSON.parse(sent[0] ?? '') as Record<string, unknown>;
      assert.deepEqual([type, typeof id, rest], ['act', 'number', { kind: 'shortcut-add' }]);
      assert.equal(existsSync(shortcutPath(l.d)), true);

      // A change of a setting draws the screen again: the words stay while it is open.
      await l.page.locator(shortControl('window.oneLineHeader')).click();
      await shortSays(l.page, 'window.oneLineHeader', 'Saved.');
      assert.deepEqual(await appRow(l.page), ADDED);
      await openAgain(l.page);
      assert.equal(await appRow(l.page), null);
      await openAgain(other);
      assert.equal(await appRow(other), null);
      await l.page.reload();
      await connection(l.page, 'open');
      await openAgain(l.page);
      assert.equal(await appRow(l.page), null);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'skydeck as an app, the shortcut: a failure shows skydeck’s reason and the command, the keyboard stays on the button, and the next press can work; opened again, the reason is gone',
    async (t) => {
      const l = await inWindow(t, chromium, APP_MODE, DISTRO);
      windowsUser(l, false);
      await openAgain(l.page);
      await appRowIs(l.page, ADD);
      const failed = {
        control: 'button Add shortcut',
        hint: `no shortcut was written: the Start menu's folder ${LINK.slice(0, LINK.lastIndexOf('\\'))} is not there (a company's policy can move it); skydeck does not make it. The command for it, in a WSL terminal: skydeck window --shortcut`,
      };
      const outcome = (): Promise<string | undefined> =>
        readPage(
          l.page,
          (at) => document.querySelector<HTMLElement>(`${at} .short-hint`)?.dataset['outcome'],
          APP_ROW,
        );
      await tabToButton(l.page);
      await l.page.keyboard.press('Enter');
      await appRowIs(l.page, failed);
      assert.equal(await outcome(), 'refused');
      assert.equal(
        await readPage(l.page, (at) => document.activeElement?.matches(at), APP_BUTTON),
        true,
      );
      await openAgain(l.page);
      await appRowIs(l.page, ADD);
      assert.equal(await outcome(), undefined);
      await l.page.locator(APP_BUTTON).click();
      await appRowIs(l.page, failed);
      windowsUser(l);
      await l.page.locator(APP_BUTTON).click();
      await appRowIs(l.page, ADDED);
      assert.equal(await outcome(), undefined);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'skydeck as an app, the shortcut: closed before the answer came, a failure goes to the key bar and a success leaves no row at the next opening',
    async (t) => {
      const l = await inWindow(t, chromium, APP_MODE, DISTRO);
      windowsUser(l, false);
      await openAgain(l.page);
      await appRowIs(l.page, ADD);
      await holdBack(l.page, 'shortcut-add', 500);
      await l.page.locator(APP_BUTTON).click();
      await l.page.keyboard.press('Escape');
      await closed(l.page);
      await showsText(
        l.page,
        '#key-message',
        /^no shortcut was written: .*: skydeck window --shortcut$/,
      );
      await openAgain(l.page);
      await appRowIs(l.page, ADD);

      windowsUser(l);
      await l.page.locator(APP_BUTTON).click();
      await l.page.keyboard.press('Escape');
      await closed(l.page);
      await until(
        () =>
          readPage(
            l.page,
            (at) => document.querySelector<HTMLElement>(at)?.hidden === true,
            APP_ROW,
          ),
        'the answer came while the screen was closed',
      );
      assert.equal(existsSync(shortcutPath(l.d)), true);
      await openAgain(l.page);
      await appRowIs(l.page, null);
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'skydeck as an app, the shortcut: closed and opened again before the answer came, the button still waits and sends nothing more; the open row says the outcome, a failure and a success',
    async (t) => {
      const l = await inWindow(t, chromium, APP_MODE, DISTRO);
      windowsUser(l, false);
      await openAgain(l.page);
      await appRowIs(l.page, ADD);
      const sent = await shortcutActs(l.page);
      await holdBack(l.page, 'shortcut-add', 1500);
      for (const [at, works] of [false, true].entries()) {
        if (works) windowsUser(l);
        await l.page.locator(APP_BUTTON).click();
        await openAgain(l.page);
        assert.deepEqual(await appRow(l.page), ADDING);
        await l.page.locator(APP_BUTTON).click({ force: true });
        if (works) {
          await appRowIs(l.page, ADDED);
        } else {
          await until(
            async () => /^no shortcut was written: /.test((await appRow(l.page))?.hint ?? ''),
            'the row says the failure',
          );
          assert.equal((await appRow(l.page))?.control, ADD.control);
        }
        assert.equal(await shownText(l.page, '#key-message'), '');
        // A second act would be held back as long as the first.
        await new Promise((resolve) => setTimeout(resolve, 1700));
        assert.equal(sent.length, at + 1);
      }
      assert.deepEqual(l.problems, []);
    },
  );

  await t.test(
    'skydeck as an app, the shortcut: the server gone, the click says so with the command, and the button stays',
    async (t) => {
      const l = await inWindow(t, chromium, APP_MODE, DISTRO);
      windowsUser(l);
      await openAgain(l.page);
      await appRowIs(l.page, ADD);
      await l.server.stop('the test stops it');
      await connection(l.page, 'lost');
      await l.page.locator(APP_BUTTON).click();
      await appRowIs(l.page, {
        control: ADD.control,
        hint: "skydeck's server is not connected; try again. The command for it, in a WSL terminal: skydeck window --shortcut",
      });
      assert.equal(existsSync(shortcutPath(l.d)), false);
    },
  );

  await t.test(
    'skydeck as an app, the shortcut: another skydeck’s, a file skydeck did not write, and a place that cannot be told have the reason and no button; one that came since the screen was drawn is not replaced',
    async (t) => {
      const l = await inWindow(t, chromium, APP_MODE, DISTRO);
      await openAgain(l.page);
      const cannot = await appRow(l.page);
      assert.equal(cannot?.control, 'No shortcut from here');
      assert.match(
        cannot?.hint ?? '',
        /^the Windows user folder cannot be found .*skydeck window --shortcut$/,
      );

      putShortcut(l.d, { env: { ...l.d.platform.env, WSL_DISTRO_NAME: 'Other' } });
      await openAgain(l.page);
      await appRowIs(l.page, {
        control: 'No shortcut yet',
        hint: `the shortcut in the Start menu starts another skydeck (${l.d.platform.appRoot} in Other); to take it over, run skydeck window --shortcut`,
      });

      rmSync(shortcutPath(l.d));
      await openAgain(l.page);
      await appRowIs(l.page, ADD);
      writeFileSync(shortcutPath(l.d), 'theirs');
      await l.page.locator(APP_BUTTON).focus();
      await l.page.keyboard.press('Enter');
      await appRowIs(l.page, { control: 'No shortcut yet', hint: NOT_OURS });
      assert.equal(await onFirstControl(l.page), true);
      assert.equal(readFileSync(shortcutPath(l.d), 'utf8'), 'theirs');
      await openAgain(l.page);
      await appRowIs(l.page, { control: 'No shortcut yet', hint: NOT_OURS });
      assert.deepEqual(l.problems, []);
    },
  );
});
