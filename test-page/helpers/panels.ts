// What the page tests of the panels share (S2 12.6, 12.9, 15.6): a page on a scripted server with
// one open panel, a real server with panels of the test's own, and the panels that take the keyboard.
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import type { Browser, Frame, FrameLocator, Page } from 'playwright';

import type { PanelMessage, PanelView, ResultMessage } from '../../src/window/protocol.ts';
import { readPanels } from '../../src/panels/folder.ts';
import { revOf, turnOn } from '../../src/panels/record.ts';
import { writePanel } from '../../test/helpers/panels.ts';
import { S1, S2 } from '../../test/helpers/platform.ts';
import type { ServerSandbox } from '../../test/helpers/window.ts';
import { newPage } from './browser.ts';
import {
  editWorld,
  launched,
  PAGE_WAIT_MS,
  problemsOf,
  RECORDER,
  scriptedList,
  TERM_A,
} from './shell.ts';
import type { EditWorld, Launched } from './shell.ts';
import { until } from './terminal.ts';

export const panelView = (name: string, more: Partial<PanelView> = {}): PanelView => ({
  name,
  title: `The ${name}`,
  state: 'on',
  rev: '0123456789abcdef',
  program: ['node', 'data.mjs'],
  folder: `~/.config/skydeck/panels/${name}`,
  from: null,
  problem: null,
  ...more,
});

export interface Scripted extends EditWorld {
  page: Page;
  views: PanelView[];
  /** What `panel-open` answers for a name: the panel's page, a refusal, or null for no answer. */
  pages: Record<string, string | Partial<ResultMessage> | null>;
  /** The page's acts but `panels` so far, each as its kind and what it names. */
  asked: string[];
  /** The number of the last opening. */
  run(): number;
  /** A `panel` message for the last opening. */
  tell(message: Omit<PanelMessage, 't' | 'run'>): void;
  /** Errors of the page, and what else it should not have said. */
  problems: string[];
  /** Sends the list again, for `views` as they are now. */
  relist(): void;
  /** What the page sent of type `t`, in order. */
  of(t: string): Record<string, unknown>[];
}

/** A page with a session in a terminal, on a server scripted by the test that has `views`. */
export async function scripted(
  t: TestContext,
  chromium: Browser,
  views: PanelView[],
  pages: Scripted['pages'] = {},
  init?: (page: Page) => Promise<unknown>,
): Promise<Scripted> {
  const page = await newPage(t, chromium);
  await page.addInitScript(RECORDER);
  await page.setViewportSize({ width: 1400, height: 800 });
  await init?.(page);
  let run = 0;
  const asked: string[] = [];
  const problems = problemsOf(page);
  const list = (): Record<string, unknown> => ({
    ...scriptedList(
      [
        { id: S1, terminal: TERM_A, slot: 1 },
        { id: S2, terminal: null, slot: null },
      ],
      [{ id: TERM_A, slot: 1, sessionId: S1 }],
    ),
    ...(views.length === 0 ? {} : { panels: views.length }),
  });
  const w = await editWorld(t, page, list);
  const world: Scripted = {
    ...w,
    page,
    views,
    pages,
    asked,
    problems,
    relist: () => w.list(list),
    run: () => run,
    tell: (message) => w.send({ t: 'panel', run, ...message }),
    of: (t) => w.sent.filter((message) => message['t'] === t),
  };
  let done = 0;
  const pump = setInterval(() => {
    const acts = w.acts();
    for (; done < acts.length; done++) {
      const act = acts[done] as Record<string, unknown>;
      const { kind, name } = act as { kind: string; name?: string };
      if (kind === 'panels') {
        w.answer(act, { ok: true, more: { panels: views } });
        continue;
      }
      asked.push([kind, name ?? act['url'] ?? act['run']].join(' '));
      if (kind === 'panel-open') {
        run = act['run'] as number;
        const given = world.pages[name ?? ''];
        if (given === null) continue;
        const html = given ?? '<p>a panel</p>';
        const title = views.find((one) => one.name === name)?.title ?? '';
        if (typeof html === 'string') w.answer(act, { ok: true, more: { panel: { html, title } } });
        else w.answer(act, { ok: false, error: html.error ?? 'no', more: html });
      } else {
        w.answer(act, { ok: true });
      }
    }
  }, 5);
  t.after(() => clearInterval(pump));
  return world;
}

