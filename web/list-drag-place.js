// Dragging a session of Open (S2 12.9, dragging): the numbers of the gesture — when a press
// becomes a drag, how fast the list scrolls at its edges — and the place under the pointer, read
// from what the list draws (its boxes, measured by web/list.js) and named by session ids, as the
// act `reorder-to` names it. Pure: no DOM, so that node:test loads it
// (test/web/list-drag-place.test.ts). web/list-drag.js is the gesture; the server decides what a
// place means (its rule carries a group, refuses a place it does not have).

/** A press becomes a drag only once the pointer is more than this many CSS px from its press
 *  (compared as whole px), as the list's width handle (list-width-text.js's DRAG_SLIP): a slip of
 *  a px or two, as in a click, is no drag. */
export const PRESS_SLIP = 3;
/** The list scrolls while a drag holds the pointer this many px or less inside its top or bottom
 *  edge: a row's height. */
export const EDGE_PX = 28;
/** The most it scrolls in one frame, at the very edge (1 px at the zone's inner end). */
export const EDGE_STEP_PX = 14;

/**
 * One row as drawn, by its session id: its top and bottom in the window's px.
 * @typedef {{ id: string, top: number, bottom: number }} RowBox
 */
/**
 * One unit of Open as drawn: a single row (`group` null, `rows` the row alone), or a group's card
 * (`group` its group, `rows` its drawn rows: none while it is closed). `first` is the session id
 * the server's units start with: the row's, an open card's first row's, a closed card's caption's
 * `head`. The box is the row's or the whole card's, caption included.
 * @typedef {{ first: string, group: string | null, top: number, bottom: number, left: number,
 *   right: number, rows: RowBox[] }} UnitBox
 */
/**
 * Open as drawn: its area (x between `left` and `right`, y from `top` up to, not including,
 * `bottom`: the next section's header, or the bottom of the list) and its units in drawn order.
 * @typedef {{ left: number, right: number, top: number, bottom: number, units: UnitBox[] }} OpenBox
 */
/**
 * What is dragged: a row by its session id, or a group's card by its caption (its group).
 * @typedef {{ kind: 'row', id: string } | { kind: 'caption', group: string }} Subject
 */
/**
 * Where a drop would land: the act's fields (`sessionId`, `within`, `before`), the line that shows
 * it (its y and its left and right), whether it is where the thing already is (`unchanged`), and
 * whether a row of a group carries its whole group (`carry`).
 * @typedef {{ sessionId: string, within: 'open' | 'group', before: string | null, y: number,
 *   left: number, right: number, unchanged: boolean, carry: boolean }} Place
 */

/**
 * Whether the pointer at (`x`, `y`) has left its press at (`pressX`, `pressY`) by more than
 * PRESS_SLIP, all compared as whole px.
 * @param {number} pressX
 * @param {number} pressY
 * @param {number} x
 * @param {number} y
 * @returns {boolean}
 */
export function pressBegun(pressX, pressY, x, y) {
  const dx = Math.round(x) - Math.round(pressX);
  const dy = Math.round(y) - Math.round(pressY);
  return dx * dx + dy * dy > PRESS_SLIP * PRESS_SLIP;
}

/**
 * How many px the list scrolls in one frame with the pointer at `y`, for a list whose visible box
 * runs from `top` to `bottom`: negative near the top (up), positive near the bottom (down), from 1
 * at the zone's inner end to EDGE_STEP_PX at the edge; 0 in the middle and outside the box. In a
 * list too short for both zones, the nearer edge.
 * @param {number} y
 * @param {number} top
 * @param {number} bottom
 * @returns {number}
 */
export function edgeStep(y, top, bottom) {
  if (y < top || y > bottom) {
    return 0;
  }
  const fromTop = y - top;
  const fromBottom = bottom - y;
  /** @param {number} depth px inside the edge */
  const step = (depth) => Math.max(1, Math.ceil(((EDGE_PX - depth) * EDGE_STEP_PX) / EDGE_PX));
  if (fromTop < EDGE_PX && fromTop <= fromBottom) {
    return -step(fromTop);
  }
  if (fromBottom < EDGE_PX) {
    return step(fromBottom);
  }
  return 0;
}

/**
 * The middle of the gap before item `at` of `items` (each a top and a bottom): the first one's top,
 * past the last one its bottom.
 * @param {readonly { top: number, bottom: number }[]} items
 * @param {number} at
 * @returns {number}
 */
function gapBefore(items, at) {
  const after = items[at];
  const before = items[at - 1];
  if (after === undefined) {
    return before?.bottom ?? 0;
  }
  return before === undefined ? after.top : (before.bottom + after.top) / 2;
}

/**
 * The index of the first item whose middle is below `y`; the number of items past the last.
 * @param {readonly { top: number, bottom: number }[]} items
 * @param {number} y
 */
function firstBelow(items, y) {
  const at = items.findIndex((item) => (item.top + item.bottom) / 2 > y);
  return at === -1 ? items.length : at;
}

/**
 * Where `subject` would land with the pointer at (`x`, `y`) over Open as drawn (`box`), or null:
 * outside Open's area, or the subject not drawn in Open. A row of a group over its own card lands
 * among the card's rows (`group`), before the first one whose middle is below the pointer (over
 * its caption: first). Anything else lands between Open's units (`open`), before the first unit
 * whose middle is below the pointer, or last — over another card, at that card's nearer edge; a row
 * of a group so placed carries its group (`carry`).
 * @param {Subject} subject
 * @param {OpenBox} box
 * @param {number} x
 * @param {number} y
 * @returns {Place | null}
 */
export function dropPlace(subject, box, x, y) {
  if (x < box.left || x > box.right || y < box.top || y >= box.bottom) {
    return null;
  }
  const units = box.units;
  const own =
    subject.kind === 'caption'
      ? units.findIndex((unit) => unit.group === subject.group)
      : units.findIndex((unit) => unit.rows.some((row) => row.id === subject.id));
  const unit = units[own];
  if (unit === undefined) {
    return null;
  }
  const inCard = subject.kind === 'row' && unit.group !== null;
  if (subject.kind === 'row' && inCard && y >= unit.top && y < unit.bottom) {
    const rows = unit.rows;
    const at = firstBelow(rows, y);
    const mine = rows.findIndex((row) => row.id === subject.id);
    return {
      sessionId: subject.id,
      within: 'group',
      before: rows[at]?.id ?? null,
      y: gapBefore(rows, at),
      left: unit.left,
      right: unit.right,
      unchanged: at === mine || at === mine + 1,
      carry: false,
    };
  }
  const at = firstBelow(units, y);
  return {
    sessionId: subject.kind === 'row' ? subject.id : unit.first,
    within: 'open',
    before: units[at]?.first ?? null,
    y: gapBefore(units, at),
    left: box.left,
    right: box.right,
    unchanged: at === own || at === own + 1,
    carry: inCard,
  };
}
