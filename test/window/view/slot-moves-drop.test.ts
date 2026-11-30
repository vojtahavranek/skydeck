// S2 12.9 (dragging): a session of Open dropped at a place the page names by session ids — a
// single row up and down, a group by its caption (open or closed), a row inside its group, a row of
// a group carried out with it — over the same units as the key move, and the numbers handed out
// again by the same rule (`assignSlots`). The rows are built through `buildListMessage`'s inputs, so
// the blocks are the real ones.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { RowPayload } from '../../../src/window/protocol.ts';
import { planDrop } from '../../../src/window/reorder.ts';
import { buildListMessage, openRows } from '../../../src/window/view/build.ts';
import { placedRows, planPlace, REORDER_REFUSALS } from '../../../src/window/view/slot-moves.ts';
import type { DropPlace } from '../../../src/window/view/slot-moves.ts';
import {
  applied,
  drawn,
  generatedWorld,
  generator,
  nOf,
  picker,
  sid,
  world,
} from '../../helpers/open-world.ts';
import type { Input } from '../../helpers/open-world.ts';

/** A place by session numbers: `n` dropped before `before` (null: last). */
function at(n: number, before: number | null, within: 'open' | 'group' = 'open'): DropPlace {
  return { sessionId: sid(n), within, before: before === null ? null : sid(before) };
}

/** Drop `place` and return Open as drawn afterwards (or the refusal): the rule's order kept and
 *  its slots applied. */
function drop(input: Input, place: DropPlace): string[] | string {
  const plan = planPlace(openRows(input), place);
  if (!plan.ok) return plan.error;
  return drawn(applied({ ...input, openOrder: plan.rows.map((row) => row.id) }, plan.slots));
}

/** The server's drop (`planDrop`), applied as the server applies it; the plan's outcome. */
function dropOn(input: Input, place: DropPlace, showDone = true): string[] | string {
  const plan = planDrop(input, showDone, place);
  if (!plan.ok) return plan.error;
  if ('unchanged' in plan) return 'unchanged';
  return drawn(applied({ ...input, openOrder: plan.order }, plan.slots));
}

const four = (): Input =>
  world([
    { n: 1, slot: 1 },
    { n: 2, slot: 2 },
    { n: 3, slot: 3 },
    { n: 4, slot: 4 },
  ]);

/** 1, a block G of 2 and 3, 4. */
const withBlock = (): Input =>
  world([
    { n: 1, slot: 1 },
    { n: 2, slot: 2, group: 'G' },
    { n: 3, slot: 3, group: 'G' },
    { n: 4, slot: 4 },
  ]);

describe('dropping a single row', () => {
  test('to the first place, up, down, to the last place; the numbers follow from the top', () => {
    const input = four();
    assert.deepEqual(drawn(input), ['1:1', '2:2', '3:3', '4:4']);
    assert.deepEqual(drop(input, at(3, 1)), ['3:1', '1:2', '2:3', '4:4']);
    assert.deepEqual(drop(input, at(4, 2)), ['1:1', '4:2', '2:3', '3:4']);
    assert.deepEqual(drop(input, at(1, 4)), ['2:1', '3:2', '1:3', '4:4']);
    assert.deepEqual(drop(input, at(1, null)), ['2:1', '3:2', '4:3', '1:4']);
    assert.deepEqual(dropOn(input, at(1, null)), ['2:1', '3:2', '4:3', '1:4']);
  });

  test('a single row dropped before a block, and after it', () => {
    const input = withBlock();
    assert.deepEqual(drop(input, at(4, 2)), ['1:1', '4:2', '2:3', '3:4']);
    assert.deepEqual(drop(input, at(1, 4)), ['2:1', '3:2', '1:3', '4:4']);
  });

  test('a terminal without a number dropped above numbered rows gains one, the last numbered loses its own', () => {
    const input = world([
      { n: 1, slot: 1 },
      { n: 2, slot: 2 },
      { n: 3, slot: null },
    ]);
    assert.deepEqual(drawn(input), ['1:1', '2:2', '3:-']);
    assert.deepEqual(dropOn(input, at(3, 1)), ['3:1', '1:2', '2:-']);
  });

  test('a session running elsewhere, or in the background, dropped to the top: no number', () => {
    const input = world([
      { n: 1, slot: 1 },
      { n: 2, slot: 2 },
      { n: 5, elsewhere: 'other' },
      { n: 6, elsewhere: 'background' },
    ]);
    assert.deepEqual(drawn(input), ['1:1', '2:2', '5:-', '6:-']);
    assert.deepEqual(dropOn(input, at(5, 1)), ['5:-', '1:1', '2:2', '6:-']);
    assert.deepEqual(dropOn(input, at(6, 1)), ['6:-', '1:1', '2:2', '5:-']);
  });
});

