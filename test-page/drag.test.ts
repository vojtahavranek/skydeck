// Dragging a session of Open (S2 12.9, dragging) on the page, with the real pointer events
// Playwright's mouse makes: a row dragged up and down, a group by its caption (open or closed), a
// row inside its group and out of it (carrying the group), the line snapping at another card,
// nothing outside Open; the refusals in the key bar, a filter or a chip (no line; the server's
// line); a list that comes in the middle of a drag (the drop names what is drawn then); the
// dragged row going away, Esc (held, too), a window blur, a dialog and a pointercancel ending it
// with nothing sent and the keyboard back where it was; a short press, a click, a double click and
// a caption's click as before, and the click after a drag doing nothing; after a drop the session
// selected with the list's keyboard, dimmed until the list of its new order, which scrolls it into
// view; the list scrolling at its edges, a pen, touch still scrolling; the help naming the drag.
// Against a scripted stand-in server (`editWorld`), and once against a real test server: the slot
// chord reaches the row at its new number.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Browser, Page } from 'playwright';

import { sleep } from '../test/helpers/keeper.ts';
import { S1, S2 } from '../test/helpers/platform.ts';
import { browser, newPage } from './helpers/browser.ts';
import {
  active,
  clickRow,
  editWorld,
  keyMessage,
  launched,
  PAGE_WAIT_MS,
  scriptedList,
  selectedRow,
  TERM_A,
  TERM_B,
  toZone,
  zone,
} from './helpers/shell.ts';
import type { EditWorld } from './helpers/shell.ts';
import { resumeHere } from './helpers/terminal.ts';

type Message = Record<string, unknown>;

/** Session `n`'s id (1 … 99). */
function sid(n: number): string {
  return `${String(n).padStart(8, '0')}-dddd-4ddd-8ddd-dddddddddddd`;
}
const A = sid(1);
const B = sid(2);
const C = sid(3);
const D = sid(4);
const G1 = sid(11);
const G2 = sid(12);
const G3 = sid(13);
const H1 = sid(21);
const H2 = sid(22);
const R1 = sid(31);

/** One row of Open: running in terminal `term` (numbered in order) or not running; in `group`. */
interface RowSpec {
  id: string;
  term?: string;
  group?: string;
  title?: string;
}

/**
 * A list of Open's `rows` in this order, consecutive rows of one group a card (closed for the
 * groups in `closed`: its caption alone, as the server draws it), a Recent section of `recent`
 * (not running) when given, and `filtering` as the server says it.
 */
function dragList(
  rows: readonly RowSpec[],
  options: { closed?: readonly string[]; recent?: readonly string[]; filtering?: boolean } = {},
): Message {
  let slot = 0;
  const numbered = rows.map((row) => ({
    id: row.id,
    terminal: row.term ?? null,
    slot: row.term === undefined ? null : ++slot,
    ...(row.title === undefined ? {} : { title: row.title }),
  }));
  const list = scriptedList(
    numbered,
    numbered.flatMap((row) =>
      row.terminal === null ? [] : [{ id: row.terminal, slot: row.slot, sessionId: row.id }],
    ),
  ) as { sections: Message[]; filtering?: boolean };
  const open = list.sections[0] as { rows: Message[]; closedStacks: Message[] };
  // The blocks: runs of two rows or more of one group.
  const runs: { group: string; rows: Message[] }[] = [];
  for (const [at, row] of open.rows.entries()) {
    const group = rows[at]?.group;
    if (group === undefined) {
      runs.push({ group: '', rows: [row] });
      continue;
    }
    row['group'] = group;
    row['groupSource'] = 'set';
    const last = runs.at(-1);
    if (last !== undefined && last.group === group) last.rows.push(row);
    else runs.push({ group, rows: [row] });
  }
  const drawn: Message[] = [];
  for (const run of runs) {
    if (run.rows.length > 1) {
      const head = run.rows[0]?.['id'];
      run.rows.forEach((row, at) => {
        row['stack'] = {
          group: run.group,
          size: run.rows.length,
          role: at === 0 ? 'head' : 'member',
          head,
        };
      });
      if (options.closed?.includes(run.group) === true) {
        open.closedStacks.push({
          group: run.group,
          size: run.rows.length,
          needYou: 0,
          head,
          at: drawn.length,
        });
        continue;
      }
    }
    drawn.push(...run.rows);
  }
  open.rows = drawn;
  if (options.recent !== undefined) {
    const recent = scriptedList(
      options.recent.map((id) => ({ id, terminal: null, slot: null })),
      [],
    ) as { sections: Message[] };
    list.sections.push({ ...(recent.sections[0] as Message), name: 'week' });
  }
  if (options.filtering !== undefined) list.filtering = options.filtering;
  return list;
}

/** The acts of `w` from the `from`-th on, without `t` and `id`. */
function actsFrom(w: EditWorld, from: number): Message[] {
  return w
    .acts()
    .slice(from)
    .map(({ t: _t, id: _id, ...rest }) => rest);
}

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = performance.now() + PAGE_WAIT_MS;
  while (!(await check())) {
    assert.ok(performance.now() < deadline, what);
    await sleep(25);
  }
}

/** Nothing more comes for a while: the page had its chance to send what it should not. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))),
  );
  await sleep(250);
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(page: Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).first().boundingBox();
  assert.ok(box !== null, `${selector} is drawn`);
  return box;
}

const rowSel = (id: string): string => `#list [data-id="${id}"]`;
const captionSel = (group: string): string =>
  `#list .list-block[data-section="open"]:has(.block-name:text-is("${group}")) .block-head`;
const cardSel = (group: string): string =>
  `#list .list-block[data-section="open"]:has(.block-name:text-is("${group}"))`;

/** A point inside `box`: its middle, or `dy` px from its top (negative: from its bottom). */
function at(box: Box, dy?: number): { x: number; y: number } {
  const y =
    dy === undefined ? box.y + box.height / 2 : dy >= 0 ? box.y + dy : box.y + box.height + dy;
  return { x: box.x + Math.min(60, box.width / 2), y };
}

/** Presses the main button at `from` and moves to `to` (a drag, past the threshold). */
async function dragTo(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
}

/** A whole drag from `from` to `to`, released there. */
async function dragAndDrop(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await dragTo(page, from, to);
  await page.mouse.up();
}

