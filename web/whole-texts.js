// One title bar (S2 12.12): beside Edge's window buttons the page's title bar can be too narrow for
// its texts, and web/style.css cuts them short. While the page is in that mode each of them has its
// whole text as its tooltip; in the plain window, where nothing is cut, none does. (A status button
// has its own in every mode, web/buttons.js, and so has the gear.)

/**
 * @param {MediaQueryList} overlay  whether the page's title bar takes the place of Edge's; the user
 *   can turn that on and off while the window is open
 * @param {HTMLElement[]} parts
 * @param {(part: HTMLElement) => string} more  what the part's tooltip says in every mode; '' for
 *   nothing
 * @returns {() => void}  to call when what `more` says has changed; a changed text is seen here
 */
export function wholeTexts(overlay, parts, more) {
  const tell = () => {
    for (const part of parts) {
      const whole = overlay.matches ? (part.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
      part.title = [whole, more(part)].filter((text) => text !== '').join('\n');
    }
  };
  const observer = new MutationObserver(tell);
  for (const part of parts) {
    observer.observe(part, { childList: true, characterData: true, subtree: true });
  }
  overlay.addEventListener('change', tell);
  tell();
  return tell;
}