describe('dropping a group, and a row of a group', () => {
  test('a group by its caption (its first row) moves whole, up and to the last place', () => {
    const input = withBlock();
    assert.deepEqual(dropOn(input, at(2, 1)), ['2:1', '3:2', '1:3', '4:4']);
    assert.deepEqual(dropOn(input, at(2, null)), ['1:1', '4:2', '2:3', '3:4']);
  });

  test("a closed group by its caption's head, and a closed group as the place: a view naming it closed changes nothing", () => {
    const input = withBlock();
    const view = {
      filter: '',
      unfolded: [],
      showDone: false,
      selected: null,
      closed: [{ section: 'open' as const, group: 'G' }],
    };
    const open = (one: Input) =>
      buildListMessage({ ...one, selected: null, view }).sections.find(
        (section) => section.name === 'open',
      );
    const caption = open(input)?.closedStacks[0];
    assert.ok(caption !== undefined);
    assert.equal(caption.head, sid(2));
    // The caption dragged above row 1.
    const up = planDrop(input, false, { sessionId: caption.head, within: 'open', before: sid(1) });
    assert.ok(up.ok && !('unchanged' in up));
    const after = open(applied({ ...input, openOrder: up.order }, up.slots));
    assert.deepEqual(
      after?.rows.map((row) => [nOf(row), row.slot]),
      [
        [1, 3],
        [4, 4],
      ],
    );
    assert.deepEqual(
      after?.closedStacks.map((one) => [one.group, one.at]),
      [['G', 0]],
    );
    // Row 4 dropped before the closed group: before its caption's head.
    assert.deepEqual(dropOn(input, { ...at(4, null), before: caption.head }), [
      '1:1',
      '4:2',
      '2:3',
      '3:4',
    ]);
  });

  test("a row inside its group: first and last of it; the block stays where it was, its first row the block's head", () => {
    const input = world([
      { n: 4, slot: 1 },
      { n: 1, slot: 2, group: 'G' },
      { n: 2, slot: 3, group: 'G' },
      { n: 3, slot: 4, group: 'G' },
      { n: 5, slot: 5 },
    ]);
    assert.deepEqual(drawn(input), ['4:1', '1:2', '2:3', '3:4', '5:5']);
    assert.deepEqual(dropOn(input, at(3, 1, 'group')), ['4:1', '3:2', '1:3', '2:4', '5:5']);
    assert.deepEqual(dropOn(input, at(1, null, 'group')), ['4:1', '2:2', '3:3', '1:4', '5:5']);
    assert.deepEqual(dropOn(input, at(1, 3, 'group')), ['4:1', '2:2', '1:3', '3:4', '5:5']);
    const plan = planDrop(input, true, at(3, 1, 'group'));
    assert.ok(plan.ok && !('unchanged' in plan));
    const shown = openRows(applied({ ...input, openOrder: plan.order }, plan.slots));
    assert.deepEqual(
      shown.map((row) => [nOf(row), row.stack?.role ?? null]),
      [
        [4, null],
        [3, 'head'],
        [1, 'member'],
        [2, 'member'],
        [5, null],
      ],
    );
  });

  test('a row of a group dropped anywhere else carries its whole group, up and down', () => {
    const input = withBlock();
    assert.deepEqual(dropOn(input, at(3, 1)), ['2:1', '3:2', '1:3', '4:4']);
    assert.deepEqual(dropOn(input, at(3, null)), ['1:1', '4:2', '2:3', '3:4']);
  });

  test('a group passes another group as one unit', () => {
    const input = world([
      { n: 1, slot: 1, group: 'G' },
      { n: 2, slot: 2, group: 'G' },
      { n: 3, slot: 3, group: 'H' },
      { n: 4, slot: 4, group: 'H' },
    ]);
    assert.deepEqual(dropOn(input, at(4, 1)), ['3:1', '4:2', '1:3', '2:4']);
    assert.deepEqual(dropOn(input, at(1, null)), ['3:1', '4:2', '1:3', '2:4']);
  });
});

