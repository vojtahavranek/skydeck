// Dragging a session of Open (S2 12.9, dragging), the pure part (web/list-drag-place.js): when a
// press becomes a drag, how fast the list scrolls at its edges, and the place under the pointer
// over Open as drawn — between units by their middles, a card snapped to its nearer edge, a row of
// a group among its own card's rows, nothing outside Open's area, and the place where the thing
// already is.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  dropPlace,
  EDGE_PX,
  EDGE_STEP_PX,
  edgeStep,
  PRESS_SLIP,
  pressBegun,
} from '../../web/list-drag-place.js';
import type { OpenBox, UnitBox } from '../../web/list-drag-place.js';

describe('a press becomes a drag', () => {
  test(`only past ${PRESS_SLIP} px from the press, as whole px, in any direction`, () => {
    assert.equal(PRESS_SLIP, 3);
    assert.equal(pressBegun(100, 100, 103, 100), false);
    assert.equal(pressBegun(100, 100, 100, 97), false);
    assert.equal(pressBegun(100, 100, 102, 102), false);
    assert.equal(pressBegun(100, 100, 103.4, 100), false);
    assert.equal(pressBegun(100, 100, 104, 100), true);
    assert.equal(pressBegun(100, 100, 100, 96), true);
    assert.equal(pressBegun(100, 100, 103, 103), true);
  });
});

describe('the scroll at the edges', () => {
  const top = 100;
  const bottom = 400;

  test('nothing in the middle and outside the list', () => {
    assert.equal(edgeStep(250, top, bottom), 0);
    assert.equal(edgeStep(top + EDGE_PX, top, bottom), 0);
    assert.equal(edgeStep(bottom - EDGE_PX, top, bottom), 0);
    assert.equal(edgeStep(top - 1, top, bottom), 0);
    assert.equal(edgeStep(bottom + 1, top, bottom), 0);
  });

  test('up near the top, down near the bottom, faster the deeper, at most the cap', () => {
    const up = [27, 20, 10, 1, 0].map((depth) => edgeStep(top + depth, top, bottom));
    const down = [27, 20, 10, 1, 0].map((depth) => edgeStep(bottom - depth, top, bottom));
    assert.deepEqual(
      up.map((step) => -step),
      down,
    );
    assert.equal(down[0], 1);
    assert.equal(down.at(-1), EDGE_STEP_PX);
    for (let at = 1; at < down.length; at += 1) {
      assert.ok((down[at] ?? 0) >= (down[at - 1] ?? 0), `${down}`);
    }
    assert.ok(down.every((step) => step >= 1 && step <= EDGE_STEP_PX));
  });

  test('a list too short for both zones: the nearer edge', () => {
    assert.ok(edgeStep(105, 100, 140) < 0);
    assert.ok(edgeStep(135, 100, 140) > 0);
  });
});

/** A single row's unit at [top, top + 28). */
function single(id: string, top: number): UnitBox {
  return {
    first: id,
    group: null,
    top,
    bottom: top + 28,
    left: 0,
    right: 400,
    rows: [{ id, top, bottom: top + 28 }],
  };
}

/** An open card of `ids` at `top`: a 24 px caption, then a row of 28 px each. */
function card(group: string, ids: string[], top: number): UnitBox {
  const rows = ids.map((id, at) => ({ id, top: top + 24 + 28 * at, bottom: top + 52 + 28 * at }));
  return {
    first: ids[0] ?? '',
    group,
    top,
    bottom: (rows.at(-1)?.bottom ?? top + 24) + 4,
    left: 6,
    right: 394,
    rows,
  };
}

/** A closed card: its caption alone, `head` its first row. */
function closedCard(group: string, head: string, top: number): UnitBox {
  return { first: head, group, top, bottom: top + 28, left: 6, right: 394, rows: [] };
}

// Open from y 30: A (30-58), B (58-86), card G of g1 g2 (86-170: caption 86-110, g1 110-138,
// g2 138-166, bottom 170), C (170-198); a closed card H (198-226); the area ends at 260 (the next
// section's header).
const units = [
  single('A', 30),
  single('B', 58),
  card('G', ['g1', 'g2'], 86),
  single('C', 170),
  closedCard('H', 'h1', 198),
];
const box: OpenBox = { left: 0, right: 400, top: 30, bottom: 260, units };
const row = (id: string) => ({ kind: 'row' as const, id });

