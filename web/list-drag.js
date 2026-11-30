// Dragging a session of Open (S2 12.9, dragging): a row of Open, or a group's caption in Open
// (open or closed: the whole group), pressed with the main button of a mouse or a pen and moved
// more than PRESS_SLIP px, is dragged; a line shows where it would land, what would move is
// dimmed, and the release sends `act reorder-to` (through app.js) naming the place by session ids,
// read from what the list draws at that moment. Touch is left alone: it scrolls the list.
//
// The list draws itself again whenever a list comes (about once a second while a session works)
// and moves the elements it keeps (web/list.js's `place`), so nothing here holds on to a row's
// element: the pointer is captured on the list's body, which no render moves or removes; the place
// is read from coordinates, never from an event's target, at every move, every render
// (`redrawn`), every scroll of the body and at the release.
//
// A press that stays within PRESS_SLIP is a click, a double click or a caption's click as without
// this module: nothing here cancels a press. A drag that passed it swallows the click its release
// makes, and the list forgets the click that began a sequence (`began`), so that a quick press
// after it is no double click. Esc during a drag, the window losing focus, a dialog shown and the
// dragged thing gone end it with nothing moved; the Esc does nothing else and is swallowed with its
// repeats until its release, so that none reaches a terminal. A drag whose release went elsewhere
// (another window) ends when the window has the focus again. A drag that ends with nothing sent
// gives the keyboard back to the zone it was in at the press (a row's press moved it to the list).
// Held near the body's top or bottom edge, a drag scrolls the list (`edgeStep`, each frame).
// After a drop the dragged thing is selected with the list zone (no terminal takes the keyboard)
// and stays dimmed until the list of the new order comes, or the refusal.

/** @import { OpenBox, Place, Subject } from './list-drag-place.js' */
/** @import { Zone } from './keys.js' */
import { dropPlace, edgeStep, pressBegun } from './list-drag-place.js';

/**
 * What the gesture needs of the list (web/list.js, which alone knows what is drawn) and of app.js.
 * @typedef {object} ListDragDeps
 * @property {(target: EventTarget | null) => Subject | null} subjectAt  the row of Open or the
 *   caption of a card of Open at `target`, or null
 * @property {() => OpenBox} openBox  Open as drawn now, measured
 * @property {(subject: Subject) => boolean} drawn  whether Open still draws `subject`
 * @property {(subject: Subject, place: Place | null) => HTMLElement[]} dimmed  the elements of what
 *   would move: the row, or its card when it carries its group; a caption's card
 * @property {() => boolean} filtering  a filter or a chip is set (no line, the server refuses)
 * @property {() => void} began  a drag began: the list forgets the click that began a sequence
 * @property {(subject: Subject, place: Place) => void} select  selects the dropped thing, the list
 *   zone taking the keyboard
 * @property {() => void} refused  a drop was refused: the selected line scrolled into view
 * @property {() => boolean} blocked  a dialog, the switcher or the tour is shown (app.js's `modal`)
 * @property {() => Zone} zone  the zone now
 * @property {(zone: Zone) => void} keyboardTo  gives the keyboard back to `zone`
 * @property {() => boolean} reorderBusy  a reorder act of this page waits for its answer
 * @property {(place: { sessionId: string, within: 'open' | 'group', before: string | null })
 *   => Promise<boolean>} reorderTo  sends the drop; true once it was answered ok
 */

/**
 * @param {HTMLElement} body  the list's scrolling body (captures the pointer)
 * @param {HTMLElement} root  the list's root (holds the line)
 * @param {ListDragDeps} deps
 */
