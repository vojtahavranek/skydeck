// config.json `window.oneLineHeader` (web/app.js sets `data-header`, web/cards.css draws it): the
// session's header is one line with it, four without. The cases about widths run against a scripted
// stand-in server (`editWorld`), so that the header holds exactly what the case says; the switch in
// Settings against a real test server with two windows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Browser, Page } from 'playwright';

import { windowChip } from '../src/window/view/chip.ts';
import { sleep } from '../test/helpers/keeper.ts';
import { onMac } from '../test/helpers/mac.ts';
import { S1 } from '../test/helpers/platform.ts';
import { browser, newPage } from './helpers/browser.ts';
import {
  clickRow,
  connection,
  editWorld,
  launched,
  PAGE_WAIT_MS,
  pageUrl,
  problemsOf,
  scriptedList,
  showsText,
  TERM_A,
  TERM_B,
} from './helpers/shell.ts';
import type { EditWorld } from './helpers/shell.ts';
import { hexOf, inputOf, promptOf, resumeHere, until, untilScreen } from './helpers/terminal.ts';

type Row = Record<string, unknown>;

const TICKET = 'https://tickets.example/browse/REPORTS-1234';
const LONG = 'Export the monthly report as a spreadsheet and send it to everyone who asked for it';

/** Three open pull requests and thirty merged: the widest chip and more items than fit. */
const PRS: Row[] = [
  ...['checks-failing', 'review-required', 'draft'].map((level, at) => pr(7 + at, level)),
  ...Array.from({ length: 30 }, (_, at) => pr(100 + at, 'merged')),
];

function pr(number: number, level: string): Row {
  return {
    url: `https://github.com/acme/web/pull/${number}`,
    repo: 'acme/web',
    number,
    title: `Pull request ${number}`,
    level,
    error: null,
    okAtNs: '1794473760000000000',
  };
}

/** What a session of these cases is: its row's fields, its `list.selected`, whether it runs in
 *  the window (then with a shell open: the header's Shell with its dot, its widest, and Restart). */
interface Session {
  row: Row;
  selected?: Row;
  runs: boolean;
  /** false: it runs here without a shell. */
  shell?: false;
}

const FULL: Session = {
  row: {
    title: LONG,
    group: 'REPORTS-1234',
    groupSource: 'meta',
    dir: '/home/u/projects/a-quite-long-name-of-a-project/web',
    hasNote: true,
    noteHead: ['ask about the empty rows before the merge, then tell the others'],
    prs: PRS,
    chip: windowChip(PRS as { level: string }[]),
    parked: true, // Unpark is wider than Park
  },
  selected: {
    note: 'ask about the empty rows before the merge, then tell the others',
    ticket: { url: TICKET, text: 'REPORTS-1234' },
    ticketStatus: {
      url: TICKET,
      name: 'REPORTS-1234',
      stored: true,
      status: 'Waiting for review',
      category: 'progress',
      error: null,
      triedAtNs: '1794473760000000000',
      okAtNs: '1794473760000000000',
    },
  },
  runs: true,
};
const BARE: Session = { row: { title: 'a title' }, runs: false };
const BARE_RUNNING: Session = { row: { title: 'a title' }, runs: true };

interface World {
  page: Page;
  w: EditWorld;
  /** Shows `session` as S1, the selected one, and waits until the header has it. */
  show(session: Session, oneLine?: boolean): Promise<void>;
}