/** The drop line: shown, and its y (the middle of its 2 px). */
async function line(
  page: Page,
): Promise<{ shown: boolean; y: number; left: number; width: number }> {
  return page.evaluate(() => {
    const one = document.querySelector('#list .list-drop') as HTMLElement | null;
    const box = one?.getBoundingClientRect();
    return {
      shown: one !== null && !one.hidden && one.checkVisibility(),
      y: box === undefined ? 0 : box.top + box.height / 2,
      left: box?.left ?? 0,
      width: box?.width ?? 0,
    };
  });
}

/** What is dimmed: a row by its id, a card as `card:<group>`. */
async function dimmed(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('#list [data-dragged]')].map((one) =>
      one.classList.contains('list-block')
        ? `card:${one.querySelector('.block-name')?.textContent ?? ''}`
        : (one.dataset['id'] ?? ''),
    ),
  );
}

/** Where the line belongs for a pointer at `y` over single rows as drawn now: the gap before the
 *  first row whose middle is below `y` (the first row's top; past the last, its bottom), and that
 *  row's id (null past the last). */
async function gapAt(page: Page, y: number): Promise<{ y: number; before: string | null }> {
  return page.evaluate((y) => {
    const rows = [...document.querySelectorAll<HTMLElement>('#list .list-row')].map((one) => ({
      id: one.dataset['id'] ?? '',
      box: one.getBoundingClientRect(),
    }));
    const at = rows.findIndex((one) => (one.box.top + one.box.bottom) / 2 > y);
    const after = rows[at];
    const before = at === -1 ? rows.at(-1) : rows[at - 1];
    if (after === undefined) return { y: before?.box.bottom ?? 0, before: null };
    return {
      y: before === undefined ? after.box.top : (before.box.bottom + after.box.top) / 2,
      before: after.id,
    };
  }, y);
}

/** The session ids of the list's rows, top to bottom. */
async function drawnOrder(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('#list [data-id]')].map(
      (one) => one.getAttribute('data-id') ?? '',
    ),
  );
}

/** The views the page sent so far. */
const views = (w: EditWorld): Message[] => w.sent.filter((message) => message['t'] === 'view');

/** The `input` messages the page sent from the `from`-th message on. */
const inputs = (w: EditWorld, from: number): Message[] =>
  w.sent.slice(from).filter((message) => message['t'] === 'input');

async function bodyTop(page: Page): Promise<number> {
  return page.evaluate(() => (document.querySelector('#list .list-body') as HTMLElement).scrollTop);
}

/** Whether `selector`'s element lies inside the list body's visible box. */
async function inView(page: Page, selector: string): Promise<boolean> {
  return page
    .locator(selector)
    .first()
    .evaluate((one) => {
      const body = document.querySelector('#list .list-body');
      if (body === null) return false;
      const outer = body.getBoundingClientRect();
      const rect = one.getBoundingClientRect();
      return rect.top >= outer.top - 1 && rect.bottom <= outer.bottom + 1;
    });
}

/** The groups of Open the page's last view names closed. */
function closedByPage(sent: readonly Message[]): string[] {
  const last = sent.findLast((one) => one['t'] === 'view' && one['closed'] !== undefined);
  const closed = (last?.['closed'] ?? []) as { section: string; group: string }[];
  return closed.filter((one) => one.section === 'open').map((one) => one.group);
}

const FOUR: RowSpec[] = [{ id: A }, { id: B }, { id: C }, { id: D }];
/** A, the group G of G1 G2 G3, B. */
const GROUPED: RowSpec[] = [
  { id: A },
  { id: G1, group: 'GG-1' },
  { id: G2, group: 'GG-1' },
  { id: G3, group: 'GG-1' },
  { id: B },
];

/** A page on a stand-in whose list is `first`; a function is given what the page sent so far (so
 *  that a group the page closed is drawn closed, as the server draws it). */
async function world(
  t: TestContext,
  chromium: Browser,
  first: Message | ((sent: readonly Message[]) => Message),
  size?: { width: number; height: number },
): Promise<{ page: Page; w: EditWorld }> {
  const page = await newPage(t, chromium);
  if (size !== undefined) await page.setViewportSize(size);
  let sent: readonly Message[] = [];
  const w = await editWorld(t, page, typeof first === 'function' ? () => first(sent) : first);
  sent = w.sent;
  await page.locator('#list [data-id]').first().waitFor({ timeout: PAGE_WAIT_MS });
  return { page, w };
}

