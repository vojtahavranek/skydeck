// The panel's width (S2 12.6): the bar between the right side and the panel (`#panel-bar`). Modelled
// on the list's handle (web/list-width.js), whose rules hold here too: a press of the primary button
// becomes a drag once the pointer is more than DRAG_SLIP px away, the release (or the pointer lost)
// keeps the width in the page's localStorage, a drag released at the x of its press keeps nothing, a
// double click gives the default back, and another page of the profile follows. The width is
// `--panel-width` on <html>, which panels.css holds to the window. The bar takes no keyboard.
import { atPress, dragBegun } from './list-width-text.js';
import { BAR_TITLE, held, PANEL_WIDTH_KEY, widthOf } from './panels-text.js';

/** @returns {number | null} */
function stored() {
  try {
    return widthOf(localStorage.getItem(PANEL_WIDTH_KEY));
  } catch {
    return null;
  }
}

/** @param {number | null} width  null: the default */
function keep(width) {
  try {
    if (width === null) localStorage.removeItem(PANEL_WIDTH_KEY);
    else localStorage.setItem(PANEL_WIDTH_KEY, String(width));
  } catch {
    // The width holds for the life of the page.
  }
}

/**
 * @param {HTMLElement} bar
 * @param {{ panel: HTMLElement, list: HTMLElement, blocked: () => boolean }} deps  `blocked`:
 *   whether a dialog is shown
 */
export function createPanelWidth(bar, deps) {
  const root = document.documentElement;
  bar.title = BAR_TITLE;

  /** @param {number | null} width */
  const apply = (width) => {
    if (width === null) root.style.removeProperty('--panel-width');
    else root.style.setProperty('--panel-width', `${width}px`);
  };
  apply(stored());

  /** The drag under way; `before` is what a drag released at its press puts back.
   *  @type {{ pointer: number, x: number, at: number, from: number, before: number | null, width: number, moved: boolean } | null} */
  let drag = null;
  let lastMoved = false;
  addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== PANEL_WIDTH_KEY) return;
    const width = stored();
    if (drag !== null) drag.before = width;
    apply(width);
  });

  const end = () => {
    if (drag === null) return;
    const { pointer, moved, width, x, at, before } = drag;
    drag = null;
    lastMoved = moved;
    delete bar.dataset['dragging'];
    delete root.dataset['panelDrag'];
    if (bar.hasPointerCapture(pointer)) bar.releasePointerCapture(pointer);
    if (!moved) return;
    if (atPress(x, at)) {
      apply(before);
      return;
    }
    keep(width);
  };

  bar.addEventListener('mousedown', (event) => event.preventDefault());
  bar.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || drag !== null || deps.blocked()) return;
    const from = deps.panel.getBoundingClientRect().width;
    const x = event.clientX;
    const before = widthOf(root.style.getPropertyValue('--panel-width').replace('px', ''));
    drag = { pointer: event.pointerId, x, at: x, from, before, width: from, moved: false };
    lastMoved = false;
    bar.setPointerCapture(event.pointerId);
    bar.dataset['dragging'] = '';
    root.dataset['panelDrag'] = '';
  });
  bar.addEventListener('pointermove', (event) => {
    if (drag === null || event.pointerId !== drag.pointer) return;
    if (deps.blocked()) {
      end();
      return;
    }
    if (!drag.moved && !dragBegun(drag.x, event.clientX)) return;
    drag.moved = true;
    drag.at = event.clientX;
    const list = deps.list.getBoundingClientRect().width;
    drag.width = held(drag.from + drag.x - event.clientX, innerWidth, list);
    apply(drag.width);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    bar.addEventListener(type, (event) => {
      if (drag === null || !(event instanceof PointerEvent) || event.pointerId !== drag.pointer) {
        return;
      }
      if (type === 'pointerup') drag.at = event.clientX;
      end();
    });
  }
  bar.addEventListener('dblclick', (event) => {
    event.preventDefault();
    if (deps.blocked() || lastMoved) return;
    apply(null);
    keep(null);
  });
}