async function world(t: TestContext, chromium: Browser, first: Session): Promise<World> {
  const page = await newPage(t, chromium);
  // Each list has a number (which the page ignores), so that a case waits for its own list.
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.addEventListener('message', (message) => {
          if (typeof message.data !== 'string') return;
          const { testList } = JSON.parse(message.data) as { testList?: number };
          if (testList !== undefined) Reflect.set(globalThis, 'testList', testList);
        });
      }
    };
  });
  let count = 0;
  const listFor = (session: Session, oneLineHeader: boolean): Row => {
    const { runs } = session;
    const list = scriptedList(
      [{ id: S1, terminal: runs ? TERM_A : null, slot: runs ? 1 : null }],
      runs ? [{ id: TERM_A, slot: 1, sessionId: S1 }] : [],
      {
        sessionId: S1,
        command: `cd /home/u/project && claude --resume ${S1}`,
        flagsKnown: true,
        unknownFlags: [],
        ended: 'exited',
        expiring: false,
        expired: false,
        note: null,
        noteTooLong: false,
        ticketUrl: null,
        ticket: null,
        ...session.selected,
      },
      runs && session.shell !== false ? [{ id: TERM_B, of: TERM_A }] : [],
    ) as { sections: { rows: Row[] }[] };
    Object.assign(list.sections[0]?.rows[0] as Row, { endable: runs }, session.row);
    return { ...list, oneLineHeader, testList: count };
  };
  const w = await editWorld(t, page, () => listFor(first, true));
  const show = async (session: Session, oneLine = true): Promise<void> => {
    count += 1;
    w.list(() => listFor(session, oneLine));
    await page.waitForFunction((count) => Reflect.get(globalThis, 'testList') === count, count, {
      timeout: PAGE_WAIT_MS,
    });
    await painted(page);
  };
  await show(first);
  return { page, w, show };
}

/** The header as laid out: its height, whether it is one row, and each part of the row that is
 *  drawn, by its class: where it stands, and whether it is cut by an edge or lies over the next. */
interface Drawn {
  width: number;
  height: number;
  oneRow: boolean;
  parts: string[];
  wrong: string[];
  /** The room of the title, and whether all of it shows. */
  title: { px: number; whole: boolean };
  /** The narrowest of the chips. */
  chip: number;
}
async function drawn(page: Page): Promise<Drawn> {
  return page.evaluate(() => {
    const head = document.querySelector('#cards .card-header') as HTMLElement;
    const box = head.getBoundingClientRect();
    const style = getComputedStyle(head);
    const left = box.left + parseFloat(style.paddingLeft);
    const right = box.right - parseFloat(style.paddingRight);
    const names = [
      'state-icon title group group-edit group-add dir ticket chip pr-items note-text id',
      'note-button shell restart done park unread ticket-button prs-button',
      'times source flags prs-none',
    ]
      .join(' ')
      .split(' ');
    const parts = names
      .map((name) => ({ name, node: head.querySelector<HTMLElement>(`.header-${name}`) }))
      .flatMap(({ name, node }) =>
        node !== null && node.checkVisibility()
          ? [{ name, node, r: node.getBoundingClientRect() }]
          : [],
      )
      .sort((a, b) => a.r.left - b.r.left);
    const oneRow = parts.every(
      ({ r }) => r.top >= box.top && r.bottom <= box.bottom && box.height < 40,
    );
    const wrong: string[] = [];
    parts.forEach(({ name, node, r }, at) => {
      if (r.left < left - 0.5 || r.right > right + 0.5) wrong.push(`${name} past the edge`);
      // A label is whole: the buttons, the dot and the short id never shorten.
      if (/button|shell|restart|done|park|unread|edit|add|icon|^id$/.test(name)) {
        if (r.width === 0 || node.scrollWidth > node.clientWidth) wrong.push(`${name} cut`);
      }
      if (
        /^(group|ticket|chip)$/.test(name) &&
        getComputedStyle(node).textOverflow !== 'ellipsis'
      ) {
        if (oneRow) wrong.push(`${name} without an ellipsis`);
      }
      const next = parts[at + 1];
      if (oneRow && next !== undefined && r.right > next.r.left + 0.5) {
        wrong.push(`${name} over ${next.name}`);
      }
    });
    if (oneRow && Math.abs((parts.at(-1)?.r.right ?? 0) - right) > 0.5) {
      wrong.push('the buttons not at the right end');
    }
    for (const side of ['::before', '::after']) {
      const line = getComputedStyle(head.querySelector('.header-actions') as Element, side);
      const drawn = line.content === '""' && line.borderLeftWidth === '1px';
      if (oneRow && !drawn) wrong.push(`no line ${side} the buttons`);
    }
    const title = head.querySelector('.header-title') as HTMLElement;
    const dot = head.querySelector('.header-state-icon') as HTMLElement;
    const gap = title.getBoundingClientRect().left - dot.getBoundingClientRect().right;
    if (oneRow && Math.abs(gap - 6) > 0.5) wrong.push(`${gap} px between the dot and the title`);
    return {
      width: innerWidth,
      height: box.height,
      oneRow,
      parts: parts.map(({ name }) => name),
      wrong,
      title: { px: title.clientWidth, whole: title.scrollWidth <= title.clientWidth },
      chip: Math.min(
        ...parts.filter(({ name }) => /^(group|ticket|chip)$/.test(name)).map(({ r }) => r.width),
      ),
    };
  });
}

