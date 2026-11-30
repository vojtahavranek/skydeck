// Issue #228 (S2 12.5, 12.9): a button's key shown in its own label. The letter of the list key a
// button of the header or of the carry-over bar stands for is wrapped, at the first place it stands
// in the label whatever its case, in a `span.hotkey`; style.css underlines it only while the list's
// keys work (app.js's class `list-keys` on `.app`) and only on a button that is not disabled. The
// letter is wrapped, no character is added: the button's text and its accessible name stay the
// label. A label is built again only when it, or its key, changed, so that a label that changes
// (Done to Undone, Park to Unpark, Unread to Read) keeps its letter and an unchanged one is left
// alone. Every text reaches the DOM through textContent or a text node.

/**
 * The label split at the first place `key`'s letter stands in it, whatever its case; null when it
 * stands nowhere in it.
 * @param {string} label
 * @param {string} key one letter
 * @returns {{ before: string, letter: string, after: string } | null}
 */
export function hotkeyParts(label, key) {
  const wanted = key.toLowerCase();
  for (let at = 0; at < label.length; at++) {
    const letter = label.charAt(at);
    if (letter.toLowerCase() === wanted) {
      return { before: label.slice(0, at), letter, after: label.slice(at + 1) };
    }
  }
  return null;
}

/**
 * Sets `label` as the text of `button`, its key's letter in a `span.hotkey` (`data-hotkey` holds
 * the key the label was built for); nothing when the button shows that label for that key already.
 * A label without the letter is plain text.
 * @param {HTMLElement} button
 * @param {string} label
 * @param {string} key one letter
 */
export function setHotkeyLabel(button, label, key) {
  if (button.textContent === label && button.dataset['hotkey'] === key) {
    return;
  }
  button.dataset['hotkey'] = key;
  const parts = hotkeyParts(label, key);
  if (parts === null) {
    button.textContent = label;
    return;
  }
  const letter = document.createElement('span');
  letter.className = 'hotkey';
  letter.textContent = parts.letter;
  button.replaceChildren(...[parts.before, letter, parts.after].filter((part) => part !== ''));
}
