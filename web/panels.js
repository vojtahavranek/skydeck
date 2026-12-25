// The window's panels (S2 7.12, 12.6, 15.6): the title bar's `Panels` button with its list, and the
// one open panel beside the right side. The panel's page runs in a sandboxed frame of skydeck's
// (`/panel-frame`, web/panel-frame.js), which gets the page and the program's lines from here with
// `postMessage`. What the frame posts is the panel's: it is checked (web/panels-text.js) before
// anything of it goes on, and nothing it says makes skydeck act. A link is only offered; the click
// on skydeck's own `Open`, outside the frame, opens it.
//
// Page → frame and back: web/panel-frame.js names the messages. Page ↔ server: `act panels`,
// `panel-on`, `panel-off`, `panel-open`, `panel-close`, and `panel`, `panel-in`, `panel-got`.
/** @import { PanelMessage, PanelView, ResultMessage } from '../src/window/protocol.ts' */
import { placeUnder } from './buttons.js';
import {
  askLines,
  errorNote,
  linkOffer,
  NOT_CONNECTED,
  RELOADED,
  RIGHTS,
  sendLimit,
  sendLine,
  shownAddress,
  stateText,
  TOO_MANY,
} from './panels-text.js';

/** `Open` does nothing for this long after the address changed: a swap under the pointer opens
 *  nothing. */
const OPEN_GUARD_MS = 500;
/** The offered address changes at most this often. */
const OFFER_MS = 1000;

/**
 * @typedef {object} PanelsDeps
 * @property {(action: Record<string, unknown> & { kind: string }) => Promise<ResultMessage>} act
 * @property {(message: Record<string, unknown> & { t: string }) => boolean} send
 * @property {(url: string) => void} openLink
 * @property {() => boolean} dark  whether the page is dark now
 */

/**
 * One opening of a panel.
 * @typedef {object} Opening
 * @property {string} name
 * @property {number} run  the page's own number for it, which the server's messages carry
 * @property {string} word  the secret of the boot script
 * @property {HTMLIFrameElement | null} frame  null until its page came, and when it did not
 * @property {string} html
 * @property {boolean} booted  the page was given to the frame
 * @property {boolean} ready  the panel's scripts ran
 * @property {Pick<PanelMessage, 'session' | 'lines'>[]} waiting  for `ready`
 * @property {number} owed  messages the frame has not answered
 * @property {boolean} ended  its note says how it ended and stays
 * @property {(nowMs: number) => boolean} maySend
 */

/**
 * @param {{ button: HTMLElement, main: HTMLElement, bar: HTMLElement, panel: HTMLElement }} dom
 * @param {PanelsDeps} deps
 */
