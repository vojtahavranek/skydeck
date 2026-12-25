// The title bar's status buttons (src/window/buttons.ts, config.json `buttons`): a button per
// configured program, with a dot in the colour it says and its label; a click opens a panel with
// its lines and its actions. The page asks the server for the last answers every few seconds
// (`act buttons`); a text to tell comes once in a window, as a toast, also after a reload.
/** @import { ButtonView, ResultMessage } from '../src/window/protocol.ts' */

const POLL_MS = 3000;
/** The least distance, in pixels, of the panel from the window's sides. */
const EDGE = 8;
/** Session storage: the server whose texts this window told last, and the last one's `seq`. */
const TOLD = 'skydeck-buttons-told';

/**
 * Shows `panel` under `button`: right edges aligned, but held inside the window, as a button far to
 * the left has no room for it.
 * @param {HTMLElement} button
 * @param {HTMLElement} panel
 */
export function placeUnder(button, panel) {
  const rect = button.getBoundingClientRect();
  panel.style.top = `${Math.round(rect.bottom + 4)}px`;
  panel.hidden = false; // shown first: a hidden panel has no width
  const width = panel.ownerDocument.documentElement.clientWidth;
  const right = Math.min(width - rect.right, width - panel.offsetWidth - EDGE);
  panel.style.right = `${Math.round(Math.max(EDGE, right))}px`;
}

/**
 * @param {HTMLElement} before the title bar's element the buttons go before
 * @param {{ act: (action: Record<string, unknown> & { kind: string }) => Promise<ResultMessage>,
 *   tell: (text: string) => void }} deps
 * @returns {{ configured: (count: number) => void, server: (id: string) => void }}
 */