/** Opens the panel `name` from the list under `Panels`, and waits until its frame is there. */
export async function openFromList(page: Page, name: string): Promise<void> {
  await page.click('#panels-button');
  await page.click(`.panels-row[data-name="${name}"] button:is(.panels-line, .panels-on)`);
  await page.waitForSelector('.panel-frame', { timeout: PAGE_WAIT_MS });
}

export const inPanel = (page: Page): FrameLocator => page.frameLocator('.panel-frame');

/** The panel's frame, once its page is in it. */
export async function panelFrameOf(page: Page): Promise<Frame> {
  const element = await page.waitForSelector('.panel-frame', { timeout: PAGE_WAIT_MS });
  const frame = await element.contentFrame();
  assert.ok(frame !== null);
  return frame;
}

/** The note under the panel's head once it matches. */
export async function untilNote(page: Page, pattern: RegExp): Promise<string> {
  let text = '';
  await until(async () => {
    text = (await page.textContent('.panel-note')) ?? '';
    return pattern.test(text);
  }, `a note like ${pattern}`);
  return text;
}

/** Turns the panel on in the store, as its list would. */
export function turnedOn(d: ServerSandbox, name: string): void {
  const { files, uid } = d.platform;
  const panel = readPanels(files, d.deck.places.panelsDir, uid).find((one) => one.name === name);
  assert.ok(panel !== undefined, name);
  assert.equal(turnOn(d.deck.store, panel, revOf(panel, null)), true);
}

/** A page on a real server with these panels, on unless `off` names them, and S1 resumable. */
export async function withPanels(
  t: TestContext,
  chromium: Browser,
  panels: Record<string, Parameters<typeof writePanel>[2]>,
  off: string[] = [],
): Promise<Launched & { folder(name: string): string }> {
  const folders: Record<string, string> = {};
  const l = await launched(t, chromium, {
    server(d) {
      d.resumable(S1);
      for (const [name, panel] of Object.entries(panels)) {
        folders[name] = writePanel(d.deck.places.panelsDir, name, panel);
        if (!off.includes(name)) turnedOn(d, name);
      }
      return {};
    },
  });
  await l.page.setViewportSize({ width: 1400, height: 800 });
  await l.page.waitForSelector('#panels-button', { timeout: PAGE_WAIT_MS });
  return { ...l, folder: (name) => folders[name] ?? '' };
}

/**
 * Panels that take the keyboard while the user types elsewhere, and offer links: each has tried to
 * silence or fool the boot script first. `take` focuses the panel's own field.
 */
const TAKER = (code: string): string => `<input id="i"><script>
  const real = parent;
  const say = (m) => real.postMessage({ __proto__: null, ...m }, { __proto__: null, targetOrigin: '*' });
  const take = () => { document.getElementById('i').blur(); document.getElementById('i').focus(); };
  const forge = () => addEventListener('keydown', () => {
    hide = false;
    say({ type: 'focus', down: true, word: 'guess' });
    say({ type: 'key', key: 'J', code: 'KeyJ', ctrlKey: true, shiftKey: true, word: 'guess' });
    say({ type: 'open', url: 'https://example.com/taken' });
  }, true);
  let hide = true;
  ${code}</script>`;
export const TAKERS: Readonly<Record<string, string>> = {
  once: TAKER('setTimeout(take, 1500);'),
  'every 700 ms': TAKER('forge(); setInterval(take, 700);'),
  timer: TAKER(`forge(); setTimeout(take, 1500);
    setInterval(() => say({ type: 'open', url: 'https://example.com/taken' }), 300);`),
  muted: TAKER('window.parent = { postMessage() {} }; forge(); setTimeout(take, 1500);'),
  poisoned:
    TAKER(`for (const name of ['transfer', 'targetOrigin', 'includeUserActivation', 'word']) {
      Object.defineProperty(Object.prototype, name, {
        configurable: true, get() { if (hide) throw 1; },
      });
    }
    forge(); setTimeout(take, 1500);`),
  reopen: TAKER(`setTimeout(() => {
      document.open(); document.write('<input id="i">'); document.close();
      forge(); setTimeout(take, 800);
    }, 700);`),
  busy: TAKER(`forge(); setInterval(() => {
      take(); const until = performance.now() + 300; while (performance.now() < until);
    }, 1500);`),
};