describe('the place under the pointer', () => {
  test('between single rows by their middles: first, between, last', () => {
    assert.deepEqual(dropPlace(row('C'), box, 50, 35), {
      sessionId: 'C',
      within: 'open',
      before: 'A',
      y: 30,
      left: 0,
      right: 400,
      unchanged: false,
      carry: false,
    });
    assert.equal(dropPlace(row('C'), box, 50, 50)?.before, 'B');
    assert.equal(dropPlace(row('C'), box, 50, 50)?.y, 58);
    const last = dropPlace(row('A'), box, 50, 250);
    assert.equal(last?.before, null);
    assert.equal(last?.y, 226);
    assert.equal(last?.unchanged, false);
  });

  test('another card: its upper half snaps to its top, its lower half to its bottom', () => {
    for (const y of [87, 110, 127]) {
      const place = dropPlace(row('A'), box, 50, y);
      assert.deepEqual([place?.before, place?.y], ['g1', 86], `y ${y}`);
    }
    for (const y of [129, 150, 169]) {
      const place = dropPlace(row('A'), box, 50, y);
      assert.deepEqual([place?.before, place?.y], ['C', 170], `y ${y}`);
    }
  });

  test('a closed card as the place: before its caption’s head', () => {
    assert.equal(dropPlace(row('A'), box, 50, 205)?.before, 'h1');
    assert.equal(dropPlace(row('A'), box, 50, 220)?.before, null);
  });

  test("a row of a group over its own card: among the card's rows, over its caption the first place", () => {
    const over = (y: number) => dropPlace(row('g2'), box, 50, y);
    assert.deepEqual(over(95), {
      sessionId: 'g2',
      within: 'group',
      before: 'g1',
      y: 110,
      left: 6,
      right: 394,
      unchanged: false,
      carry: false,
    });
    assert.deepEqual([over(120)?.within, over(120)?.before], ['group', 'g1']);
    assert.deepEqual([over(130)?.before, over(130)?.y, over(130)?.unchanged], ['g2', 138, true]);
    assert.deepEqual([over(160)?.before, over(160)?.y, over(160)?.unchanged], [null, 166, true]);
    const first = dropPlace(row('g1'), box, 50, 160);
    assert.deepEqual([first?.before, first?.unchanged], [null, false]);
  });

  test('a row of a group outside its own card carries its group', () => {
    const up = dropPlace(row('g2'), box, 50, 40);
    assert.deepEqual([up?.sessionId, up?.within, up?.before, up?.carry], ['g2', 'open', 'A', true]);
    const down = dropPlace(row('g1'), box, 50, 250);
    assert.deepEqual([down?.within, down?.before, down?.carry], ['open', null, true]);
  });

  test("a caption, open or closed: its card's first row moves the card between units", () => {
    const open = dropPlace({ kind: 'caption', group: 'G' }, box, 50, 35);
    assert.deepEqual(
      [open?.sessionId, open?.within, open?.before, open?.carry],
      ['g1', 'open', 'A', false],
    );
    const closed = dropPlace({ kind: 'caption', group: 'H' }, box, 50, 35);
    assert.deepEqual([closed?.sessionId, closed?.before], ['h1', 'A']);
    // Over its own card: where it is.
    const self = dropPlace({ kind: 'caption', group: 'G' }, box, 50, 120);
    assert.deepEqual([self?.within, self?.unchanged], ['open', true]);
  });

  test('outside the area: x or y out, the next section excluded; nothing for a subject Open does not draw', () => {
    assert.equal(dropPlace(row('A'), box, -1, 100), null);
    assert.equal(dropPlace(row('A'), box, 401, 100), null);
    assert.equal(dropPlace(row('A'), box, 50, 29), null);
    assert.equal(dropPlace(row('A'), box, 50, 260), null);
    assert.notEqual(dropPlace(row('A'), box, 50, 259), null);
    assert.equal(dropPlace(row('Z'), box, 50, 100), null);
    assert.equal(dropPlace({ kind: 'caption', group: 'K' }, box, 50, 100), null);
    assert.equal(dropPlace(row('A'), { ...box, top: 30, bottom: 30 }, 50, 30), null);
  });

  test('where it already is: at both sides of its own unit, and of its own row in a card', () => {
    // B: before itself (from A's lower half to B's) or before the next unit (B's lower half, G's
    // upper half).
    for (const y of [45, 60, 75, 100]) {
      assert.equal(dropPlace(row('B'), box, 50, y)?.unchanged, true, `y ${y}`);
    }
    assert.equal(dropPlace(row('B'), box, 50, 40)?.unchanged, false);
    assert.equal(dropPlace(row('B'), box, 50, 130)?.unchanged, false);
    // The last unit, last.
    assert.equal(dropPlace({ kind: 'caption', group: 'H' }, box, 50, 250)?.unchanged, true);
    assert.equal(dropPlace({ kind: 'caption', group: 'H' }, box, 50, 180)?.unchanged, false);
    // g1 among its card's rows: before itself or before g2.
    assert.equal(dropPlace(row('g1'), box, 50, 100)?.unchanged, true);
    assert.equal(dropPlace(row('g1'), box, 50, 140)?.unchanged, true);
  });
});