/** `data-left` of the header: how many steps of parts have left the row, null for four lines. */
function leftOf(page: Page): Promise<string | null> {
  return page.getAttribute('#cards .card-header', 'data-left');
}

/** Waits for a frame and the one after it: the page's observers have run and it is painted. */
async function painted(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

/** The header at each window width from 640 to 1920 px, every `step`. */
async function sweep(page: Page, step: number): Promise<Drawn[]> {
  const all: Drawn[] = [];
  for (let width = 640; width <= 1920; width += step) {
    await page.setViewportSize({ width, height: 700 });
    await painted(page);
    all.push(await drawn(page));
  }
  return all;
}

const only = (...keys: string[]): Row =>
  Object.fromEntries(keys.map((key) => [key, FULL.row[key]]));
/** The sessions the row is swept with: all a session can bring, nothing, and some of each. */
const SESSIONS: [string, Session][] = [
  ['everything', FULL],
  ['bare', BARE],
  ['bare, running here', BARE_RUNNING],
  ['pull requests', { row: { title: LONG, ...only('prs', 'chip') }, runs: true }],
  [
    'a group and a ticket',
    {
      row: { title: LONG, ...only('group', 'groupSource') },
      selected: FULL.selected ?? {},
      runs: false,
    },
  ],
  [
    'a note, running here',
    { row: { title: LONG, ...only('hasNote', 'noteHead') }, selected: { note: 'x' }, runs: true },
  ],
  ['done and parked', { row: { title: LONG, done: true, parked: true }, runs: false }],
];
/** What leaves a row short of room, the first one first. */
const LEAVES = ['dir', 'note-text', 'id', 'pr-items', 'restart', 'unread', 'park', 'shell'];
/** The row from left to right. */
const ROW =
  'state-icon title group group-add group-edit dir note-text ticket chip pr-items id note-button shell restart done park unread ticket-button prs-button'.split(
    ' ',
  );
/** The narrowest window, the list 400 px wide, that shows one line (cards.css: 720 px). */
const ONE_FROM = 1120;

test('the one-line header', async (t) => {
  const chromium = await browser(t);

  await t.test(
    'every 8 px from 640 to 1,920 px, for a session with everything, a bare one and five between: one row of 36 px from 1,120 px on, four lines below; no button cut, nothing past the edge or over another; the title keeps its room; what leaves, leaves whole and in its order',
    async (t) => {
      const { page, show } = await world(t, chromium, FULL);
      for (const [what, session] of SESSIONS) {
        await show(session);
        const all = await sweep(page, 8);
        const widest = all.at(-1) as Drawn;
        const mine = LEAVES.filter((name) => widest.parts.includes(name));
        const left = new Set<number>();
        let before: number | null = null;
        for (const one of all) {
          const where = `${what} at ${one.width} px`;
          assert.equal(one.oneRow, one.width >= ONE_FROM, `${where}: one row`);
          if (!one.oneRow) {
            assert.ok(one.height > 90, `${where}: four lines (${one.height} px)`);
            continue;
          }
          assert.equal(one.height, 36, `${where}: the height`);
          assert.deepEqual(one.wrong, [], where);
          assert.deepEqual(
            one.parts,
            ROW.filter((name) => one.parts.includes(name)),
            `${where}: the order from left to right`,
          );
          // About 16 characters of the title's font, or all of a shorter one.
          assert.ok(one.title.whole || one.title.px >= 145, `${where}: the title ${one.title.px}`);
          assert.ok(one.chip >= 59.5, `${where}: a chip of ${one.chip} px`);
          const gone = mine.filter((name) => !one.parts.includes(name));
          assert.deepEqual(gone, mine.slice(0, gone.length), `${where}: what left`);
          // The narrower the window, the more has left: growing brings the parts back.
          assert.ok(gone.length <= (before ?? gone.length), `${where}: a part left as it grew`);
          before = gone.length;
          left.add(gone.length);
          // Nothing else leaves.
          assert.deepEqual(
            widest.parts.filter((name) => !one.parts.includes(name) && !gone.includes(name)),
            [],
            where,
          );
        }
        if (session === FULL) {
          assert.deepEqual(mine, LEAVES, 'everything is in the row at 1,920 px');
          assert.deepEqual([...left].sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8], 'one leaves at a time');
        }
        if (session === BARE) assert.deepEqual([...left], [0], 'a bare one loses nothing');
      }
    },
  );

  await t.test(
    'too narrow for one line, the header is the four lines as without the setting: every part at the same place, at 640 to 1,112 px; the setting off at 1,400 px: four lines with all their parts',
    async (t) => {
      const { page, show } = await world(t, chromium, FULL);
      const places = (): Promise<string[]> =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('#cards .card-header, #cards .card-header *')]
            .filter((node) => node.checkVisibility())
            .map((node) => {
              const r = node.getBoundingClientRect();
              return `${node.className}: ${r.left} ${r.top} ${r.width} ${r.height}`;
            }),
        );
      for (const session of [FULL, BARE]) {
        for (const width of [640, 800, 1000, 1112]) {
          await page.setViewportSize({ width, height: 700 });
          await show(session, true);
          const on = await places();
          assert.equal(await leftOf(page), null, 'four lines: no part is counted');
          await show(session, false);
          assert.ok(on.length > 20);
          assert.deepEqual(on, await places(), `at ${width} px`);
        }
      }
      await page.setViewportSize({ width: 1400, height: 700 });
      assert.equal(await leftOf(page), null, 'off: no part is counted');
      const off = await drawn(page);
      assert.ok(!off.oneRow && off.height > 90, `four lines: ${off.height} px`);
      for (const part of ['times', 'source', 'prs-none', 'id', 'dir', 'note-text']) {
        assert.ok(off.parts.includes(part), `${part} is there`);
      }
    },
  );

  await t.test(
    'at one window width the header has one height for every session, and nothing known about a session resizes the terminal, with the shell panel open too',
    async (t) => {
      const { page, w, show } = await world(t, chromium, FULL);
      const running = SESSIONS.map(([, session]) => session).filter(({ runs }) => runs);
      assert.ok(running.length >= 3);
      for (const panel of [false, true]) {
        if (panel) {
          await page.setViewportSize({ width: 1400, height: 900 });
          await page.locator('#cards .header-shell').click();
          await page.waitForSelector('#shell:not([hidden])', { timeout: PAGE_WAIT_MS });
        }
        for (const width of [1000, 1120, 1280, 1920]) {
          await page.setViewportSize({ width, height: 900 });
          await show(BARE_RUNNING);
          await sleep(800); // the resize for the new width is the page's to send, before `from`
          const from = w.sent.length;
          const { height } = await drawn(page);
          for (const session of running) {
            await show(session);
            const now = await drawn(page);
            assert.equal(now.height, height, `at ${width} px`);
            if (now.oneRow) assert.deepEqual(now.wrong, [], `at ${width} px`);
            await sleep(300);
          }
          await sleep(500);
          assert.deepEqual(
            w.sent.slice(from).filter((message) => message['t'] === 'resize'),
            [],
            `at ${width} px, the panel ${panel ? 'open' : 'closed'}: no resize`,
          );
        }
      }
    },
  );

  await t.test(
    'Tab goes through the row from left to right, and the names for a screen reader are those of four lines',
    async (t) => {
      const { page, show } = await world(t, chromium, FULL);
      await page.setViewportSize({ width: 1920, height: 700 });
      const names = async (): Promise<string[]> =>
        (await page.locator('#cards .card-header').ariaSnapshot())
          .split('\n')
          .filter((line) => /^\s*- (button|img)/.test(line));
      for (const session of [FULL, BARE]) {
        await show(session, false);
        const four = await names();
        await show(session, true);
        assert.ok(four.length >= 7, four.join('\n'));
        assert.deepEqual(await names(), four);
      }
      await show(FULL);
      await page.locator('#cards .header-group-edit').focus();
      const at: number[] = [];
      for (;;) {
        const left = await page.evaluate(() => {
          const node = document.activeElement;
          return node?.closest('.card-header') ? node.getBoundingClientRect().left : null;
        });
        if (left === null || at.length > 20) break;
        at.push(left);
        await page.keyboard.press('Tab');
      }
      assert.equal(at.length, 9, '✎, the six buttons, Ticket and PRs');
      assert.deepEqual(
        at,
        [...at].sort((a, b) => a - b),
      );
    },
  );

  await t.test(
    'what leaves is measured: at one width a short title keeps what a long one loses, a title edited, a ticket added and taken away and another font fit again, a wider window brings the parts back; the switch off and on; no observer error',
    { skip: onMac('a Mac’s font leaves more room at the widths of this case') },
    async (t) => {
      const { page, show } = await world(t, chromium, FULL);
      const problems = problemsOf(page);
      page.on('pageerror', (error) => problems.push(String(error)));
      await page.evaluate(() => {
        const errors: string[] = [];
        Reflect.set(globalThis, 'testErrors', errors);
        addEventListener('error', (event) => errors.push(event.message));
      });
      const long: Session = { row: { title: LONG }, runs: true };
      const short: Session = BARE_RUNNING;
      const ticket: Session = { ...short, selected: FULL.selected ?? {} };
      const parts = async (): Promise<string[]> => {
        const now = await drawn(page);
        assert.deepEqual(now.wrong, []);
        return now.parts;
      };
      await page.setViewportSize({ width: 1240, height: 700 });
      await show(short);
      const all = await parts();
      for (const name of ['dir', 'id', 'restart', 'unread', 'park', 'shell']) {
        assert.ok(all.includes(name), `a short title: ${name}`);
      }
      await show(long);
      const less = await parts();
      assert.ok(!less.includes('dir') && less.includes('shell'), less.join(' '));
      await show(short);
      assert.deepEqual(await parts(), all, 'the title short again');
      await show(ticket);
      await page.waitForSelector('#cards .header-ticket:not([hidden])');
      assert.ok(!(await parts()).includes('dir'), 'a ticket added');
      await show(short);
      await page.waitForSelector('#cards .header-ticket[hidden]', { state: 'attached' });
      assert.deepEqual(await parts(), all, 'the ticket taken away');
      await show(long);
      await page.setViewportSize({ width: 1500, height: 700 });
      await painted(page);
      assert.ok((await parts()).includes('dir'), 'a wider window');
      await page.setViewportSize({ width: 1240, height: 700 });
      await painted(page);
      assert.deepEqual(await parts(), less, 'narrow again');
      await show(long, false);
      assert.equal(await leftOf(page), null, 'off');
      await show(long, true);
      assert.deepEqual(await parts(), less, 'on again');
      // A wider font: measured at the next change, nothing is cut.
      await page.addStyleTag({ content: '.header-button { letter-spacing: 1px; }' }).catch(() => {
        throw new Error('the page takes no style');
      });
      await show(short);
      await show(long);
      assert.ok((await parts()).length < less.length, 'wider buttons: more has left');
      assert.deepEqual(await page.evaluate(() => Reflect.get(globalThis, 'testErrors')), []);
      assert.deepEqual(problems, []);
    },
  );

  await t.test(
    'a list that changes nothing of the header, and one that changes only its ages, lay out no row again; one that changes the title does',
    async (t) => {
      const { page, show } = await world(t, chromium, FULL);
      await page.setViewportSize({ width: 1280, height: 700 });
      await sleep(300);
      const { left } = await page.evaluate(() => {
        const head = document.querySelector('#cards .card-header') as HTMLElement;
        const seen: string[] = [];
        Reflect.set(globalThis, 'testSteps', seen);
        new MutationObserver((records) => {
          for (const one of records) seen.push(one.oldValue ?? '');
        }).observe(head, { attributeFilter: ['data-left'], attributeOldValue: true });
        return { left: head.dataset['left'] };
      });
      const steps = (): Promise<number> =>
        page.evaluate(() => (Reflect.get(globalThis, 'testSteps') as string[]).length);
      assert.ok(Number(left) > 0, `parts have left: ${left}`);
      await show(FULL);
      for (const minutes of [1, 2, 3]) {
        const at = String(1794474000000000000n - BigInt(minutes) * 60_000_000_000n);
        await show({ ...FULL, row: { ...FULL.row, lastActivityNs: at } });
        await page.waitForFunction(
          (age) => document.querySelector('#cards .header-times')?.textContent?.includes(age),
          `last active ${minutes}m`,
        );
      }
      await sleep(300);
      assert.equal(await steps(), 0, 'nothing to fit');
      await show({ ...FULL, row: { ...FULL.row, title: 'another title' } });
      assert.ok((await steps()) > 0, 'another title is fitted');
    },
  );

  await t.test(
    'one thing changed at a time at a width where it decides what leaves: the row is as fitted anew, both ways',
    async (t) => {
      const { page, show } = await world(t, chromium, FULL);
      const fresh = async (session: Session): Promise<string | null> => {
        await show(session, false);
        await show(session, true);
        return leftOf(page);
      };
      const row = (more: Row): Session => ({ ...FULL, row: { ...FULL.row, ...more } });
      const status = { ...(FULL.selected?.['ticketStatus'] as Row), stored: false };
      const groups = (ticketStatus: Row | null): Session => ({
        ...FULL,
        selected: { ...FULL.selected, ticket: null, ticketStatus },
      });
      const cases: [string, Session, Session][] = [
        ['the group', FULL, row({ group: 'R' })],
        ['the directory', FULL, row({ dir: '/w' })],
        ['the note', FULL, row({ noteHead: ['ok'] })],
        ['the open pull requests', FULL, row({ prs: [{ ...pr(7, 'draft'), repo: 'a/b' }] })],
        // The chip comes with the status, the button stays `+ ticket`.
        ["the status of the group's ticket", groups(status), groups(null)],
        ['a shell opened', FULL, { ...FULL, shell: false }],
        ['Park, Unpark', FULL, row({ parked: false })],
        ['Done, Undone', { ...FULL, runs: false }, { ...row({ done: true }), runs: false }],
      ];
      for (const [what, a, b] of cases) {
        let decides = 0;
        for (let width = 1120; width <= 1760 && decides < 2; width += 16) {
          await page.setViewportSize({ width, height: 700 });
          const [ofA, ofB] = [await fresh(a), await fresh(b)];
          if (ofA === ofB) continue;
          decides += 1;
          await show(a);
          assert.equal(await leftOf(page), ofA, `${what}, there at ${width} px`);
          await show(b);
          assert.equal(await leftOf(page), ofB, `${what}, and back at ${width} px`);
          assert.deepEqual((await drawn(page)).wrong, [], `${what} at ${width} px`);
        }
        assert.equal(decides, 2, `${what} decides at two widths (else this tests nothing)`);
      }
    },
  );

  await t.test(
    'without an open pull request (merged ones only) the row has no empty place for them',
    async (t) => {
      const merged = PRS.slice(3);
      const { page } = await world(t, chromium, {
        row: { title: LONG, prs: merged, chip: windowChip(merged as { level: string }[]) },
        runs: false,
      });
      await page.setViewportSize({ width: 1400, height: 700 });
      await painted(page);
      const { parts, wrong } = await drawn(page);
      assert.ok(parts.includes('chip') && !parts.includes('pr-items'), parts.join(' '));
      assert.deepEqual(wrong, []);
    },
  );

  await t.test(
    'a click on the short id says so in its place, all of it seen, and moves nothing: at the narrowest width that shows the id and where the row is full',
    async (t) => {
      const { page } = await world(t, chromium, FULL);
      let narrowest = 1120;
      for (; ; narrowest += 4) {
        assert.ok(narrowest < 1920, 'a width that shows the id');
        await page.setViewportSize({ width: narrowest, height: 700 });
        await painted(page);
        if ((await drawn(page)).parts.includes('id')) break;
      }
      const places = (): Promise<string[]> =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('#cards .card-header *')]
            .filter((node) => node.checkVisibility())
            .map((node) => {
              const r = node.getBoundingClientRect();
              return `${node.className}: ${r.left} ${r.width} ${node.scrollWidth}`;
            }),
        );
      for (const said of ['could not copy the id', 'id copied']) {
        if (said === 'id copied') {
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
            origin: new URL(page.url()).origin,
          });
          await page.bringToFront();
        }
        for (const width of [narrowest, narrowest + 8, narrowest + 112]) {
          const where = `${said} at ${width} px`;
          await page.setViewportSize({ width, height: 700 });
          await page.waitForSelector('#cards .header-id:not([data-said])');
          await painted(page);
          const before = await places();
          await page.locator('#cards .header-id').click();
          await page.waitForSelector(`#cards .header-id[data-said="${said}"]`);
          const seen = await page.evaluate(() => {
            const id = document.querySelector('#cards .header-id') as HTMLElement;
            const style = getComputedStyle(id, '::after');
            const pen = document.createElement('canvas').getContext('2d');
            if (pen === null) throw new Error('no canvas');
            pen.font = getComputedStyle(id).font;
            const r = id.getBoundingClientRect();
            const px = parseFloat(style.width);
            const y = r.top + r.height / 2;
            return {
              text: style.content,
              room: px - pen.measureText(id.dataset['said'] ?? '').width,
              // Nothing lies over its ends.
              ends: [r.right - px + 1, r.right - 1].map(
                (x) => document.elementFromPoint(x, y) === id,
              ),
              covers: px >= r.width,
            };
          });
          assert.equal(seen.text, JSON.stringify(said), where);
          assert.ok(seen.room >= -0.5, `${where}: ${seen.room} px of room`);
          assert.deepEqual([seen.ends, seen.covers], [[true, true], true], where);
          assert.deepEqual(await places(), before, `${where}: nothing moves`);
          const now = await drawn(page);
          assert.deepEqual([now.height, now.wrong], [36, []], where);
        }
      }
    },
  );

  await t.test(
    'a window made narrower while a button that leaves has the keyboard gives it to the zone; one that stays keeps it',
    async (t) => {
      const { page } = await world(t, chromium, FULL);
      await page.setViewportSize({ width: 1400, height: 700 });
      await painted(page);
      const at = (): Promise<string> =>
        page.evaluate(() => {
          const node = document.activeElement;
          if (document.getElementById('terminal')?.contains(node) === true) return 'terminal';
          return node?.classList.contains('header-done') === true ? 'Done' : (node?.tagName ?? '');
        });
      await page.locator('#cards .header-done').focus();
      await page.setViewportSize({ width: 1140, height: 700 });
      await sleep(300);
      assert.equal(await at(), 'Done');
      await page.setViewportSize({ width: 1400, height: 700 });
      await painted(page);
      await page.locator('#cards .header-restart').focus();
      await page.setViewportSize({ width: 1140, height: 700 });
      await until(async () => (await at()) === 'terminal', 'the terminal has the keyboard');
    },
  );

  await t.test(
    'One-line header switched while the New session form is shown: the new session gets the rows the terminal area has',
    async (t) => {
      for (const to of [true, false]) {
        const { page, w, show } = await world(t, chromium, BARE_RUNNING);
        await page.setViewportSize({ width: 1300, height: 700 });
        const rowsIn = async (oneLine: boolean): Promise<unknown> => {
          await show(BARE_RUNNING, oneLine);
          await sleep(800); // the page's resize for it
          return w.sent.filter((message) => message['t'] === 'resize').at(-1)?.['rows'];
        };
        const wanted = await rowsIn(to);
        assert.notEqual(await rowsIn(!to), wanted, 'the switch changes the rows');
        await page.keyboard.press('Control+Shift+N');
        await page.waitForSelector('#right-zone[data-pane="new"]', { state: 'attached' });
        await show(BARE_RUNNING, to);
        await page.fill('input[name="directory"]', '/home/u/project');
        await page.locator('#cards button', { hasText: 'Start' }).click();
        const act = await w.act(1);
        assert.deepEqual([act['kind'], act['rows']], ['new', wanted], `one line: ${to}`);
      }
    },
  );

  await t.test(
    'a new session asked for after the header went from one line to four with no new list (a narrower window) gets the rows the terminal area has',
    async (t) => {
      const { page, w } = await world(t, chromium, BARE_RUNNING);
      const rows = (): unknown => w.sent.filter((message) => message['t'] === 'resize').at(-1);
      await page.setViewportSize({ width: 1300, height: 700 });
      await sleep(800);
      const wide = rows() as Row;
      await page.setViewportSize({ width: 1000, height: 700 });
      await sleep(800);
      const narrow = rows() as Row;
      assert.ok((narrow['rows'] as number) < (wide['rows'] as number), 'four lines take rows');
      await page.keyboard.press('Control+Shift+N');
      await page.waitForSelector('#right-zone[data-pane="new"]', { state: 'attached' });
      await page.fill('input[name="directory"]', '/home/u/project');
      await page.locator('#cards button', { hasText: 'Start' }).click();
      const act = await w.act(1);
      assert.deepEqual([act['kind'], act['rows']], ['new', narrow['rows']]);
    },
  );

  await t.test(
    'One-line header in Settings, on and off: every open window follows without a reload; the terminal gets the room, and what is typed reaches it',
    async (t) => {
      const l = await launched(t, chromium);
      await l.page.setViewportSize({ width: 1400, height: 800 });
      l.d.resumable(S1);
      await resumeHere(l.page, S1);
      await untilScreen(l.page, promptOf(S1));
      const other = await l.page.context().newPage();
      await other.setViewportSize({ width: 1400, height: 800 });
      await other.goto(pageUrl(l.server.port));
      await connection(other, 'open');
      await clickRow(other, S1);
      await untilScreen(other, promptOf(S1));
      const windows = [l.page, other];
      for (const page of windows) {
        await page.evaluate(() => Reflect.set(globalThis, 'testLoaded', true));
      }
      const rowsNow = (): number =>
        l.server.hub.list().find((one) => one.sessionId === S1)?.rows ?? 0;
      const row = '#settings .short-setting[data-key="window.oneLineHeader"]';
      const flip = async (to: boolean): Promise<void> => {
        await l.page.bringToFront();
        await l.page.locator('#settings-button').click();
        const control = l.page.locator(`${row} input`);
        await control.waitFor({ state: 'visible' });
        assert.equal(await control.isChecked(), !to);
        await control.click();
        await showsText(l.page, `${row} .short-message`, /^Saved\.$/);
        for (const page of windows) {
          await until(async () => (await drawn(page)).oneRow === to, `one line: ${to}`);
        }
        await l.page.keyboard.press('Escape');
      };
      for (const page of windows) assert.equal((await drawn(page)).oneRow, false, 'off by default');
      await sleep(1000);
      const before = rowsNow();
      await flip(true);
      await until(() => rowsNow() > before, 'the terminal has more rows');
      await l.page.locator('#terminal').click();
      await l.page.keyboard.type('still here');
      await until(
        () => inputOf(l.d.record, S1).includes(hexOf('still here')),
        'typed into the terminal',
      );
      await flip(false);
      await until(() => rowsNow() === before, 'the rows of four lines again');
      for (const page of windows) {
        assert.equal(
          await page.evaluate(() => Reflect.get(globalThis, 'testLoaded')),
          true,
          'not reloaded',
        );
      }
      assert.deepEqual(l.problems, []);
    },
  );
});
