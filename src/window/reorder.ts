/**
 * F37, F42 (S2 12.9, 7.6): `act reorder` on the server, and `act reorder-to`, a drop (S2 12.9,
 * dragging). The move — one place up or down, or to the place a drop names — is computed over Open
 * as the server draws it for the page that sent it (`openRows` over the kept order, the view
 * model's rule in view/slot-moves.ts, checked by `planMove` / `planDrop`), never on the page (S2
 * 4.3), and applied as Open's new kept order and new numbers for Open's terminals through the
 * registry, which writes both to the store in one transaction before it applies them and then
 * announces the change (every page's list follows).
 *
 * The whole act is one synchronous section — the rows, the terminals, the rule, `setSlots` and its
 * kv writes —, so no terminal opens between the reading of the numbers and their change.
 */
import { isSessionId } from '../claude/live.ts';
import type { Ns } from '../platform/types.ts';
import type { ListRow } from '../sessions/list.ts';
import type { Store } from '../store/store.ts';
import { writeMovedSlots } from './moved-slots.ts';
import { writeOpenOrder } from './open-order.ts';
import type { OpenOrder } from './open-order.ts';
import type { RowPayload, ViewMessage } from './protocol.ts';
import type { Registry } from './terminals.ts';
import { keptNow, openRows } from './view/build.ts';
import type { ViewInput } from './view/build.ts';
import { isFiltering, searchWords } from './view/search/filter.ts';
import {
  assignSlots,
  placedRows,
  REORDER_REFUSALS,
  reorderedRows,
  withLeftOut,
} from './view/slot-moves.ts';
import type { DropPlace, ReorderDirection, SlotChanges } from './view/slot-moves.ts';

/** `setSlots` refused because the registry was stopped. */
export const SERVER_STOPPING = "the window's server is stopping";

export interface ReorderDeps {
  registry: Pick<Registry, 'list' | 'setSlots'>;
  /** The tick's rows and the sessions running elsewhere (as the pages' lists are built from). */
  rows: () => readonly ListRow[];
  elsewhere: () => ReadonlyMap<string, { pid: number; tty: string | null }>;
  nowNs: () => Ns;
  /** F42: Open's kept order (open-order.ts): read for the move, and the move's order adopted once
   *  it is written. */
  openOrder: Pick<OpenOrder, 'ids' | 'adopt'>;
  /** F42: writes the moved numbers and Open's new order together (both or neither); a throw
   *  refuses the move, nothing applied. */
  persist: (moved: ReadonlyMap<string, number | null>, order: readonly string[]) => void;
  /** After a move: the restore's memory takes the new order (restore-memory.ts); it never throws.
   *  Absent: nothing is remembered. */
  remember?: () => void;
}

export interface Reorder {
  /**
   * Moves `sessionId`'s row of Open one place in `direction`, for a page whose last view is
   * `view`: refused while that view sets a filter or a chip, else by the rule's refusals
   * (`REORDER_REFUSALS`), or when the registry refuses the numbers (the list changed meanwhile, or
   * the server is stopping). A store that cannot be written throws (the act answers busy).
   */
  reorder(
    view: ViewMessage | undefined,
    sessionId: string,
    direction: ReorderDirection,
  ): { ok: true } | { ok: false; error: string };
  /**
   * S2 12.9 (dragging): drops a session of Open at `place` (view/slot-moves.ts's `placedRows`), for
   * a page whose last view is `view`, with the refusals and the writes of `reorder`. A drop where
   * the thing already is answers ok and writes nothing, changes no number and remembers nothing.
   */
  reorderTo(
    view: ViewMessage | undefined,
    place: DropPlace,
  ): { ok: true } | { ok: false; error: string };
}

/** A move planned on the server: the numbers that change and Open's new kept order. */
export type MovePlan =
  { ok: true; slots: SlotChanges; order: string[] } | { ok: false; error: string };

/**
 * The move of `sessionId`'s row of Open one place in `direction` over the view model's input (its
 * `openOrder` the kept order), for a page that shows done ones or not (`showDone`):
 * 1. the rule's new visible order (`reorderedRows` over `openRows(input, showDone)`);
 * 2. the whole sequence: the rows that page does not draw, and the held places, lifted in
 *    (`withLeftOut` over the order a freeze would keep now);
 * 3. the numbers handed out again from its top (`assignSlots`);
 * 4. checked by building Open again with that order and those numbers: the page's visible order is
 *    the intended one, every row keeps its terminal (so the numbers are the ones handed out) and
 *    the numbers ascend in drawn order. When not — two terminals of the window
 *    show a session of Open (a `/resume` inside a terminal), the moved one or one its row would
 *    pass, and that session's row would go to its other terminal with its own number — the move is
 *    refused with `REORDER_REFUSALS.twins`; trying again would not help. The claim of a row by a
 *    terminal (`build.ts`) is not changed for it.
 * `order` is the list the next freeze computes: `keptNow` over the new Open.
 */