export function createListDrag(body, root, deps) {
  const line = document.createElement('div');
  line.className = 'list-drop';
  line.hidden = true;
  line.setAttribute('aria-hidden', 'true');
  root.append(line);

  /**
   * The gesture: `idle`; `pressed` (a press, not yet a drag); `dragging`; `dead` (ended with
   * nothing to do, waiting for its release); `waiting` (dropped, the act unanswered); `answered`
   * (ok, until the list of the new order).
   * @typedef {'idle' | 'pressed' | 'dragging' | 'dead' | 'waiting' | 'answered'} Phase
   */
  /** @type {Phase} */
  let phase = 'idle';
  let pointer = -1;
  let pressX = 0;
  let pressY = 0;
  let lastX = 0;
  let lastY = 0;
  /** @type {Subject | null} */
  let subject = null;
  /** @type {Zone} */
  let keyboardWas = 'list';
  /** The place under the pointer at the last look (or of the drop). @type {Place | null} */
  let place = null;
  /** The elements marked dimmed. @type {HTMLElement[]} */
  let marked = [];
  /** The click of a drag's release is swallowed until the task after it. */
  let swallow = false;
  /** A drag that ended without its own release (a lost capture, a cancel, the window's focus back)
   *  swallows the clicks of the mouse until the next press: a late release on the pressed row is
   *  no click. A click made by a key (`detail` 0) passes. */
  let swallowToPress = false;
  /** The session id the drop sent, and the group of a dropped caption, while it settles. */
  let dropped = /** @type {{ sessionId: string, group: string | null } | null} */ (null);
  /** An Esc that ended a drag is held: its repeats are swallowed until its keyup or a blur. */
  let escHeld = false;
  /** The edge scroll's next frame. @type {number | null} */
  let frame = null;

  /** @param {HTMLElement[]} next */
  const mark = (next) => {
    for (const one of marked) {
      if (!next.includes(one)) {
        delete one.dataset['dragged'];
      }
    }
    for (const one of next) {
      if (one.dataset['dragged'] === undefined) {
        one.dataset['dragged'] = '';
      }
    }
    marked = next;
  };

  const hideLine = () => {
    if (!line.hidden) {
      line.hidden = true;
    }
  };

  /** Shows the line at `at`'s y, between its left and right, while that y is inside the body. */
  const drawLine = (/** @type {Place} */ at) => {
    const frame = root.getBoundingClientRect();
    const visible = body.getBoundingClientRect();
    if (at.y < visible.top - 1 || at.y > visible.bottom + 1) {
      hideLine();
      return;
    }
    line.style.top = `${Math.round(at.y - frame.top - 1)}px`;
    line.style.left = `${Math.round(at.left - frame.left)}px`;
    line.style.width = `${Math.max(0, Math.round(at.right - at.left))}px`;
    line.hidden = false;
  };

  /** The place under the last pointer position, the line and the dim, while dragging. */
  const look = () => {
    if (phase !== 'dragging' || subject === null) {
      return;
    }
    const found = dropPlace(subject, deps.openBox(), lastX, lastY);
    place = found;
    mark(deps.dimmed(subject, found));
    if (found === null || deps.filtering()) {
      hideLine();
    } else {
      drawLine(found);
    }
  };

  /** Back to nothing: no line, no dim, the capture released. */
  const reset = () => {
    const held = pointer;
    phase = 'idle';
    pointer = -1;
    subject = null;
    place = null;
    dropped = null;
    hideLine();
    mark([]);
    delete body.dataset['dragging'];
    stopEdge();
    if (held !== -1 && body.hasPointerCapture(held)) {
      body.releasePointerCapture(held);
    }
  };

  /** A drag ends with nothing: the line and the dim go, the keyboard goes back; the capture is
   *  kept until the release, whose click is swallowed. */
  const die = () => {
    phase = 'dead';
    place = null;
    hideLine();
    mark([]);
    delete body.dataset['dragging'];
    stopEdge();
    deps.keyboardTo(keyboardWas);
  };

  /** Swallows the click (and double click) of this release, until the task after it. */
  const swallowClick = () => {
    swallow = true;
    setTimeout(() => {
      swallow = false;
    }, 0);
  };

  /**
   * The edge scroll: while a drag holds the pointer within EDGE_PX of the body's top or bottom, each
   * frame scrolls the body by `edgeStep` (the place follows through the body's `scroll` event),
   * until the step is 0 or the body scrolls no further; a move or a render starts it again.
   */
  const edgeFrame = () => {
    frame = null;
    if (phase !== 'dragging') {
      return;
    }
    const visible = body.getBoundingClientRect();
    const step = edgeStep(lastY, visible.top, visible.bottom);
    if (step === 0) {
      return;
    }
    const before = body.scrollTop;
    body.scrollTop = before + step;
    if (body.scrollTop !== before) {
      frame = requestAnimationFrame(edgeFrame);
    }
  };
  const startEdge = () => {
    if (frame === null && phase === 'dragging') {
      frame = requestAnimationFrame(edgeFrame);
    }
  };
  function stopEdge() {
    if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
  }

  /** @param {PointerEvent} event */
  const release = (event) => {
    lastX = event.clientX;
    lastY = event.clientY;
    hideLine();
    swallowClick();
    stopEdge();
    delete body.dataset['dragging'];
    const what = subject;
    if (what === null || deps.blocked()) {
      reset();
      deps.keyboardTo(keyboardWas);
      return;
    }
    const found = dropPlace(what, deps.openBox(), lastX, lastY);
    const filtering = deps.filtering();
    if (found === null || (!filtering && found.unchanged) || deps.reorderBusy()) {
      reset();
      deps.keyboardTo(keyboardWas);
      return;
    }
    // Under a filter the server says its line. The place sent is the session's own, so that a
    // filter cleared within the round trip moves nothing.
    const sent = filtering
      ? {
          sessionId: found.sessionId,
          within: /** @type {const} */ ('open'),
          before: found.sessionId,
        }
      : { sessionId: found.sessionId, within: found.within, before: found.before };
    phase = 'waiting'; // before the selection, so that its render does not scroll
    place = found;
    dropped = { sessionId: found.sessionId, group: what.kind === 'caption' ? what.group : null };
    mark(deps.dimmed(what, found));
    deps.select(what, found);
    void deps.reorderTo(sent).then((ok) => {
      if (phase !== 'waiting') {
        return;
      }
      if (ok) {
        phase = 'answered';
        return;
      }
      reset();
      deps.refused();
    });
  };

  addEventListener(
    'pointerdown',
    (event) => {
      const busy = phase === 'pressed' || phase === 'dragging' || phase === 'dead';
      if (busy && event.pointerId !== pointer) {
        return; // another pointer (a touch, a second device): the drag goes on
      }
      swallow = false;
      swallowToPress = false;
      if (phase === 'dead' || phase === 'dragging') {
        reset(); // a drag that never saw its release (the window lost the pointer)
      }
      if (phase === 'pressed') {
        phase = 'idle';
      }
      if (
        phase !== 'idle' ||
        !event.isPrimary ||
        event.button !== 0 ||
        (event.pointerType !== 'mouse' && event.pointerType !== 'pen') ||
        deps.blocked()
      ) {
        return;
      }
      const found = deps.subjectAt(event.target);
      if (found === null) {
        return;
      }
      phase = 'pressed';
      pointer = event.pointerId;
      subject = found;
      pressX = event.clientX;
      pressY = event.clientY;
      lastX = pressX;
      lastY = pressY;
      keyboardWas = deps.zone(); // before the mousedown whose focus moves the zone to the list
    },
    true,
  );

  addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerId !== pointer) {
        return;
      }
      lastX = event.clientX;
      lastY = event.clientY;
      if (phase === 'pressed') {
        if (deps.blocked()) {
          reset();
          return;
        }
        if (!pressBegun(pressX, pressY, lastX, lastY)) {
          return;
        }
        try {
          body.setPointerCapture(pointer);
        } catch {
          reset(); // the pointer is gone
          return;
        }
        phase = 'dragging';
        body.dataset['dragging'] = '';
        deps.began();
        look();
        startEdge();
        return;
      }
      if (phase === 'dragging') {
        if (deps.blocked()) {
          die();
          return;
        }
        look();
        startEdge();
      }
    },
    true,
  );

  addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerId !== pointer) {
        return;
      }
      if (phase === 'pressed') {
        reset(); // a click
      } else if (phase === 'dragging') {
        release(event);
      } else if (phase === 'dead') {
        swallowClick();
        reset();
      }
    },
    true,
  );

  /** A drag that ends without its release: reset at once, the keyboard back (when it was still
   *  dragging), the mouse's clicks swallowed until the next press. */
  const endWithout = () => {
    const wasDragging = phase === 'dragging';
    reset();
    swallowToPress = true;
    if (wasDragging) {
      deps.keyboardTo(keyboardWas);
    }
  };

  /** A cancel or a lost capture. */
  const lost = (/** @type {PointerEvent} */ event) => {
    if (event.pointerId !== pointer) {
      return;
    }
    if (phase === 'pressed') {
      reset();
    } else if (phase === 'dragging' || phase === 'dead') {
      endWithout();
    }
  };
  addEventListener('pointercancel', lost, true);
  body.addEventListener('lostpointercapture', lost);

  addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') {
        return;
      }
      if (phase === 'dragging' || phase === 'dead') {
        if (phase === 'dragging') {
          die();
        }
        escHeld = true;
      }
      if (escHeld) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  addEventListener(
    'keyup',
    (event) => {
      if (event.key === 'Escape') {
        escHeld = false;
      }
    },
    true,
  );
  addEventListener('blur', () => {
    escHeld = false;
    if (phase === 'dragging') {
      die();
    } else if (phase === 'pressed') {
      reset();
    }
  });
  // The focus back: a drag that never saw its release (it went to another window) is over, so
  // that no later Esc is taken for the drag's.
  addEventListener('focus', () => {
    if (phase === 'dragging' || phase === 'dead') {
      endWithout();
    }
  });

  for (const type of ['click', 'dblclick']) {
    addEventListener(
      type,
      (event) => {
        if (swallow || (swallowToPress && event instanceof MouseEvent && event.detail > 0)) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      true,
    );
  }

  body.addEventListener('scroll', () => look(), { passive: true });

  return {
    /**
     * The list drew itself again (`fresh`: with a new list): the place and the dim again; a
     * dragged thing no longer drawn, or a dialog shown, ends the drag; the list of the new order
     * after an ok ends the drop.
     * @param {boolean} fresh
     */
    redrawn(fresh) {
      if (phase === 'dragging' && subject !== null) {
        if (deps.blocked() || !deps.drawn(subject)) {
          die();
          return;
        }
        look();
        startEdge();
        return;
      }
      if (phase === 'answered' && fresh) {
        reset();
        return;
      }
      if ((phase === 'waiting' || phase === 'answered') && subject !== null) {
        mark(deps.dimmed(subject, place));
      }
    },
    /** While a drop waits for its answer or for the list of its new order: the session id it sent
     *  and the group of a dropped caption; null otherwise. */
    settling: () => (phase === 'waiting' || phase === 'answered' ? dropped : null),
  };
}
