// Issue #228 (S2 12.5, 12.9): the key of a button of the header and of the carry-over bar is
// underlined in its own label — the first place its letter stands, whatever its case — only while
// the list's keys work: the list zone, the keyboard on the list itself, no dialog, switcher or
// tour. Read from the computed style of each button's elements, not from a class name; the
// button's text stays its label, and nothing moves when the underline comes and goes. Against a
// scripted stand-in server (`editWorld`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Browser, Page } from 'playwright';

import { windowChip } from '../src/window/view/chip.ts';
import { S1, S2 } from '../test/helpers/platform.ts';
import { browser, newPage } from './helpers/browser.ts';
import {
  clickRow,
  editWorld,
  keyMessage,
  readPage,
  scriptedList,
  showsText,
  TERM_A,
  toZone,
} from './helpers/shell.ts';
import type { EditWorld } from './helpers/shell.ts';
import { until } from './helpers/terminal.ts';

type Row = Record<string, unknown>;

const OLD = S1;
const NEW = S2;
const NOW = '1794474000000000000';

/** A row of a session that is not running (S2 8.2.3), `more` over it. */
function row(id: string, more: Row = {}): Row {
  const list = scriptedList([{ id, terminal: null, slot: null }], []) as {
    sections: { rows: Row[] }[];
  };
  return { ...(list.sections[0]?.rows[0] as Row), ...more };
}

/** NEW waiting in TERM_A (slot 1), which the window can end: Restart and Shell are offered. */
function running(more: Row = {}): Row {
  return row(NEW, { state: 'waiting', terminal: TERM_A, slot: 1, endable: true, ...more });
}

const TERMINAL: Row = {
  id: TERM_A,
  slot: 1,
  sessionId: NEW,
  state: 'running',
  notReported: false,
  cols: 80,
  rows: 24,
  ownsSize: true,
  openedNs: '1794470400000000000',
};

/** NEW's `selected`, with an offer of the carry-over bar (S2 8.2.3 `carryOver`), `more` over it. */
function selectedOf(sessionId: string, more: Row = {}): Row {
  return {
    sessionId,
    command: `cd /home/u/project && claude --resume ${sessionId}`,
    flagsKnown: true,
    unknownFlags: [],
    launchFlags: [],
    ended: null,
    expiring: false,
    expired: false,
    note: null,
    noteTooLong: false,
    ticketUrl: null,
    ticket: null,
    ticketKeys: false,
    ...(sessionId === NEW
      ? {
          carryOver: {
            from: { id: OLD, title: 'fix the retry', ticket: null },
            fields: [{ name: 'label', text: 'fix the retry', ticked: true }],
            prs: 0,
            kept: [],
            done: { ticked: true },
            rev: 'aaaaaaaaaaaaaaaa',
          },
          ...more,
        }
      : {}),
  };
}

function listOf(open: Row[], parked: Row[], selected: string | null, selectedMore: Row = {}): Row {
  return {
    ...scriptedList([], []),
    sections: (
      [
        ['open', open],
        ['parked', parked],
      ] as const
    ).map(([name, rows]) => ({
      name,
      folded: false,
      firstNs: null,
      lastNs: null,
      count: rows.length,
      rows,
      closedStacks: [],
    })),
    terminals: [TERMINAL],
    selected: selected === null ? null : selectedOf(selected, selectedMore),
  };
}

interface World {
  page: Page;
  w: EditWorld;
  /** NEW as `more` says, under Open or (parked) under Parked, its `selected` as `selectedMore`
   *  says; sends the list. */
  set(more: Row, parked?: boolean, selectedMore?: Row): void;
}

async function world(t: TestContext, chromium: Browser): Promise<World> {
  const page = await newPage(t, chromium);
  await page.setViewportSize({ width: 1600, height: 900 }); // every header button shown
  let open = [running({ title: 'running one' }), row(OLD, { title: 'other one' })];
  let parked: Row[] = [];
  let selectedMore: Row = {};
  let sent: Record<string, unknown>[] = [];
  /** As the server filters (S2 12.8, in short): the rows whose title holds the page's filter. */
  const listed = (selected: string | null): Row => {
    const view = sent.findLast((message) => message['t'] === 'view');
    const filter = typeof view?.['filter'] === 'string' ? view['filter'] : '';
    const match = (rows: Row[]) => rows.filter((one) => String(one['title']).includes(filter));
    const list = listOf(match(open), match(parked), selected, selectedMore);
    // A selected session the filter hides comes as `selectedRow` (S2 8.2.3, E13).
    const hidden = [...open, ...parked].find((one) => one['id'] === selected);
    const shown = [...match(open), ...match(parked)].some((one) => one['id'] === selected);
    return hidden === undefined || shown ? list : { ...list, selectedRow: hidden };
  };
  const w = await editWorld(t, page, listed);
  sent = w.sent;
  return {
    page,
    w,
    set(more, isParked = false, selected = {}) {
      const mine = running({ title: 'running one', ...more });
      open = isParked
        ? [row(OLD, { title: 'other one' })]
        : [mine, row(OLD, { title: 'other one' })];
      parked = isParked ? [mine] : [];
      selectedMore = selected;
      w.list(listed);
    },
  };
}