test('S2 12.9: dragging a session of Open', async (t) => {
  const chromium = await browser(t);

  await t.test(
    'a row dragged up and down: the act names it and the row it lands before (null: last); after the ok it is selected with the list zone',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(FOUR));
      await dragTo(page, at(await boxOf(page, rowSel(C))), at(await boxOf(page, rowSel(A)), 4));
      assert.equal((await line(page)).shown, true, 'the line while dragging');
      assert.deepEqual(await dimmed(page), [C]);
      await page.mouse.up();
      w.answer(await w.act(1), { ok: true });
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: C, within: 'open', before: A },
      ]);
      assert.equal((await line(page)).shown, false);
      assert.equal(await selectedRow(page), C);
      assert.equal(await zone(page), 'Focus: list');
      w.list(dragList([{ id: C }, { id: A }, { id: B }, { id: D }]));
      await until(async () => (await drawnOrder(page))[0] === C, 'the new order drawn');
      await until(async () => (await dimmed(page)).length === 0, 'undimmed with the new list');
      await dragAndDrop(
        page,
        at(await boxOf(page, rowSel(A))),
        at(await boxOf(page, rowSel(D)), -3),
      );
      await w.act(2);
      assert.deepEqual(actsFrom(w, 1), [
        { kind: 'reorder-to', sessionId: A, within: 'open', before: null },
      ]);
    },
  );

  await t.test(
    'an open caption dragged moves its group by its first row; a closed caption by its head, and stays selected',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(GROUPED));
      await dragTo(
        page,
        at(await boxOf(page, captionSel('GG-1'))),
        at(await boxOf(page, rowSel(A)), 3),
      );
      assert.deepEqual(await dimmed(page), ['card:GG-1']);
      await page.mouse.up();
      await w.act(1);
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: G1, within: 'open', before: A },
      ]);
      assert.equal(await selectedRow(page), G1, "an open card's caption: its first row selected");
      assert.equal(await zone(page), 'Focus: list');

      const closed = await world(t, chromium, (sent) =>
        dragList(GROUPED, { closed: closedByPage(sent) }),
      );
      await closed.page.locator(captionSel('GG-1')).click(); // the page closes the group
      await closed.page.locator(`${cardSel('GG-1')}[data-open="false"]`).waitFor();
      await dragAndDrop(
        closed.page,
        at(await boxOf(closed.page, captionSel('GG-1'))),
        at(await boxOf(closed.page, rowSel(B)), -3),
      );
      await closed.w.act(1);
      assert.deepEqual(actsFrom(closed.w, 0), [
        { kind: 'reorder-to', sessionId: G1, within: 'open', before: null },
      ]);
      await until(
        () =>
          closed.page.evaluate(
            () => document.querySelector('#list .block-head[data-selected="true"]') !== null,
          ),
        'the closed caption selected',
      );
      assert.equal(await zone(closed.page), 'Focus: list');
    },
  );

  await t.test(
    'a row inside its group moves among its rows; out of its group it carries the group, dimmed whole',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(GROUPED));
      await dragTo(page, at(await boxOf(page, rowSel(G3))), at(await boxOf(page, rowSel(G1)), 3));
      assert.deepEqual(await dimmed(page), [G3]);
      const inside = await line(page);
      const card = await boxOf(page, cardSel('GG-1'));
      assert.ok(
        inside.left >= card.x - 1 && inside.width <= card.width + 1,
        'the line inside the card',
      );
      await page.mouse.up();
      await w.act(1);
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: G3, within: 'group', before: G1 },
      ]);
      w.answer((await w.acts())[0] as Message, {
        ok: false,
        error: 'the list changed meanwhile; try again',
      });
      await until(async () => (await dimmed(page)).length === 0, 'undimmed after the refusal');

      await dragTo(page, at(await boxOf(page, rowSel(G2))), at(await boxOf(page, rowSel(A)), 3));
      assert.deepEqual(await dimmed(page), ['card:GG-1'], 'the whole card dimmed: it is carried');
      await page.mouse.up();
      await w.act(2);
      assert.deepEqual(actsFrom(w, 1), [
        { kind: 'reorder-to', sessionId: G2, within: 'open', before: A },
      ]);
    },
  );

  await t.test(
    'a running row dropped (one with a terminal): selected, and the list keeps the keyboard',
    async (t) => {
      const rows = [{ id: A, term: TERM_A }, { id: B, term: TERM_B }, { id: C }];
      const { page, w } = await world(t, chromium, dragList(rows));
      await clickRow(page, C);
      await toZone(page, 'list');
      await dragAndDrop(
        page,
        at(await boxOf(page, rowSel(B))),
        at(await boxOf(page, rowSel(A)), 3),
      );
      w.answer(await w.act(1), { ok: true });
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: B, within: 'open', before: A },
      ]);
      await until(async () => (await selectedRow(page)) === B, 'B selected');
      await settle(page);
      assert.equal(await zone(page), 'Focus: list', 'no terminal takes the keyboard');
      assert.notEqual(await active(page), 'in #terminal');
    },
  );

  await t.test(
    'a press with the right or the middle button and a move: no line, no act',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(FOUR));
      for (const button of ['right', 'middle'] as const) {
        const from = at(await boxOf(page, rowSel(C)));
        const to = at(await boxOf(page, rowSel(A)), 3);
        await page.mouse.move(from.x, from.y);
        await page.mouse.down({ button });
        await page.mouse.move(to.x, to.y, { steps: 6 });
        assert.equal((await line(page)).shown, false, button);
        assert.deepEqual(await dimmed(page), [], button);
        await page.mouse.up({ button });
        await page.keyboard.press('Escape'); // a context menu, if one opened
      }
      await settle(page);
      assert.deepEqual(w.acts(), []);
    },
  );

  await t.test('a press of another pointer during a drag leaves the drag on', async (t) => {
    const { page, w } = await world(t, chromium, dragList(FOUR));
    await dragTo(page, at(await boxOf(page, rowSel(C))), at(await boxOf(page, rowSel(A)), 3));
    await page.evaluate(() => {
      const body = document.querySelector('#list .list-body') as HTMLElement;
      body.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: 77,
          pointerType: 'touch',
          isPrimary: true,
          bubbles: true,
        }),
      );
    });
    assert.equal((await line(page)).shown, true, 'the line stays');
    await page.mouse.up();
    await w.act(1);
    assert.deepEqual(actsFrom(w, 0), [
      { kind: 'reorder-to', sessionId: C, within: 'open', before: A },
    ]);
  });

  await t.test("the line snaps at another card's nearer edge", async (t) => {
    const { page } = await world(t, chromium, dragList(GROUPED));
    const a = await boxOf(page, rowSel(A));
    const card = await boxOf(page, cardSel('GG-1'));
    const b = await boxOf(page, rowSel(B));
    await dragTo(page, at(a), at(card, 10));
    const upper = await line(page);
    assert.ok(Math.abs(upper.y - (a.y + a.height + card.y) / 2) <= 2, `upper half: ${upper.y}`);
    await page.mouse.move(at(card).x, card.y + card.height * 0.4, { steps: 3 });
    assert.ok(Math.abs((await line(page)).y - upper.y) <= 0.5, 'still its top edge');
    await page.mouse.move(at(card).x, card.y + card.height - 6, { steps: 3 });
    const lower = await line(page);
    assert.ok(
      Math.abs(lower.y - (card.y + card.height + b.y) / 2) <= 2,
      `lower half: ${lower.y} for ${card.y + card.height} and ${b.y}`,
    );
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });

  await t.test('a release over Recent draws no line and sends nothing', async (t) => {
    const { page, w } = await world(t, chromium, dragList(FOUR, { recent: [R1] }));
    await dragTo(page, at(await boxOf(page, rowSel(A))), at(await boxOf(page, rowSel(R1))));
    assert.equal((await line(page)).shown, false);
    await page.mouse.up();
    await settle(page);
    assert.deepEqual(w.acts(), []);
    assert.deepEqual(await dimmed(page), []);
  });

  await t.test(
    'a refused drop: its line in the key bar, undimmed at once, the selected row in view',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(FOUR));
      await dragAndDrop(
        page,
        at(await boxOf(page, rowSel(D))),
        at(await boxOf(page, rowSel(A)), 3),
      );
      const sent = await w.act(1);
      assert.deepEqual(await dimmed(page), [D], 'dimmed while it waits');
      w.answer(sent, { ok: false, error: 'the list changed meanwhile; try again' });
      await until(
        async () => (await keyMessage(page)) === 'the list changed meanwhile; try again',
        'the refusal in the key bar',
      );
      assert.deepEqual(await dimmed(page), []);
      assert.equal(await selectedRow(page), D);
      assert.equal(await inView(page, rowSel(D)), true);
    },
  );

  await t.test(
    'a filter or a chip: no line, the drop sends the act for the server to say its line; Esc keeps the filter',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(FOUR));
      await page.locator('#list .list-filter').click();
      await page.keyboard.type('se');
      w.list(dragList(FOUR, { filtering: true }));
      await until(() => views(w).some((one) => one['filter'] === 'se'), 'the filter sent');
      await dragTo(page, at(await boxOf(page, rowSel(C))), at(await boxOf(page, rowSel(A)), 3));
      assert.equal((await line(page)).shown, false, 'no line under a filter');
      assert.deepEqual(await dimmed(page), [C]);
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await settle(page);
      assert.deepEqual(w.acts(), [], 'Esc: nothing sent');
      assert.equal(await page.locator('#list .list-filter').inputValue(), 'se', 'the filter kept');
      await dragAndDrop(
        page,
        at(await boxOf(page, rowSel(C))),
        at(await boxOf(page, rowSel(A)), 3),
      );
      const sent = await w.act(1);
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: C, within: 'open', before: C },
      ]);
      const filterLine =
        'clear the filter first: sessions move only while no filter or chip is set';
      w.answer(sent, { ok: false, error: filterLine });
      await until(async () => (await keyMessage(page)) === filterLine, 'the filter line');

      // A chip alone, no words.
      const chipped = await world(t, chromium, dragList(FOUR));
      await chipped.page.locator('#list .list-chip').first().click();
      chipped.w.list(dragList(FOUR, { filtering: true }));
      await until(
        () =>
          views(chipped.w).some((one) => Array.isArray(one['chips']) && one['chips'].length > 0),
        'a chip sent',
      );
      await dragTo(
        chipped.page,
        at(await boxOf(chipped.page, rowSel(C))),
        at(await boxOf(chipped.page, rowSel(A)), 3),
      );
      assert.equal((await line(chipped.page)).shown, false, 'no line under a chip');
      await chipped.page.mouse.up();
      await chipped.w.act(1);
      assert.deepEqual(actsFrom(chipped.w, 0), [
        { kind: 'reorder-to', sessionId: C, within: 'open', before: C },
      ]);
    },
  );

  await t.test(
    'a list that comes in the middle of a drag moves the rows under a still pointer: the drop names what is drawn then',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(FOUR));
      const c = await boxOf(page, rowSel(C));
      await dragTo(page, at(await boxOf(page, rowSel(A))), at(c, 3));
      const was = await line(page);
      assert.ok(Math.abs(was.y - (await gapAt(page, at(c, 3).y)).y) <= 2, 'the line before C');
      // C and D trade places, and B runs now (a row of two lines): the rows move under the pointer.
      w.list(dragList([{ id: A }, { id: B, term: TERM_B }, { id: D }, { id: C }]));
      await until(async () => (await drawnOrder(page))[2] === D, 'C and D traded places');
      const now = await gapAt(page, at(c, 3).y);
      assert.equal(now.before, D);
      assert.ok(Math.abs(now.y - was.y) > 4, `the rows moved under the pointer: ${now.y} ${was.y}`);
      await until(
        async () => Math.abs((await line(page)).y - now.y) <= 2,
        'the line placed again after the render, before the release',
      );
      await page.mouse.up();
      await w.act(1);
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: A, within: 'open', before: D },
      ]);
    },
  );

  await t.test(
    'the dragged row gone: no line, no act; the release click does nothing; the keyboard where it was',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(FOUR));
      await clickRow(page, D);
      const from = at(await boxOf(page, rowSel(B)));
      await dragTo(page, from, at(await boxOf(page, rowSel(A)), 3));
      w.list(dragList([{ id: A }, { id: C }, { id: D }]));
      await until(async () => !(await drawnOrder(page)).includes(B), 'B gone');
      assert.equal((await line(page)).shown, false);
      await page.mouse.move(from.x, from.y, { steps: 3 }); // over C now
      await page.mouse.up();
      await settle(page);
      assert.deepEqual(w.acts(), []);
      assert.equal(await selectedRow(page), D, 'the click on C selected nothing');
      assert.equal(await zone(page), 'Focus: list');
    },
  );

  await t.test(
    'Esc: no act, nothing to the terminal, and the keyboard back where it was at the press — the terminal, or the list',
    async (t) => {
      const rows = [{ id: A, term: TERM_A }, { id: B }, { id: C }];
      const { page, w } = await world(t, chromium, dragList(rows));
      await clickRow(page, A);
      await toZone(page, 'terminal');
      const from = w.sent.length;
      await dragTo(page, at(await boxOf(page, rowSel(C))), at(await boxOf(page, rowSel(A)), 3));
      assert.equal(await zone(page), 'Focus: list', 'the press moved the keyboard to the list');
      await page.keyboard.press('Escape');
      assert.equal((await line(page)).shown, false);
      assert.deepEqual(await dimmed(page), []);
      assert.equal(
        await page.evaluate(
          () => (document.querySelector('#list .list-body') as HTMLElement).dataset['dragging'],
        ),
        undefined,
        'no grabbing cursor once the drag ended',
      );
      await page.mouse.up();
      await settle(page);
      assert.deepEqual(w.acts(), []);
      assert.deepEqual(inputs(w, from), []);
      assert.equal(await zone(page), 'Focus: terminal');
      assert.equal(await active(page), 'in #terminal');
      assert.equal(await selectedRow(page), A);

      await toZone(page, 'list');
      await dragTo(page, at(await boxOf(page, rowSel(C))), at(await boxOf(page, rowSel(A)), 3));
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await settle(page);
      assert.deepEqual(w.acts(), []);
      assert.equal(await zone(page), 'Focus: list');
      assert.equal(await selectedRow(page), A);
    },
  );

  await t.test(
    'a held Esc reaches no terminal: its repeats are swallowed until it is released, also after the drag; the next Esc passes once',
    async (t) => {
      const rows = [{ id: A, term: TERM_A }, { id: B }, { id: C }];
      const { page, w } = await world(t, chromium, dragList(rows));
      await clickRow(page, A);
      await toZone(page, 'terminal');
      const from = w.sent.length;
      await dragTo(page, at(await boxOf(page, rowSel(C))), at(await boxOf(page, rowSel(A)), 3));
      await page.keyboard.down('Escape');
      await page.keyboard.down('Escape'); // a repeat
      await page.mouse.up();
      await until(async () => (await active(page)) === 'in #terminal', 'the terminal has it again');
      await page.keyboard.down('Escape'); // a repeat after the release
      await settle(page);
      assert.deepEqual(inputs(w, from), [], 'no input while the Esc is held');
      assert.deepEqual(w.acts(), []);
      await page.keyboard.up('Escape');
      await page.keyboard.press('Escape');
      await until(async () => inputs(w, from).length > 0, 'the new Esc reaches the terminal');
      await settle(page);
      assert.deepEqual(
        inputs(w, from).map((one) => one['data']),
        ['\x1b'],
      );
    },
  );

  await t.test(
    'the same place, and a release outside Open: nothing sent, the keyboard where it was',
    async (t) => {
      const rows = [{ id: A, term: TERM_A }, { id: B }, { id: C }];
      const { page, w } = await world(t, chromium, dragList(rows, { recent: [R1] }));
      await clickRow(page, A);
      await toZone(page, 'terminal');
      const b = await boxOf(page, rowSel(B));
      await dragAndDrop(page, at(b), at(b, -3));
      await settle(page);
      assert.deepEqual(w.acts(), []);
      assert.equal(await zone(page), 'Focus: terminal');
      assert.equal(await selectedRow(page), A);
      const right = await boxOf(page, '#terminal');
      await dragAndDrop(page, at(b), { x: right.x + 40, y: right.y + 40 });
      await settle(page);
      assert.deepEqual(w.acts(), []);
      assert.equal(await zone(page), 'Focus: terminal');
      assert.deepEqual(await dimmed(page), []);
    },
  );

  await t.test(
    'a press that moves 2 px is a click; a click, a double click and a caption click work as before',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(GROUPED));
      const b = at(await boxOf(page, rowSel(B)));
      await page.mouse.move(b.x, b.y);
      await page.mouse.down();
      await page.mouse.move(b.x + 2, b.y, { steps: 2 });
      await page.mouse.up();
      await until(async () => (await selectedRow(page)) === B, 'the short press selected B');
      await page.mouse.click(
        at(await boxOf(page, rowSel(A))).x,
        at(await boxOf(page, rowSel(A))).y,
      );
      await until(async () => (await selectedRow(page)) === A, 'a click selects A');
      const a = at(await boxOf(page, rowSel(A)));
      await page.mouse.dblclick(a.x, a.y);
      await until(
        () => w.acts().some((one) => one['kind'] === 'resume'),
        'a double click resumes A',
      );
      assert.deepEqual(
        actsFrom(w, 0).map((one) => [one['kind'], one['sessionId']]),
        [['resume', A]],
      );
      const caption = at(await boxOf(page, captionSel('GG-1')));
      const before = views(w).length;
      await page.mouse.click(caption.x, caption.y);
      await until(
        () =>
          views(w)
            .slice(before)
            .some((one) => Array.isArray(one['closed']) && one['closed'].length === 1),
        'the caption click closes the group',
      );
    },
  );

  await t.test(
    'the click after a drag selects nothing, gives no terminal the keyboard and toggles no group',
    async (t) => {
      const rows = [
        { id: A },
        { id: B, term: TERM_B },
        { id: G1, group: 'GG-1' },
        { id: G2, group: 'GG-1' },
      ];
      const { page, w } = await world(t, chromium, dragList(rows));
      await clickRow(page, A);
      const b = await boxOf(page, rowSel(B));
      await dragAndDrop(page, at(b), at(b, -4)); // its own place, released on itself
      await settle(page);
      assert.equal(await selectedRow(page), A);
      assert.equal(await zone(page), 'Focus: list');
      const caption = await boxOf(page, captionSel('GG-1'));
      const before = views(w).length;
      await dragAndDrop(page, at(caption, 4), at(caption, -4));
      await settle(page);
      assert.deepEqual(
        views(w)
          .slice(before)
          .filter((one) => one['closed'] !== undefined),
        [],
        'no view closing the group',
      );
      assert.deepEqual(w.acts(), []);
    },
  );

  await t.test(
    'no double click after a drag: a row clicked once, dragged, then pressed twice quickly is not resumed',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(FOUR));
      await clickRow(page, B);
      const b = at(await boxOf(page, rowSel(B)));
      await page.mouse.move(b.x, b.y);
      await page.mouse.down();
      await page.mouse.move(b.x + 8, b.y, { steps: 2 });
      await page.mouse.move(b.x, b.y, { steps: 2 });
      await page.mouse.up();
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
      await settle(page);
      assert.deepEqual(w.acts(), [], 'no resume');
    },
  );

  await t.test(
    'after a drop with the act unanswered the list does not scroll; dimmed until the list after the ok, which scrolls the dropped row into view',
    async (t) => {
      const ids = Array.from({ length: 12 }, (_, n) => sid(40 + n));
      const rows = ids.map((id) => ({ id }));
      const { page, w } = await world(t, chromium, dragList(rows), { width: 900, height: 360 });
      const last = ids[11] as string;
      await page.evaluate(() => {
        const body = document.querySelector('#list .list-body') as HTMLElement;
        body.scrollTop = body.scrollHeight;
      });
      assert.ok((await bodyTop(page)) > 0);
      // Pressed at the bottom, the list wheeled to its top during the drag (the dragged row out of
      // view), dropped before the second row: a scroll to the selection would bring the row back at
      // its old place.
      await dragTo(
        page,
        at(await boxOf(page, rowSel(last))),
        at(await boxOf(page, rowSel(last)), 3),
      );
      await page.mouse.wheel(0, -2000);
      await until(async () => (await bodyTop(page)) === 0, 'wheeled to the top');
      const target = await boxOf(page, rowSel(ids[1] as string));
      await page.mouse.move(at(target, 3).x, at(target, 3).y, { steps: 3 });
      await page.mouse.up();
      const sent = await w.act(1);
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: last, within: 'open', before: ids[1] },
      ]);
      await settle(page);
      assert.equal(await bodyTop(page), 0, 'no scroll while it waits');
      assert.equal(await selectedRow(page), last);
      const viewsAtAnswer = views(w).length;
      // The user scrolls away before the answer; the list of the new order brings the row back.
      await page.evaluate(() => {
        const body = document.querySelector('#list .list-body') as HTMLElement;
        body.scrollTop = body.scrollHeight;
      });
      w.holdViews(true); // the list of the new order comes late
      w.answer(sent, { ok: true });
      await until(() => views(w).length > viewsAtAnswer, 'the view after the ok');
      await settle(page);
      assert.deepEqual(await dimmed(page), [last], 'dimmed until the new list');
      w.holdViews(false);
      w.list(dragList([ids[0] as string, last, ...ids.slice(1, 11)].map((id) => ({ id }))));
      await until(async () => (await dimmed(page)).length === 0, 'undimmed by the new list');
      await until(() => inView(page, rowSel(last)), 'the dropped row in view');
    },
  );

  await t.test(
    'while a drop is unanswered, another selection made by the arrow keys is scrolled into view',
    async (t) => {
      const ids = Array.from({ length: 12 }, (_, n) => sid(40 + n));
      const { page, w } = await world(t, chromium, dragList(ids.map((id) => ({ id }))), {
        width: 900,
        height: 360,
      });
      const last = ids[11] as string;
      await page.evaluate(() => {
        const body = document.querySelector('#list .list-body') as HTMLElement;
        body.scrollTop = body.scrollHeight;
      });
      // Dragged from the bottom, the list wheeled to its top, dropped before the second row.
      await dragTo(
        page,
        at(await boxOf(page, rowSel(last))),
        at(await boxOf(page, rowSel(last)), 3),
      );
      await page.mouse.wheel(0, -2000);
      await until(async () => (await bodyTop(page)) === 0, 'wheeled to the top');
      const target = await boxOf(page, rowSel(ids[1] as string));
      await page.mouse.move(at(target, 3).x, at(target, 3).y, { steps: 3 });
      await page.mouse.up();
      await w.act(1);
      await settle(page);
      assert.equal(await bodyTop(page), 0, 'no scroll to the dropped row');
      assert.equal(await zone(page), 'Focus: list');
      const other = ids[10] as string;
      assert.equal(await inView(page, rowSel(other)), false);
      await page.keyboard.press('ArrowUp'); // from the dropped row, still drawn at its old place
      await until(async () => (await selectedRow(page)) === other, 'the row above it selected');
      await until(() => inView(page, rowSel(other)), 'the selected row in view');
    },
  );

  await t.test(
    'beyond the fold: after a refusal the selected row is brought into view',
    async (t) => {
      const ids = Array.from({ length: 12 }, (_, n) => sid(40 + n));
      const { page, w } = await world(t, chromium, dragList(ids.map((id) => ({ id }))), {
        width: 900,
        height: 360,
      });
      const last = ids[11] as string;
      await page.evaluate(() => {
        const body = document.querySelector('#list .list-body') as HTMLElement;
        body.scrollTop = body.scrollHeight;
      });
      await dragAndDrop(
        page,
        at(await boxOf(page, rowSel(last))),
        at(await boxOf(page, rowSel(ids[9] as string)), 3),
      );
      const sent = await w.act(1);
      await page.evaluate(() => {
        (document.querySelector('#list .list-body') as HTMLElement).scrollTop = 0;
      });
      assert.equal(await inView(page, rowSel(last)), false);
      w.answer(sent, { ok: false, error: 'the list changed meanwhile; try again' });
      await until(() => inView(page, rowSel(last)), 'the selected row in view after the refusal');
      assert.equal(await selectedRow(page), last);
    },
  );

  await t.test(
    'beyond the fold: a closed caption dropped is brought into view by the list after the ok',
    async (t) => {
      const ids = Array.from({ length: 10 }, (_, n) => sid(40 + n));
      const rows: RowSpec[] = [
        ...ids.map((id) => ({ id })),
        { id: H1, group: 'HH-1' },
        { id: H2, group: 'HH-1' },
      ];
      const { page, w } = await world(
        t,
        chromium,
        (sent) => dragList(rows, { closed: closedByPage(sent) }),
        { width: 900, height: 360 },
      );
      await page.locator(captionSel('HH-1')).click(); // the page closes the group
      await page.locator(`${cardSel('HH-1')}[data-open="false"]`).waitFor();
      await page.evaluate(() => {
        const body = document.querySelector('#list .list-body') as HTMLElement;
        body.scrollTop = body.scrollHeight;
      });
      await dragAndDrop(
        page,
        at(await boxOf(page, captionSel('HH-1'))),
        at(await boxOf(page, rowSel(ids[8] as string)), 3),
      );
      const sent = await w.act(1);
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: H1, within: 'open', before: ids[8] },
      ]);
      await page.evaluate(() => {
        (document.querySelector('#list .list-body') as HTMLElement).scrollTop = 0;
      });
      w.answer(sent, { ok: true });
      const moved: RowSpec[] = [
        ...ids.slice(0, 8).map((id) => ({ id })),
        { id: H1, group: 'HH-1' },
        { id: H2, group: 'HH-1' },
        ...ids.slice(8).map((id) => ({ id })),
      ];
      w.list(() => dragList(moved, { closed: closedByPage(w.sent) }));
      await until(() => inView(page, captionSel('HH-1')), 'the dropped caption in view');
    },
  );

  await t.test(
    'a window blur in the middle of a drag: no line; a release over another place sends nothing, one on the pressed row selects nothing',
    async (t) => {
      for (const onPressed of [false, true]) {
        const { page, w } = await world(t, chromium, dragList(FOUR));
        await clickRow(page, A);
        const c = at(await boxOf(page, rowSel(C)));
        const target = at(await boxOf(page, rowSel(A)), 3);
        await dragTo(page, c, target);
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        assert.equal((await line(page)).shown, false);
        if (onPressed) await page.mouse.move(c.x, c.y, { steps: 3 });
        else await page.mouse.move(target.x, target.y + 1, { steps: 2 }); // still before A
        await page.mouse.up();
        await settle(page);
        assert.deepEqual(w.acts(), [], `released on the pressed row: ${onPressed}`);
        assert.equal(await selectedRow(page), A, `released on the pressed row: ${onPressed}`);
        assert.equal(await zone(page), 'Focus: list');
      }
    },
  );

  await t.test(
    'a release that went to another window: once the window has the focus again a new Esc reaches the terminal, once; a click made by a key acts; the late release is no click, the next press is',
    async (t) => {
      const rows = [{ id: A, term: TERM_A }, { id: B }, { id: C }];
      const { page, w } = await world(t, chromium, dragList(rows));
      await clickRow(page, A);
      await toZone(page, 'terminal');
      const from = w.sent.length;
      await dragTo(page, at(await boxOf(page, rowSel(C))), at(await boxOf(page, rowSel(A)), 3));
      // The window loses the focus; the release goes to another window (none comes here).
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await until(async () => (await active(page)) === 'in #terminal', 'the terminal has it again');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.keyboard.press('Escape');
      await until(async () => inputs(w, from).length > 0, 'the Esc reaches the terminal');
      await settle(page);
      assert.deepEqual(
        inputs(w, from).map((one) => one['data']),
        ['\x1b'],
      );
      // The mouse's clicks are swallowed until the next press; a click made by a key is not: Space
      // on a focused chip turns it on.
      const viewsBefore = views(w).length;
      await page.locator('#list .list-chip').first().focus();
      await page.keyboard.press('Space');
      await until(
        () =>
          views(w)
            .slice(viewsBefore)
            .some((one) => Array.isArray(one['chips']) && one['chips'].length === 1),
        'the chip turned on by Space',
      );
      // The button, still down here, comes up over the pressed row: no click, no act.
      await page.mouse.move(at(await boxOf(page, rowSel(C))).x, at(await boxOf(page, rowSel(C))).y);
      await page.mouse.up();
      await settle(page);
      assert.deepEqual(w.acts(), []);
      assert.equal(await selectedRow(page), A);
      // The next press is a click again.
      const b = at(await boxOf(page, rowSel(B)));
      await page.mouse.click(b.x, b.y);
      await until(async () => (await selectedRow(page)) === B, 'a click after it selects B');
    },
  );

  await t.test(
    'a dialog shown in the middle of a drag: a move, then the release, sends and selects nothing; so does a release with no move after it',
    async (t) => {
      for (const moveAfter of [true, false]) {
        const { page, w } = await world(t, chromium, dragList(FOUR));
        await clickRow(page, A);
        await toZone(page, 'list');
        const c = at(await boxOf(page, rowSel(C)));
        await dragTo(page, c, at(await boxOf(page, rowSel(B)), 3));
        await page.keyboard.press('l'); // the label dialog of the selected session
        await until(
          () =>
            page.evaluate(() =>
              [...document.querySelectorAll('[role="dialog"]')].some((one) =>
                one.checkVisibility(),
              ),
            ),
          'the dialog shown',
        );
        if (moveAfter) await page.mouse.move(c.x, c.y - 30, { steps: 3 });
        await page.mouse.up();
        await settle(page);
        assert.deepEqual(w.acts(), [], `move after: ${moveAfter}`);
        assert.equal(await selectedRow(page), A, `move after: ${moveAfter}`);
        assert.equal((await line(page)).shown, false);
        assert.deepEqual(await dimmed(page), []);
      }
    },
  );

  await t.test(
    'a pointercancel in the middle of a drag: no line, the release sends nothing; the next drag works',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(FOUR));
      await page.evaluate(() => {
        addEventListener(
          'pointerdown',
          (event) => {
            (window as unknown as { lastPointer: number }).lastPointer = event.pointerId;
          },
          true,
        );
      });
      await dragTo(page, at(await boxOf(page, rowSel(C))), at(await boxOf(page, rowSel(A)), 3));
      await page.evaluate(() => {
        const pointerId = (window as unknown as { lastPointer: number }).lastPointer;
        const body = document.querySelector('#list .list-body') as HTMLElement;
        body.dispatchEvent(new PointerEvent('pointercancel', { pointerId, bubbles: true }));
      });
      assert.equal((await line(page)).shown, false);
      const below = await boxOf(page, '#list .list-body');
      await page.mouse.move(below.x + 60, below.y + below.height - 4, { steps: 3 });
      await page.mouse.up();
      await settle(page);
      assert.deepEqual(w.acts(), []);
      await dragAndDrop(
        page,
        at(await boxOf(page, rowSel(C))),
        at(await boxOf(page, rowSel(A)), 3),
      );
      await w.act(1);
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: C, within: 'open', before: A },
      ]);
    },
  );

  await t.test(
    'a wheel turned in the middle of a drag moves the line with the content',
    async (t) => {
      const ids = Array.from({ length: 14 }, (_, n) => sid(40 + n));
      const { page, w } = await world(t, chromium, dragList(ids.map((id) => ({ id }))), {
        width: 900,
        height: 360,
      });
      const target = await boxOf(page, rowSel(ids[4] as string));
      await dragTo(page, at(await boxOf(page, rowSel(ids[0] as string))), at(target, 3));
      const was = await line(page);
      assert.equal(was.shown, true);
      await page.mouse.wheel(0, 50);
      await until(async () => (await bodyTop(page)) > 0, 'the list scrolled');
      // Before the release: the line at the gap the scrolled content puts under the pointer.
      const now = await gapAt(page, target.y + 3);
      assert.ok(
        Math.abs(now.y - was.y) > 4,
        `the content moved under the pointer: ${now.y} ${was.y}`,
      );
      await until(
        async () => Math.abs((await line(page)).y - now.y) <= 2,
        'the line placed again after the scroll',
      );
      assert.notEqual(now.before, ids[4]);
      await page.mouse.up();
      const sent = await w.act(1);
      assert.equal(
        sent['before'],
        now.before,
        'the drop names the place under the pointer after the scroll',
      );
    },
  );

  await t.test(
    'a drop while a key move waits for its answer sends and selects nothing',
    async (t) => {
      const { page, w } = await world(t, chromium, dragList(FOUR));
      await clickRow(page, B);
      await toZone(page, 'list');
      await page.keyboard.press('Shift+ArrowUp');
      await w.act(1);
      await dragAndDrop(
        page,
        at(await boxOf(page, rowSel(D))),
        at(await boxOf(page, rowSel(A)), 3),
      );
      await settle(page);
      assert.equal(w.acts().length, 1, 'only the key move');
      assert.equal(await selectedRow(page), B);
      assert.deepEqual(await dimmed(page), []);
    },
  );

  await t.test(
    'the list scrolls while a drag is held at its edges: down to the end (the drop then last), back up to its top, and stops once the pointer leaves the zone',
    async (t) => {
      const ids = Array.from({ length: 9 }, (_, n) => sid(40 + n));
      const { page, w } = await world(t, chromium, dragList(ids.map((id) => ({ id }))), {
        width: 900,
        height: 360,
      });
      const body = await boxOf(page, '#list .list-body');
      const scrolls = await page.evaluate(() => {
        const one = document.querySelector('#list .list-body') as HTMLElement;
        return one.scrollHeight > one.clientHeight;
      });
      assert.ok(scrolls, 'the list is taller than its body');
      const x = body.x + 60;
      await dragTo(page, at(await boxOf(page, rowSel(ids[0] as string))), {
        x,
        y: body.y + body.height - 4,
      });
      await page.waitForFunction(
        () => (document.querySelector('#list .list-body') as HTMLElement).scrollTop > 0,
        null,
        { timeout: PAGE_WAIT_MS },
      );
      await page.waitForFunction(
        () => {
          const one = document.querySelector('#list .list-body') as HTMLElement;
          return one.scrollTop + one.clientHeight >= one.scrollHeight - 1;
        },
        null,
        { timeout: PAGE_WAIT_MS },
      );
      await page.mouse.move(x, body.y + 3, { steps: 4 });
      await page.waitForFunction(
        () => (document.querySelector('#list .list-body') as HTMLElement).scrollTop === 0,
        null,
        { timeout: PAGE_WAIT_MS },
      );
      // Out of the zone: the loop stops (two frames later the list is where it was).
      await page.mouse.move(x, body.y + body.height - 4, { steps: 2 });
      await page.waitForFunction(
        () => (document.querySelector('#list .list-body') as HTMLElement).scrollTop > 0,
        null,
        { timeout: PAGE_WAIT_MS },
      );
      await page.mouse.move(x, body.y + body.height / 2, { steps: 2 });
      const still = await page.evaluate(async () => {
        const one = document.querySelector('#list .list-body') as HTMLElement;
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        await frame();
        const first = one.scrollTop;
        await frame();
        await frame();
        return [first, one.scrollTop];
      });
      assert.equal(still[1], still[0], 'no scroll out of the zone');
      // Back down to the end, and the drop there: last.
      await page.mouse.move(x, body.y + body.height - 4, { steps: 2 });
      await page.waitForFunction(
        () => {
          const one = document.querySelector('#list .list-body') as HTMLElement;
          return one.scrollTop + one.clientHeight >= one.scrollHeight - 1;
        },
        null,
        { timeout: PAGE_WAIT_MS },
      );
      await page.mouse.up();
      await w.act(1);
      assert.deepEqual(actsFrom(w, 0), [
        { kind: 'reorder-to', sessionId: ids[0], within: 'open', before: null },
      ]);
    },
  );

  await t.test('a pen drags as the mouse does', async (t) => {
    const { page, w } = await world(t, chromium, dragList(FOUR));
    const cdp = await page.context().newCDPSession(page);
    const from = at(await boxOf(page, rowSel(C)));
    const to = at(await boxOf(page, rowSel(A)), 3);
    const base = { x: from.x, button: 'left', pointerType: 'pen' } as const;
    await cdp.send('Input.dispatchMouseEvent', {
      ...base,
      y: from.y,
      type: 'mouseMoved',
      button: 'none',
    });
    await cdp.send('Input.dispatchMouseEvent', {
      ...base,
      y: from.y,
      type: 'mousePressed',
      buttons: 1,
      clickCount: 1,
    });
    for (const y of [from.y - 4, from.y - 12, (from.y + to.y) / 2, to.y]) {
      await cdp.send('Input.dispatchMouseEvent', { ...base, y, type: 'mouseMoved', buttons: 1 });
    }
    assert.equal((await line(page)).shown, true, 'the line under a pen');
    await cdp.send('Input.dispatchMouseEvent', {
      ...base,
      y: to.y,
      type: 'mouseReleased',
      buttons: 0,
      clickCount: 1,
    });
    await w.act(1);
    assert.deepEqual(actsFrom(w, 0), [
      { kind: 'reorder-to', sessionId: C, within: 'open', before: A },
    ]);
  });

  await t.test('touch still scrolls the list: no line, nothing dimmed, no act (A5)', async (t) => {
    const ids = Array.from({ length: 14 }, (_, n) => sid(40 + n));
    const { page, w } = await world(t, chromium, dragList(ids.map((id) => ({ id }))), {
      width: 900,
      height: 360,
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    const from = at(await boxOf(page, rowSel(ids[5] as string)));
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: from.x, y: from.y }],
    });
    let lineSeen = false;
    let dimSeen = false;
    for (let dy = 10; dy <= 120; dy += 10) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: from.x, y: from.y - dy }],
      });
      lineSeen ||= (await line(page)).shown;
      dimSeen ||= (await dimmed(page)).length > 0;
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(
      () => (document.querySelector('#list .list-body') as HTMLElement).scrollTop > 0,
      null,
      { timeout: PAGE_WAIT_MS },
    );
    assert.equal(lineSeen, false, 'no line');
    assert.equal(dimSeen, false, 'nothing dimmed');
    await settle(page);
    assert.deepEqual(w.acts(), []);
  });

  await t.test("the help's line of Shift+↑ and Shift+↓ names the drag", async (t) => {
    const { page } = await world(t, chromium, dragList(FOUR));
    await page.keyboard.press('Control+Shift+H');
    await page.waitForSelector('#help:not([hidden])');
    const lines = await page.evaluate(() =>
      [...document.querySelectorAll('#help [data-zone="list"] .help-line')].map((line) => ({
        keys: [...line.querySelectorAll('kbd')].map((kbd) => kbd.textContent ?? ''),
        text: line.textContent ?? '',
      })),
    );
    const moving = lines.find((line) => line.keys.includes('Shift+↑'));
    assert.deepEqual(moving?.keys, ['Shift+↑', 'Shift+↓']);
    assert.match(moving?.text ?? '', /drag it \(or a group by its caption\) with the mouse/);
  });

  await t.test(
    'against a real server: S2 dragged above S1, the slot chords reach the rows at their new numbers',
    async (t) => {
      const l = await launched(t, chromium);
      const { page, d } = l;
      d.resumable(S1);
      d.resumable(S2);
      await resumeHere(page, S1);
      await resumeHere(page, S2);
      await until(async () => {
        const order = await drawnOrder(page);
        return order.indexOf(S1) === 0 && order.indexOf(S2) === 1;
      }, 'S1 and S2 in slots 1 and 2');
      await dragAndDrop(
        page,
        at(await boxOf(page, rowSel(S2))),
        at(await boxOf(page, rowSel(S1)), 3),
      );
      await until(async () => (await drawnOrder(page))[0] === S2, 'S2 drawn first');
      assert.equal(await selectedRow(page), S2);
      assert.equal(await zone(page), 'Focus: list', 'the list keeps the keyboard after a drop');
      await page.keyboard.press('Control+Shift+1');
      await until(async () => (await selectedRow(page)) === S2, 'Ctrl+Shift+1 reaches S2');
      await page.keyboard.press('Control+Shift+2');
      await until(async () => (await selectedRow(page)) === S1, 'Ctrl+Shift+2 reaches S1');
      assert.deepEqual(l.problems, []);
    },
  );
});