export function createStatusButtons(before, deps) {
  const doc = before.ownerDocument;
  /** @type {HTMLButtonElement[]} */
  let buttons = [];
  const panel = doc.createElement('div');
  panel.className = 'status-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'group');
  /** @type {number | null} */
  let open = null;
  /** @type {ButtonView[]} */
  let views = [];
  let server = '';
  let told = { server: '', seq: 0 };
  try {
    told = { ...told, ...JSON.parse(sessionStorage.getItem(TOLD) ?? '{}') };
  } catch {
    // nothing kept: the last texts are told again
  }

  /** @param {string} tag @param {string} className @param {string} [text] */
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  /** What the shown panel was drawn from: a poll that brings the same leaves its nodes alone. */
  let drawn = '';
  const drawPanel = () => {
    const view = open === null ? undefined : views[open];
    const button = open === null ? undefined : buttons[open];
    buttons.forEach((b, index) => b.setAttribute('aria-expanded', String(index === open)));
    if (view === undefined || button === undefined) {
      panel.hidden = true;
      drawn = '';
      return;
    }
    const key = JSON.stringify([open, view.busy, view.lines, view.actions]);
    if (!panel.hidden && key === drawn) return;
    drawn = key;
    // The redraw replaces the focused action: the keyboard goes to its new node, else the button.
    const focused = panel.contains(doc.activeElement) ? doc.activeElement : null;
    const focusedId = focused instanceof HTMLElement ? focused.dataset['action'] : undefined;
    panel.setAttribute('aria-label', view.name);
    const head = el('div', 'status-panel-head', view.name);
    if (view.busy !== null) head.append(el('span', 'status-panel-busy', ` · ${view.busy}…`));
    const list = el('div', 'status-panel-lines');
    for (const line of view.lines) {
      const row = el('div', 'status-line');
      const dot = el('span', 'status-dot');
      dot.dataset['colour'] = line.colour ?? 'none';
      if (line.colour !== null) {
        dot.setAttribute('role', 'img');
        dot.setAttribute('aria-label', line.colour);
      }
      row.append(dot, el('span', 'status-line-text', line.text));
      if (line.note !== null) row.append(el('span', 'status-line-note', line.note));
      if (line.colour !== null) row.dataset['colour'] = line.colour;
      list.append(row);
    }
    const actions = el('div', 'status-panel-actions');
    view.actions.forEach((action) => {
      const b = /** @type {HTMLButtonElement} */ (el('button', 'status-action', action.label));
      b.type = 'button';
      b.dataset['action'] = action.id;
      // aria-disabled, not disabled: it keeps the keyboard while the action runs.
      if (view.busy !== null) b.setAttribute('aria-disabled', 'true');
      b.addEventListener('click', () => {
        const index = open;
        if (index === null || b.getAttribute('aria-disabled') === 'true') return;
        void deps.act({ kind: 'button-action', index, action: action.id }).then((result) => {
          if (!result.ok && result.error) deps.tell(result.error);
          void poll();
        });
      });
      actions.append(b);
    });
    panel.replaceChildren(head, list, actions);
    if (button.nextElementSibling !== panel) button.after(panel); // Tab goes from the button into it
    placeUnder(button, panel);
    if (focused !== null) {
      const same = [...actions.children].find(
        (node) => node instanceof HTMLElement && node.dataset['action'] === focusedId,
      );
      (same instanceof HTMLElement ? same : button).focus();
    }
  };

  /** Esc on the open button or in its panel closes it; the keyboard goes back to the button. A
   *  held Enter presses once: its auto-repeats are cancelled (the page's rule, cards.js).
   *  @param {KeyboardEvent} event */
  const onKey = (event) => {
    if (event.repeat && event.key === 'Enter') event.preventDefault();
    if (event.key !== 'Escape' || open === null) return;
    const button = buttons[open];
    open = null;
    button?.focus();
    drawPanel();
  };
  panel.addEventListener('keydown', onKey);

  /** The texts this window has not told, as one toast (it shows one line at a time): of a server
   *  it told nothing of, each button's last one. */
  const tellNew = () => {
    const known = told.server === server;
    const news = views
      .flatMap((view) =>
        (known ? view.notices.filter((one) => one.seq > told.seq) : view.notices.slice(-1)).map(
          (one) => ({ seq: one.seq, text: `${view.name}: ${one.text}` }),
        ),
      )
      .sort((a, b) => a.seq - b.seq);
    if (known && news.length === 0) return;
    told = { server, seq: news.at(-1)?.seq ?? 0 };
    try {
      sessionStorage.setItem(TOLD, JSON.stringify(told));
    } catch {
      // kept in the page only
    }
    if (news.length > 0) deps.tell(news.map((one) => one.text).join(' · '));
  };

  const draw = () => {
    while (buttons.length > views.length) buttons.pop()?.remove();
    while (buttons.length < views.length) {
      const index = buttons.length;
      const b = /** @type {HTMLButtonElement} */ (el('button', 'switch-button status-button'));
      b.type = 'button';
      b.addEventListener('mousedown', (event) => event.preventDefault());
      b.addEventListener('click', () => {
        open = open === index ? null : index;
        drawPanel();
      });
      b.addEventListener('keydown', onKey);
      before.before(b);
      buttons.push(b);
    }
    views.forEach((view, index) => {
      const b = buttons[index];
      if (b === undefined) return;
      const dot = el('span', 'status-dot');
      dot.dataset['colour'] = view.colour;
      b.replaceChildren(
        dot,
        el('span', 'status-button-label', view.busy === null ? view.label : `${view.label} …`),
      );
      b.setAttribute(
        'aria-label',
        `${view.name}: ${view.label}, ${view.colour}${view.busy === null ? '' : `, ${view.busy}…`}`,
      );
      b.title = [view.label, ...view.lines.map((line) => line.text)].join('\n');
    });
    drawPanel();
  };

  const poll = async () => {
    try {
      const result = await deps.act({ kind: 'buttons' });
      if (polling !== null && result.ok && Array.isArray(result.buttons)) {
        views = result.buttons;
        draw();
        tellNew();
      }
    } catch {
      // the connection is down: the next poll asks again
    }
  };

  /** @type {ReturnType<typeof setInterval> | null} */
  let polling = null;
  // In the capture phase: the terminal stops some presses on their way up (a Ctrl+click on a link).
  doc.addEventListener(
    'mousedown',
    (event) => {
      const target = event.target;
      if (open === null || !(target instanceof Node)) return;
      if (panel.contains(target) || buttons.some((b) => b.contains(target))) return;
      open = null;
      drawPanel();
    },
    true,
  );
  // A click into a panel's frame gives the page no mousedown, only a `blur`.
  addEventListener('blur', () => {
    if (open === null) return;
    open = null;
    drawPanel();
  });
  return {
    /** The server the page is connected to: `seq` counts from 1 again in each. */
    server(id) {
      server = id;
    },
    /** The server's list says how many buttons it has: some start the polling, none stop it and
     *  take the buttons away (a server restarted with another config.json). */
    configured(count) {
      if (count > 0) {
        if (polling !== null) return;
        void poll();
        polling = setInterval(() => void poll(), POLL_MS);
        return;
      }
      if (polling === null) return;
      clearInterval(polling);
      polling = null;
      views = [];
      open = null;
      draw();
    },
  };
}