/** A shown button: its class, its text, the texts of its underlined elements and where they are. */
interface Shown {
  cls: string;
  text: string;
  underlined: { text: string; at: number }[];
  rect: [number, number, number, number];
}

/** Every button shown on the page, in the page's whole document (dialogs too). */
async function shownButtons(page: Page): Promise<Shown[]> {
  return readPage(
    page,
    () =>
      [...document.querySelectorAll('button')]
        .filter((button) => button.checkVisibility())
        .map((button) => {
          const underlined = [button, ...button.querySelectorAll('*')]
            .filter((one) => getComputedStyle(one).textDecorationLine.includes('underline'))
            .map((one) => {
              const before = document.createRange();
              before.setStart(button, 0);
              before.setEndBefore(one);
              return { text: one.textContent ?? '', at: before.toString().length };
            });
          const box = button.getBoundingClientRect();
          return {
            cls: button.className,
            text: button.textContent ?? '',
            underlined,
            rect: [box.x, box.y, box.width, box.height] as [number, number, number, number],
          };
        }),
    null,
  );
}

/** The buttons of issue #228 by their class: the label they show here and its key's place. */
type Expected = Record<string, [label: string, at: number]>;

const PLAIN: Expected = {
  'header-note-button': ['Note', 0],
  'header-restart': ['Restart', 0],
  'header-done': ['Done', 0],
  'header-park': ['Park', 3],
  'header-unread': ['Unread', 3],
  'header-ticket-button': ['+ ticket', 2],
  'header-prs-button': ['+ PR', 2],
  'header-group-add': ['+G', 1],
  'carry-apply': ['Carry over', 0],
};

/** `expected` without the buttons `names`. */
function without(expected: Expected, ...names: string[]): Expected {
  return Object.fromEntries(Object.entries(expected).filter(([cls]) => !names.includes(cls)));
}

/** Which of `expected` a button is (by its class), or undefined. */
function which(button: Shown, expected: Expected): string | undefined {
  return Object.keys(expected).find((cls) => button.cls.split(' ').includes(cls));
}

/**
 * Each button of `expected` is shown with its label as its whole text; with `on` exactly one
 * letter of it is underlined, the key's, at its place; every other button shown on the page, and
 * every button with `on` false, has none.
 */
async function underlines(
  page: Page,
  expected: Expected,
  on: boolean,
  why: string,
): Promise<Shown[]> {
  let buttons: Shown[] = [];
  await until(async () => {
    buttons = await shownButtons(page);
    return buttons.every((button) => {
      const cls = which(button, expected);
      return (cls !== undefined && on) === button.underlined.length > 0;
    });
  }, `${why}: the underlines settle`).catch(() => undefined);
  const found = new Set<string>();
  for (const button of buttons) {
    const cls = which(button, expected);
    if (cls === undefined) {
      assert.deepEqual(button.underlined, [], `${why}: ${button.cls} (${button.text}) has none`);
      continue;
    }
    found.add(cls);
    const [label, at] = expected[cls] as [string, number];
    assert.equal(button.text, label, `${why}: ${cls}'s text is its plain label`);
    assert.deepEqual(
      button.underlined,
      on ? [{ text: label.charAt(at), at }] : [],
      `${why}: ${cls} (${label})`,
    );
  }
  assert.deepEqual([...found].sort(), Object.keys(expected).sort(), `${why}: every button shown`);
  return buttons;
}

/** The keyboard on nothing, as after a click on plain text. */
async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
}

/**
 * Where the buttons of issue #228 lie. Narrowed to them on purpose: compared over every shown
 * button, the key bar's `+ New` moved by about 14 px in one run, since the key bar's `Focus: list`
 * and `Focus: terminal` differ in width — a move of the zone's words, not of an underline.
 */
const rects = (buttons: Shown[]): Record<string, Shown['rect']> =>
  Object.fromEntries(
    buttons
      .filter((button) => which(button, PLAIN) !== undefined)
      .map((button) => [button.cls, button.rect]),
  );

