// The title bar's status buttons (src/window/buttons.ts, config.json `buttons`): a button per
// configured program, with a dot in the colour it says and its label; a click opens a panel with
// its lines and its actions. The page asks the server for the last answers every few seconds
// (`act buttons`); a text to tell comes once, as a toast.
/** @import { ButtonView, ResultMessage } from '../src/window/protocol.ts' */

const POLL_MS = 3000;

/**
 * @param {HTMLElement} before the title bar's element the buttons go before
 * @param {{ act: (action: Record<string, unknown> & { kind: string }) => Promise<ResultMessage>,
 *   tell: (text: string) => void }} deps
 * @returns {{ configured: (count: number) => void }}
 */
export function createStatusButtons(before, deps) {
  const doc = before.ownerDocument;
  /** @type {HTMLButtonElement[]} */
  let buttons = [];
  const panel = doc.createElement('div');
  panel.className = 'status-panel';
  panel.hidden = true;
  doc.body.append(panel);
  /** @type {number | null} */
  let open = null;
  /** @type {ButtonView[]} */
  let views = [];
  /** @type {Map<string, number>} */
  const told = new Map();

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
    if (view === undefined || button === undefined) {
      panel.hidden = true;
      drawn = '';
      return;
    }
    const key = JSON.stringify([open, view.busy, view.lines, view.actions]);
    if (!panel.hidden && key === drawn) return;
    drawn = key;
    const head = el('div', 'status-panel-head', view.name);
    if (view.busy !== null) head.append(el('span', 'status-panel-busy', ` · ${view.busy}…`));
    const list = el('div', 'status-panel-lines');
    for (const line of view.lines) {
      const row = el('div', 'status-line');
      const dot = el('span', 'status-dot');
      dot.dataset['colour'] = line.colour ?? 'none';
      row.append(dot, el('span', 'status-line-text', line.text));
      if (line.note !== null) row.append(el('span', 'status-line-note', line.note));
      if (line.colour !== null) row.dataset['colour'] = line.colour;
      list.append(row);
    }
    const actions = el('div', 'status-panel-actions');
    view.actions.forEach((action) => {
      const b = /** @type {HTMLButtonElement} */ (el('button', 'status-action', action.label));
      b.type = 'button';
      b.disabled = view.busy !== null;
      b.addEventListener('click', () => {
        const index = open;
        if (index === null) return;
        void deps.act({ kind: 'button-action', index, action: action.id }).then((result) => {
          if (!result.ok && result.error) deps.tell(result.error);
          void poll();
        });
      });
      actions.append(b);
    });
    panel.replaceChildren(head, list, actions);
    const rect = button.getBoundingClientRect();
    panel.style.top = `${Math.round(rect.bottom + 4)}px`;
    panel.style.right = `${Math.round(doc.documentElement.clientWidth - rect.right)}px`;
    panel.hidden = false;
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
        doc.createTextNode(view.busy === null ? view.label : `${view.label} …`),
      );
      b.title = view.lines.map((line) => line.text).join('\n');
      const notice = view.notice;
      if (notice !== null && told.get(view.name) !== notice.seq) {
        if (told.has(view.name)) deps.tell(`${view.name}: ${notice.text}`);
        told.set(view.name, notice.seq);
      } else if (!told.has(view.name)) {
        told.set(view.name, 0);
      }
    });
    drawPanel();
  };

  const poll = async () => {
    try {
      const result = await deps.act({ kind: 'buttons' });
      if (polling !== null && result.ok && Array.isArray(result.buttons)) {
        views = result.buttons;
        draw();
      }
    } catch {
      // the connection is down: the next poll asks again
    }
  };

  /** @type {ReturnType<typeof setInterval> | null} */
  let polling = null;
  doc.addEventListener('mousedown', (event) => {
    const target = event.target;
    if (open === null || !(target instanceof Node)) return;
    if (panel.contains(target) || buttons.some((b) => b.contains(target))) return;
    open = null;
    drawPanel();
  });
  return {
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
