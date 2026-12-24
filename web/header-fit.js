// The session's header in one line (S2 12.5, `window.oneLineHeader`): which parts leave the row
// while it is short of room, measured here and drawn by cards.css. `data-left` on the header is how
// many steps of cards.css's order are taken (1: the directory, … 8: Shell); a step whose part the
// session does not have changes nothing. It is the smallest number with which the row fits: every
// part of the row has its least width as its flex basis there and never shrinks under it, so the
// row fits exactly when its last button ends inside the header. In four lines there is no
// `data-left`.
//
// The row is laid out for this only when what it shows or its width changed: the list renders
// often, and most lists change nothing here. A ResizeObserver tells of the width, and of the switch
// between one line and four, which changes the height; `data-left` changes neither, so its own work
// never calls it again.

/** How many parts can leave: the last step of cards.css. */
export const LAST_STEP = 8;

/**
 * @param {HTMLElement} head the header, in the page
 * @param {HTMLElement} last the row's last button
 * @param {() => string} shows what the row shows that takes room, read without a layout
 * @param {() => void} keepKeyboard called when a narrower row hid the button that had the keyboard
 * @returns {() => void} fits the row; for after each change of what the header shows
 */
export function createHeaderFit(head, last, shows, keepKeyboard) {
  let width = 0;
  /** What the row was fitted for; '' while it is not one line. */
  let fitted = '';

  const fits = () => {
    const end =
      head.getBoundingClientRect().right - parseFloat(getComputedStyle(head).paddingRight);
    return last.getBoundingClientRect().right <= end + 0.5;
  };

  const oneLine = () => {
    const zone = head.closest('.right-zone');
    return zone instanceof HTMLElement && zone.dataset['header'] === 'line';
  };

  const fit = () => {
    if (!oneLine()) {
      fitted = '';
      delete head.dataset['left'];
      return;
    }
    const now = `${width}\n${shows()}`;
    if (now === fitted) {
      return;
    }
    fitted = now;
    // Too narrow for one line, the header is four (cards.css asks the right side's width).
    if (getComputedStyle(head).display !== 'flex') {
      delete head.dataset['left'];
      return;
    }
    for (let left = 0; left <= LAST_STEP; left++) {
      head.dataset['left'] = String(left);
      if (fits()) {
        return;
      }
    }
  };

  new ResizeObserver((entries) => {
    width = entries.at(-1)?.contentRect.width ?? 0;
    const had = document.activeElement;
    fit();
    // Not after a render's fit: the render itself looks after the keyboard.
    if (oneLine() && had !== null && head.contains(had) && !had.checkVisibility()) {
      keepKeyboard();
    }
  }).observe(head);
  return fit;
}