describe('the place where it already is: unchanged, nothing written', () => {
  test('a single row: before itself, before the next unit, last while last', () => {
    const input = withBlock();
    assert.equal(dropOn(input, at(1, 1)), 'unchanged');
    assert.equal(dropOn(input, at(1, 2)), 'unchanged');
    assert.equal(dropOn(input, at(4, null)), 'unchanged');
    assert.deepEqual(drop(input, at(1, 2)), drawn(input));
  });

  test('a group: before its own first row, before the next unit, last while last', () => {
    const input = withBlock();
    assert.equal(dropOn(input, at(2, 2)), 'unchanged');
    assert.equal(dropOn(input, at(3, 2)), 'unchanged');
    assert.equal(dropOn(input, at(2, 4)), 'unchanged');
    const last = world([
      { n: 1, slot: 1 },
      { n: 2, slot: 2, group: 'G' },
      { n: 3, slot: 3, group: 'G' },
    ]);
    assert.equal(dropOn(last, at(3, null)), 'unchanged');
  });

  test('a row inside its group: before itself, before the row after it, last while last', () => {
    const input = withBlock();
    assert.equal(dropOn(input, at(2, 2, 'group')), 'unchanged');
    assert.equal(dropOn(input, at(2, 3, 'group')), 'unchanged');
    assert.equal(dropOn(input, at(3, null, 'group')), 'unchanged');
  });
});

describe('a place the rows do not have: the list changed meanwhile', () => {
  test('the session not in Open, or under Recent', () => {
    const input = world([
      { n: 1, slot: 1 },
      { n: 2, slot: 2 },
      { n: 3, slot: 3, ended: 'week' },
    ]);
    assert.equal(dropOn(input, at(42, 1)), REORDER_REFUSALS.changed);
    assert.equal(dropOn(input, at(3, 1)), REORDER_REFUSALS.changed);
  });

  test('`before` not in Open, or not the first row of a unit', () => {
    const input = withBlock();
    assert.equal(dropOn(input, at(1, 42)), REORDER_REFUSALS.changed);
    assert.equal(dropOn(input, at(1, 3)), REORDER_REFUSALS.changed);
    assert.equal(dropOn(input, at(4, 3)), REORDER_REFUSALS.changed);
  });

  test('inside a group: `before` not a row of the same block, or the row in no block', () => {
    const input = world([
      { n: 1, slot: 1, group: 'G' },
      { n: 2, slot: 2, group: 'G' },
      { n: 3, slot: 3, group: 'H' },
      { n: 4, slot: 4, group: 'H' },
      { n: 5, slot: 5 },
    ]);
    assert.equal(dropOn(input, at(1, 3, 'group')), REORDER_REFUSALS.changed);
    assert.equal(dropOn(input, at(1, 5, 'group')), REORDER_REFUSALS.changed);
    assert.equal(dropOn(input, at(5, 1, 'group')), REORDER_REFUSALS.changed);
    assert.equal(dropOn(input, at(5, null, 'group')), REORDER_REFUSALS.changed);
    assert.deepEqual(placedRows(openRows(input), at(42, null, 'group')), {
      ok: false,
      error: REORDER_REFUSALS.changed,
    });
  });
});

test('a session two terminals of the window show: a drop that would not read as intended is refused with its own line', () => {
  // Session 1 in slot 1 and, after a `/resume` inside a terminal, in slot 2 too; 2 and 3 a block in
  // 3 and 4. Dropped after the block, 1 would get 4: its row would go to the terminal in slot 2.
  const input = world([
    { n: 1, slot: 1, twin: 2 },
    { n: 2, slot: 3, group: 'G' },
    { n: 3, slot: 4, group: 'G' },
  ]);
  assert.equal(dropOn(input, at(1, null)), REORDER_REFUSALS.twins);
  assert.equal(dropOn(input, at(2, 1)), REORDER_REFUSALS.twins);
  // A drop the twin does not spoil goes through: 3 first of the block.
  assert.notEqual(typeof dropOn(input, at(3, 2, 'group')), 'string');
});