export function planMove(
  input: Omit<ViewInput, 'view' | 'selected'>,
  showDone: boolean,
  sessionId: string,
  direction: ReorderDirection,
): MovePlan {
  const intended = reorderedRows(openRows(input, showDone), sessionId, direction);
  if (!intended.ok) return intended;
  return planOrder(input, showDone, intended.rows);
}

/** A drop planned on the server: a move, or nothing to do (the thing already is at that place). */
export type DropPlan = MovePlan | { ok: true; unchanged: true };

/**
 * S2 12.9 (dragging): the drop of `place` over the view model's input, as `planMove` is the key
 * move's: the rule's new visible order (`placedRows` over `openRows(input, showDone)`), then
 * steps 2 to 4 of `planMove`. The same visible order answers `unchanged` before any work.
 */
export function planDrop(
  input: Omit<ViewInput, 'view' | 'selected'>,
  showDone: boolean,
  place: DropPlace,
): DropPlan {
  const visible = openRows(input, showDone);
  const intended = placedRows(visible, place);
  if (!intended.ok) return intended;
  if (intended.rows.every((row, at) => row.id === visible[at]?.id)) {
    return { ok: true, unchanged: true };
  }
  return planOrder(input, showDone, intended.rows);
}

/** Steps 2 to 4 of `planMove`, for any intended visible order of Open (`intended`, a permutation of
 *  `openRows(input, showDone)`). */
function planOrder(
  input: Omit<ViewInput, 'view' | 'selected'>,
  showDone: boolean,
  intended: readonly RowPayload[],
): MovePlan {
  const all = openRows(input, true);
  const full = keptNow(input);
  const sequence = withLeftOut(full, all, intended);
  const byId = new Map(all.map((row) => [row.id, row]));
  const slots = assignSlots(sequence.flatMap((id) => byId.get(id) ?? []));
  const after = {
    ...input,
    openOrder: sequence,
    terminals: input.terminals.map((terminal) => ({
      ...terminal,
      slot: slots.has(terminal.id) ? (slots.get(terminal.id) ?? null) : terminal.slot,
    })),
  };
  const shown = openRows(after, showDone);
  const drawn = openRows(after, true);
  const numbers = drawn.flatMap((row) => (row.slot === null ? [] : [row.slot]));
  const terminalOf = new Map(all.map((row) => [row.id, row.terminal]));
  const same =
    shown.length === intended.length &&
    shown.every((row, at) => row.id === intended[at]?.id) &&
    drawn.every((row) => terminalOf.get(row.id) === row.terminal) &&
    numbers.every((slot, at) => at === 0 || (numbers[at - 1] ?? 0) < slot);
  if (!same) return { ok: false, error: REORDER_REFUSALS.twins };
  return {
    ok: true,
    slots,
    order: keptNow(after),
  };
}

/**
 * F42 (S2 7.6, 10.2): a move's writes, both or neither — the moved numbers (`window_slots`) and
 * Open's new order (`window_open_order`) in one store transaction. A store that cannot be written
 * throws (busy), and nothing of either is kept.
 */
export function persistMove(
  store: Pick<Store, 'transaction' | 'setKv' | 'deleteKv'>,
  moved: ReadonlyMap<string, number | null>,
  order: readonly string[],
): void {
  store.transaction(() => {
    writeMovedSlots(store, moved);
    writeOpenOrder(store, order);
  });
}

export function createReorder(deps: ReorderDeps): Reorder {
  const input = (): Omit<ViewInput, 'view' | 'selected'> => ({
    rows: deps.rows(),
    terminals: deps.registry.list(),
    elsewhere: deps.elsewhere(),
    nowNs: deps.nowNs(),
    openOrder: deps.openOrder.ids(),
  });
  const filtering = (view: ViewMessage | undefined): boolean =>
    view !== undefined && isFiltering(searchWords(view.filter), view.chips ?? []);
  /** The shared tail of both acts: the id check, the writes, the adoption, the memory. */
  const apply = (plan: MovePlan): { ok: true } | { ok: false; error: string } => {
    if (!plan.ok) return plan;
    // Checked and copied before any write: distinct session ids (anything else cannot happen).
    const order = [...plan.order];
    if (new Set(order).size !== order.length || !order.every((id) => isSessionId(id))) {
      return { ok: false, error: REORDER_REFUSALS.changed };
    }
    const outcome = deps.registry.setSlots(plan.slots, (moved) => {
      deps.persist(moved, order);
      deps.openOrder.adopt(order); // last, after the write: memory and the store cannot part
    });
    if (outcome === 'stopping') return { ok: false, error: SERVER_STOPPING };
    if (outcome === 'changed') return { ok: false, error: REORDER_REFUSALS.changed };
    deps.remember?.();
    return { ok: true };
  };
  return {
    reorder(view, sessionId, direction) {
      if (filtering(view)) return { ok: false, error: REORDER_REFUSALS.filter };
      return apply(planMove(input(), view?.showDone ?? true, sessionId, direction));
    },
    reorderTo(view, place) {
      if (filtering(view)) return { ok: false, error: REORDER_REFUSALS.filter };
      const plan = planDrop(input(), view?.showDone ?? true, place);
      if (plan.ok && 'unchanged' in plan) return { ok: true };
      return apply(plan);
    },
  };
}