export function createPanels(dom, deps) {
  const doc = dom.panel.ownerDocument;

  /**
   * @param {string} tag
   * @param {string} className
   * @param {string} [text]
   * @returns {HTMLElement}
   */
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  /**
   * @param {string} className
   * @param {string} text
   * @param {() => void} press
   */
  const buttonOf = (className, text, press) => {
    const node = /** @type {HTMLButtonElement} */ (el('button', className, text));
    node.type = 'button';
    node.addEventListener('click', press);
    return node;
  };

  // --- the panel's own parts --------------------------------------------------------------------

  const title = el('span', 'panel-title');
  const reload = buttonOf('header-button', 'Reload', () => reopen());
  reload.title = 'Read the panel’s files again and start it anew';
  const close = buttonOf('panel-close', '×', () => closeOpen());
  close.title = 'Close the panel';
  close.setAttribute('aria-label', 'Close the panel');
  const head = el('div', 'panel-head');
  head.append(title, reload, close);

  const offer = el('div', 'panel-offer');
  const address = el('span', 'panel-address');
  const openIt = buttonOf('header-button panel-open-link', 'Open', () => {});
  const refuse = buttonOf('panel-close', '×', () => clearOffer());
  refuse.setAttribute('aria-label', 'Do not open the link');
  for (const one of [openIt, refuse]) one.tabIndex = -1;
  offer.append(address, openIt, refuse);

  const note = el('div', 'panel-note');
  note.setAttribute('role', 'status');
  const body = el('div', 'panel-body');
  dom.panel.replaceChildren(head, offer, note, body);
  // As the page's chrome: a click there leaves the keyboard where it was. The note's text can be
  // selected and copied.
  for (const one of [head, offer]) {
    one.addEventListener('mousedown', (event) => event.preventDefault());
  }

  let runs = 0;
  /** @type {Opening | null} */
  let open = null;
  let connected = false;

  /**
   * @param {string} text
   * @param {string[]} [lines]
   */
  const say = (text, lines) => {
    const again = lines !== undefined;
    note.replaceChildren(el('div', 'panel-note-text', text));
    if (again && lines.length > 0) note.append(el('pre', 'panel-note-lines', lines.join('\n')));
    if (again) note.append(buttonOf('header-button', 'Start again', () => reopen()));
    note.hidden = text === '';
  };
  /** A note of something left out; it does not cover how the panel ended. @param {string} text */
  const remark = (text) => {
    if (open?.ended !== true) say(text);
  };
  /** @param {string} text @param {string[]} lines */
  const sayEnded = (text, lines) => {
    if (open !== null) open.ended = true;
    say(text, lines);
  };

  // --- a link the panel offers ------------------------------------------------------------------

  let offered = '';
  let offeredAt = -Infinity;
  /** @type {string | null} */
  let nextOffer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let offerTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let guardTimer = null;
  const clearOffer = () => {
    offered = '';
    nextOffer = null;
    offer.hidden = true;
  };
  /** @param {string} href */
  const showOffer = (href) => {
    offered = href;
    offeredAt = performance.now();
    address.textContent = shownAddress(href);
    address.title = href;
    offer.hidden = false;
    openIt.setAttribute('aria-disabled', 'true');
    if (guardTimer !== null) clearTimeout(guardTimer);
    guardTimer = setTimeout(() => openIt.removeAttribute('aria-disabled'), OPEN_GUARD_MS);
  };
  /** @param {string} href */
  const offerLink = (href) => {
    if (href === offered) {
      nextOffer = null;
      return;
    }
    const left = offeredAt + OFFER_MS - performance.now();
    if (left <= 0) {
      showOffer(href);
      return;
    }
    nextOffer = href; // the newest, once the last one had its second
    offerTimer ??= setTimeout(() => {
      offerTimer = null;
      if (nextOffer === null) return;
      const next = nextOffer;
      nextOffer = null;
      showOffer(next);
    }, left);
  };
  openIt.addEventListener('click', (event) => {
    if (!event.isTrusted || offered === '' || performance.now() - offeredAt < OPEN_GUARD_MS) return;
    const href = offered;
    clearOffer();
    deps.openLink(href);
  });

  // --- the frame --------------------------------------------------------------------------------

  /** @param {Opening} opening @param {object} message */
  const toFrame = (opening, message) => {
    opening.frame?.contentWindow?.postMessage(message, '*');
  };
  /** @param {Opening} opening @param {Pick<PanelMessage, 'session' | 'lines'>} data */
  const feed = (opening, data) => {
    opening.owed++;
    toFrame(opening, { type: 'panel', ...data });
  };

  /** @param {Opening} opening */
  const showFrame = (opening) => {
    const frame = doc.createElement('iframe');
    frame.className = 'panel-frame';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.tabIndex = -1;
    frame.title = title.textContent ?? '';
    frame.src = '/panel-frame';
    opening.frame = frame;
    body.replaceChildren(frame);
  };

  addEventListener('message', (event) => {
    const opening = open;
    if (opening === null || opening.frame === null) return;
    if (event.source === null || event.source !== opening.frame.contentWindow) return;
    const message = /** @type {Record<string, unknown> | null} */ (event.data);
    if (typeof message !== 'object' || message === null) return;
    switch (message['type']) {
      case 'boot': {
        // Once only: the panel can post it too, or load the frame again, and must not be given the
        // word that tells the boot script from it.
        if (opening.booted) {
          remark(RELOADED);
          return;
        }
        opening.booted = true;
        const { word, html } = opening;
        toFrame(opening, { type: 'load', html, word, dark: deps.dark(), chords: [] });
        return;
      }
      case 'ready':
        if (opening.ready) return;
        opening.ready = true;
        for (const data of opening.waiting.splice(0)) feed(opening, data);
        return;
      case 'got':
        if (opening.owed === 0) return;
        opening.owed--;
        deps.send({ t: 'panel-got', run: opening.run });
        return;
      case 'send': {
        if (!opening.maySend(performance.now())) {
          remark(TOO_MANY);
          return;
        }
        const sent = sendLine(message['value']);
        if ('note' in sent) remark(sent.note);
        else deps.send({ t: 'panel-in', run: opening.run, line: sent.line });
        return;
      }
      case 'open': {
        const link = linkOffer(message['url']);
        if ('note' in link) remark(link.note);
        else offerLink(link.href);
        return;
      }
      case 'error':
        remark(errorNote(message['text']));
        return;
    }
  });

  // --- opening and closing ----------------------------------------------------------------------

  const clear = () => {
    open = null;
    clearOffer();
    offeredAt = -Infinity;
    say('');
    body.replaceChildren(); // the frame goes, and what ran in it
  };

  const closeOpen = () => {
    if (open === null) return;
    void deps.act({ kind: 'panel-close', run: open.run });
    clear();
    delete dom.main.dataset['panel'];
    dom.panel.hidden = true;
    dom.bar.hidden = true;
    drawList();
  };

  /**
   * Opens the panel, in the place of the one that is open: the server ends that one's program.
   * @param {string} name
   * @param {string} shownTitle
   */
  const openPanel = (name, shownTitle) => {
    clear();
    /** @type {Opening} */
    const opening = {
      name,
      run: ++runs,
      word: crypto.randomUUID(),
      frame: null,
      html: '',
      booted: false,
      ready: false,
      waiting: [],
      owed: 0,
      ended: false,
      maySend: sendLimit(),
    };
    open = opening;
    title.textContent = shownTitle;
    title.title = shownTitle;
    dom.panel.setAttribute('aria-label', shownTitle);
    dom.panel.hidden = false;
    dom.bar.hidden = false;
    dom.main.dataset['panel'] = '';
    drawList();
    void deps.act({ kind: 'panel-open', name, run: opening.run }).then((result) => {
      if (open !== opening || !connected) return; // a lost connection: the next welcome opens it
      if (result.ok && result.panel !== undefined) {
        opening.html = result.panel.html;
        showFrame(opening);
        return;
      }
      if (result.panelOff === true) {
        closeOpen();
        showList(name);
        return;
      }
      sayEnded(result.error ?? 'the panel could not be opened', []);
    });
  };
  const reopen = () => {
    if (open !== null) openPanel(open.name, title.textContent ?? '');
  };

  // --- the list under the button ----------------------------------------------------------------

  const list = el('div', 'panels-list');
  list.hidden = true;
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', 'Panels');
  dom.button.after(list); // Tab goes from the button into it
  /** @type {PanelView[]} */
  let views = [];
  let refused = '';
  let count = 0;
  /** The panel the list was opened at. */
  let marked = '';

  /** @param {PanelView} view */
  const rowOf = (view) => {
    const row = el('div', 'panels-row');
    row.dataset['name'] = view.name;
    if (view.name === marked) row.dataset['marked'] = '';
    const isOpen = open?.name === view.name;
    const usable = view.state === 'on' && view.problem === null;
    const line = usable
      ? buttonOf('panels-line', '', () => {
          hideList();
          if (isOpen) closeOpen();
          else openPanel(view.name, view.title);
        })
      : el('div', 'panels-line');
    line.append(
      el('span', 'panels-title', view.title),
      el('span', 'panels-name', view.name),
      el('span', 'panels-state', stateText(view, isOpen)),
    );
    const first = el('div', 'panels-first');
    first.append(line);
    if (view.state === 'on') {
      const off = buttonOf('header-button', 'Turn off', () => void turn(view, false));
      first.append(off);
    }
    row.append(first);
    if (view.problem !== null) {
      row.append(el('div', 'panels-problem', view.problem));
    } else if (view.state !== 'on') {
      const facts = el('dl', 'panels-facts');
      for (const [label, text] of askLines(view)) {
        facts.append(el('dt', '', label), el('dd', '', text));
      }
      const ask = el('div', 'panels-ask');
      ask.append(el('span', '', view.program === null ? '' : RIGHTS));
      ask.append(buttonOf('panels-on', 'Turn on and open', () => void turn(view, true)));
      row.append(facts, ask);
    }
    return row;
  };

  const drawList = () => {
    dom.button.setAttribute('aria-expanded', String(!list.hidden));
    if (list.hidden) return;
    const focused = doc.activeElement;
    const at =
      focused instanceof HTMLElement && list.contains(focused)
        ? { name: focused.closest('.panels-row')?.getAttribute('data-name') ?? '' }
        : null;
    const rows = views.map(rowOf);
    list.replaceChildren(
      el('div', 'status-panel-head', 'Panels'),
      ...(refused === '' ? [] : [el('div', 'panels-problem', refused)]),
      ...rows,
    );
    placeUnder(dom.button, list);
    // The redraw replaced what had the keyboard: the same row's first button, else the button.
    if (at !== null) {
      const same = rows.find((row) => row.dataset['name'] === at.name)?.querySelector('button');
      (same ?? dom.button).focus();
    }
  };

  const ask = async () => {
    const result = await deps.act({ kind: 'panels' });
    if (result.panels !== undefined) views = result.panels;
    refused = result.ok ? refused : (result.error ?? '');
    drawList();
    return views;
  };

  /** Shows the list, at the panel `name` when one is given. @param {string} [name] */
  const showList = (name = '') => {
    marked = name;
    refused = '';
    list.hidden = false;
    drawList();
    void ask().then(() => {
      list.querySelector('[data-marked]')?.scrollIntoView({ block: 'nearest' });
    });
  };
  const hideList = () => {
    if (list.hidden) return;
    list.hidden = true;
    drawList();
  };

  /** @param {PanelView} view @param {boolean} on */
  const turn = async (view, on) => {
    const { name, rev } = view;
    refused = '';
    const result = await deps.act(
      on ? { kind: 'panel-on', name, rev } : { kind: 'panel-off', name },
    );
    if (!result.ok) refused = result.error ?? '';
    if (result.ok && on) {
      hideList();
      openPanel(name, view.title);
      return;
    }
    await ask();
  };

  dom.button.addEventListener('click', () => {
    if (list.hidden) showList();
    else hideList();
  });
  /** @param {KeyboardEvent} event */
  const onKey = (event) => {
    if (event.repeat && event.key === 'Enter') event.preventDefault();
    if (event.key !== 'Escape' || list.hidden) return;
    hideList();
    dom.button.focus();
  };
  dom.button.addEventListener('keydown', onKey);
  list.addEventListener('keydown', onKey);
  // In the capture phase, as the status buttons' panel; a click into a frame gives the page only a
  // `blur`.
  doc.addEventListener(
    'mousedown',
    (event) => {
      if (!(event.target instanceof Node)) return;
      if (!list.contains(event.target) && !dom.button.contains(event.target)) hideList();
    },
    true,
  );
  addEventListener('blur', hideList);

  return {
    /** The list says how many panels there are: without one nothing of them shows.
     *  @param {number} now */
    count(now) {
      if (now === count) return;
      count = now;
      dom.button.hidden = count === 0;
      if (count === 0) hideList();
      else if (!list.hidden) void ask();
    },
    /** @param {PanelMessage} message */
    message(message) {
      const opening = open;
      if (opening === null || message.run !== opening.run) return;
      const { session, lines, note: left, ended } = message;
      if (session !== undefined || lines !== undefined) {
        const data = {
          ...(session === undefined ? {} : { session }),
          ...(lines === undefined ? {} : { lines }),
        };
        if (opening.ready) feed(opening, data);
        else opening.waiting.push(data);
      }
      if (left !== undefined) remark(left);
      if (ended !== undefined) sayEnded(ended.text, ended.lines);
    },
    /** The page's colours may have changed. */
    theme() {
      if (open !== null) toFrame(open, { type: 'theme', dark: deps.dark() });
    },
    /** The connection is open: the server knows nothing of an opening of the last one. */
    connected() {
      connected = true;
      reopen();
    },
    lost() {
      connected = false;
      if (open !== null) say(NOT_CONNECTED);
    },
  };
}