test('a property over the generated Opens of the key move: after a drop the visible order is the one intended, the numbers are handed out from the top among the window terminals and the set of slots stays; only a session two terminals show refuses one', () => {
  let dropped = 0;
  let carried = 0;
  let inGroup = 0;
  let unchanged = 0;
  let twinsRefused = 0;
  for (let seed = 1; seed <= 1000; seed += 1) {
    const random = generator(seed);
    const pick = picker(random);
    const { specs, input, earlier } = generatedWorld(random, pick);
    const showDone = pick([true, false]);
    const before = openRows(input, showDone);
    if (before.length === 0) continue;
    // The units as the page draws them: a block (consecutive rows of one stack head) or a row.
    const units: RowPayload[][] = [];
    for (const row of before) {
      const last = units.at(-1);
      const head = row.stack?.head ?? null;
      if (head !== null && last?.[0]?.stack?.head === head) last.push(row);
      else units.push([row]);
    }
    const subject = pick(before);
    const own = units.find((unit) => unit.includes(subject));
    assert.ok(own !== undefined);
    const within = own.length > 1 && random() < 0.5 ? 'group' : 'open';
    const target =
      within === 'group'
        ? pick([...own.map((row) => row.id), null])
        : pick([...units.map((unit) => unit[0]?.id ?? ''), null]);
    const place: DropPlace = { sessionId: subject.id, within, before: target };
    const intended = placedRows(before, place);
    const label = `seed ${seed}: ${JSON.stringify(specs)} after ${earlier} moves, drop ${JSON.stringify(place)}, showDone ${showDone}`;
    assert.ok(intended.ok, label);
    const plan = planDrop(input, showDone, place);
    if (!plan.ok) {
      assert.equal(plan.error, REORDER_REFUSALS.twins, label);
      assert.ok(
        specs.some((spec) => spec.twin !== undefined),
        label,
      );
      twinsRefused += 1;
      continue;
    }
    if ('unchanged' in plan) {
      assert.deepEqual(
        intended.rows.map((row) => row.id),
        before.map((row) => row.id),
        label,
      );
      unchanged += 1;
      continue;
    }
    dropped += 1;
    if (within === 'group') inGroup += 1;
    else if (own.length > 1) carried += 1;
    const after = applied({ ...input, openOrder: plan.order }, plan.slots);
    const shown = openRows(after, showDone);
    assert.deepEqual(
      shown.map((row) => row.id),
      intended.rows.map((row) => row.id),
      label,
    );
    const numbers = (rows: readonly RowPayload[]): number[] =>
      rows.flatMap((row) => (row.terminal === null || row.slot === null ? [] : [row.slot]));
    const kept = [...numbers(openRows(input, true))].sort((a, b) => a - b);
    const windowRows = openRows(after, true).filter((row) => row.terminal !== null);
    assert.deepEqual(
      windowRows.map((row) => row.slot),
      windowRows.map((_, index) => kept[index] ?? null),
      label,
    );
    assert.ok(
      openRows(after, true).every((row) => row.terminal !== null || row.slot === null),
      label,
    );
    const all = (terminals: readonly { slot: number | null }[]): number[] =>
      terminals.flatMap((term) => (term.slot === null ? [] : [term.slot])).sort((a, b) => a - b);
    const afterAll = all(after.terminals);
    assert.deepEqual(afterAll, all(input.terminals), label);
    assert.equal(new Set(afterAll).size, afterAll.length, label);
  }
  assert.ok(dropped > 300, `only ${dropped} of the generated drops were made`);
  assert.ok(carried > 20, `only ${carried} drops carried a group`);
  assert.ok(inGroup > 20, `only ${inGroup} drops inside a group`);
  assert.ok(unchanged > 20, `only ${unchanged} drops at the same place`);
  assert.ok(twinsRefused > 0, 'the generator met a drop that two terminals of a session refuse');
});