test('issue #228: the key of a button, underlined in its label while the list has the keys', async (t) => {
  const chromium = await browser(t);

  await t.test(
    'only with the keyboard on the list: each of Note, Restart, Done, Park, Unread, + ticket, + PR, +G and Carry over has its one letter underlined, nothing moves; none in the terminal, in the filter, under a dialog or the switcher; Shell and ✎ never',
    async (t) => {
      const { page } = await world(t, chromium);
      await clickRow(page, NEW);
      await toZone(page, 'terminal');
      const off = await underlines(page, PLAIN, false, 'the terminal has the keyboard');
      await toZone(page, 'list');
      const on = await underlines(page, PLAIN, true, 'the list has the keyboard');
      assert.deepEqual(rects(on), rects(off), 'the underline moves nothing');
      assert.ok(
        on.some((button) => button.cls.includes('header-shell')),
        'Shell is shown, without an underline',
      );
      for (const name of ['Park', 'Unread', 'Carry over', 'Done']) {
        assert.equal(
          await page.locator('#cards').getByRole('button', { name, exact: true }).count(),
          1,
          `the accessible name is the label: ${name}`,
        );
      }
      assert.equal(
        await page
          .locator('#cards')
          .getByRole('button', { name: 'Set a group', exact: true })
          .count(),
        1,
        '+G is named in full',
      );

      // The filter's field has the keyboard: the letters are text there.
      await page.keyboard.press('/');
      await underlines(page, PLAIN, false, 'the filter has the keyboard');
      await page.keyboard.press('Escape');
      await underlines(page, PLAIN, true, 'back on the list');

      // A dialog (the note's), then the switcher: their buttons and the page's have none.
      await page.keyboard.press('n');
      await page.waitForSelector('#editor:not([hidden])', { state: 'attached' });
      await underlines(page, PLAIN, false, 'the note dialog is shown');
      // The keyboard on nothing (as after a click on plain text): the dialog alone says none.
      await blur(page);
      await underlines(page, PLAIN, false, 'the note dialog is shown, the keyboard on nothing');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#editor[hidden]', { state: 'attached' });
      await underlines(page, PLAIN, true, 'the dialog closed');
      await page.keyboard.press('Control+Shift+P');
      await page.waitForSelector('#switcher:not([hidden])', { state: 'attached' });
      await underlines(page, PLAIN, false, 'the switcher is shown');
      await blur(page);
      await underlines(page, PLAIN, false, 'the switcher is shown, the keyboard on nothing');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#switcher[hidden]', { state: 'attached' });
      await underlines(page, PLAIN, true, 'the switcher closed');

      // The help is no modal layer: the list keeps its keys.
      await page.keyboard.press('Control+Shift+H');
      await page.waitForSelector('#help:not([hidden])', { state: 'attached' });
      await underlines(page, PLAIN, true, 'the help is shown');
      await page.keyboard.press('Control+Shift+H');
      await toZone(page, 'terminal');
      await underlines(page, PLAIN, false, 'the terminal has the keyboard again');
    },
  );

  await t.test(
    'a label that changes keeps its letter: Undone, Unpark and Read; ✎ beside a group has none',
    async (t) => {
      const { page, set } = await world(t, chromium);
      await clickRow(page, NEW);
      await toZone(page, 'list');
      await underlines(page, PLAIN, true, 'before');
      const rest = without(PLAIN, 'header-restart', 'header-group-add');

      // Done: Undone, Restart gone (a done session is not restarted), and a group: ✎, no +G.
      set({ done: true, group: 'backend', groupSource: 'label' });
      await until(
        async () => (await page.locator('#cards .header-done').textContent()) === 'Undone',
        'Undone shown',
      );
      await underlines(page, { ...rest, 'header-done': ['Undone', 2] }, true, 'Undone');
      assert.ok(
        (await shownButtons(page)).some((button) => button.cls.includes('header-group-edit')),
        '✎ is shown, without an underline',
      );

      // Parked and marked unread: Unpark and Read; then back: Park and Unread again.
      set(
        {
          parked: true,
          parkedAtNs: NOW,
          attention: { reason: 'unread', detail: null, sinceNs: NOW },
        },
        true,
      );
      await until(
        async () => (await page.locator('#cards .header-park').textContent()) === 'Unpark',
        'Unpark shown',
      );
      await underlines(
        page,
        { ...PLAIN, 'header-park': ['Unpark', 5], 'header-unread': ['Read', 1] },
        true,
        'Unpark and Read',
      );
      // A ticket set and a pull request attached: Ticket and PRs keep the T and the P.
      const prs = [
        {
          url: 'https://github.com/acme/web/pull/7',
          repo: 'acme/web',
          number: 7,
          title: 'Pull request 7',
          level: 'open',
          error: null,
          okAtNs: NOW,
        },
      ];
      set({ prs, chip: windowChip(prs) }, false, {
        ticket: { url: 'https://tickets.example/browse/TRY-1', text: 'TRY-1' },
      });
      await until(
        async () => (await page.locator('#cards .header-ticket-button').textContent()) === 'Ticket',
        'Ticket shown',
      );
      await until(
        async () => (await page.locator('#cards .header-prs-button').textContent()) === 'PRs',
        'PRs shown',
      );
      assert.equal(
        await page
          .locator('#cards')
          .getByRole('button', { name: 'Pull requests', exact: true })
          .count(),
        1,
        'PRs is named in full',
      );
      await underlines(
        page,
        {
          ...PLAIN,
          'header-ticket-button': ['Ticket', 0],
          'header-prs-button': ['PRs', 0],
        },
        true,
        'Ticket and PRs',
      );
      set({});
      await until(
        async () => (await page.locator('#cards .header-prs-button').textContent()) === '+ PR',
        '+ PR shown again',
      );
      await underlines(page, PLAIN, true, 'Park, Unread, + ticket and + PR again');
      // `+ PR` has no name but its label again.
      for (const [name, count] of [
        ['+ PR', 1],
        ['Pull requests', 0],
      ] as const) {
        assert.equal(
          await page.locator('#cards').getByRole('button', { name, exact: true }).count(),
          count,
          `the buttons named ${name}`,
        );
      }
      await toZone(page, 'terminal');
      await underlines(page, PLAIN, false, 'the terminal has the keyboard');
    },
  );

  await t.test(
    'the header shows none while the list does not show the selected row (a filter hides it), its keys answering `no session selected`; Carry over keeps its own; back once the filter is cleared',
    async (t) => {
      const { page, w } = await world(t, chromium);
      await clickRow(page, NEW);
      await toZone(page, 'list');
      await underlines(page, PLAIN, true, 'before');
      await page.keyboard.press('/');
      await page.keyboard.type('other');
      await page.keyboard.press('Enter'); // the keyboard back on the list, the filter stays
      await until(
        async () => (await page.locator(`#list [data-id="${NEW}"]`).count()) === 0,
        'the filter hides the selected session',
      );
      await showsText(page, '#focus-zone', /^Focus: list$/);
      // Its header stays (its terminal runs in the window), but its keys say `no session selected`.
      // Carry over keeps its own (`c` acts on a hidden selection's bar).
      await underlines(
        page,
        { 'carry-apply': ['Carry over', 0] },
        true,
        'the selected row hidden: Carry over only',
      );
      assert.equal(await page.locator('#cards .header-done').isVisible(), true, 'the header stays');
      // `k`, the key Park's underline would offer, acts on no hidden selection.
      await page.keyboard.press('k');
      await until(
        async () => (await keyMessage(page)) === 'no session selected',
        'k: the key bar says why',
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.deepEqual(w.acts(), [], 'k sends nothing');
      await page.keyboard.press('Escape'); // clears the filter
      await until(
        async () => (await page.locator(`#list [data-id="${NEW}"]`).count()) === 1,
        'the row listed again',
      );
      await underlines(page, PLAIN, true, 'the row listed again');
    },
  );

  await t.test(
    'a disabled button shows none: Carry over while its act waits, the others keep theirs',
    async (t) => {
      const { page, w } = await world(t, chromium);
      await clickRow(page, NEW);
      await toZone(page, 'list');
      await underlines(page, PLAIN, true, 'before');
      await page.locator('#cards .carry-apply').click(); // takes no keyboard (F40)
      const act = await w.act(1);
      assert.equal(act['kind'], 'carry-over');
      await page.waitForSelector('#cards .carry-apply[aria-disabled="true"]', {
        state: 'attached',
      });
      const buttons = await underlines(
        page,
        without(PLAIN, 'carry-apply'),
        true,
        'Carry over waits',
      );
      const carry = buttons.find((button) => button.cls.includes('carry-apply'));
      assert.deepEqual(carry?.underlined, [], 'Carry over, disabled, has none');
      assert.equal(carry?.text, 'Carry over');
      w.answer(act, { ok: false, error: 'not carried' });
      await page.waitForSelector('#cards .carry-apply[aria-disabled="false"]', {
        state: 'attached',
      });
      await underlines(page, PLAIN, true, 'Carry over enabled again');
    },
  );
});
