// The window's panels (S2 7.12, 12.6, 15.6): the title bar's `Panels` button with its list, and the
// one open panel beside the right side. The panel's page runs in a sandboxed frame of skydeck's
// (`/panel-frame`, web/panel-frame.js), which gets the page and the program's lines from here with
// `postMessage`. What the frame posts is the panel's: it is checked (web/panels-text.js) before
// anything of it goes on, and nothing it says makes skydeck act. A link is only offered; the click
// on skydeck's own `Open`, outside the frame, opens it.
//
// Page → frame and back: web/panel-frame.js names the messages. Page ↔ server: `act panels`,
// `panel-on`, `panel-off`, `panel-open`, `panel-close`, and `panel`, `panel-in`, `panel-got`.
/** @import { Holding, Seen } from './panels-text.js' */
/** @import { KeyLike } from './keys.js' */
/** @import { PanelMessage, PanelView, ResultMessage } from '../src/window/protocol.ts' */
import { placeUnder } from './buttons.js';
import {
  askLines,
  diedOpening,
  didNotFinish,
  errorNote,
  frameChords,
  keyboardRule,
  LAST_KEY,
  linkOffer,
  lockOf,
  NOT_CONNECTED,
  OPEN_KEY,
  readTrying,
  RELOADED,
  RIGHTS,
  sendLimit,
  sendLine,
  SETTLED_MS,
  shownAddress,
  stateText,
  TOO_MANY,
  TRYING_KEY,
  WORD_MS,
} from './panels-text.js';

/** `Open` does nothing for this long after the address changed: a swap under the pointer opens
 *  nothing. */
const OPEN_GUARD_MS = 500;
/** The offered address changes at most this often. */
const OFFER_MS = 1000;

/** The profile's storage; one that throws keeps nothing. */
const kept = {
  /** @param {string} key @returns {string | null} */
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  /** @param {string} key @param {string | null} value */
  set(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // Not kept.
    }
  },
};

/**
 * @typedef {object} PanelsDeps
 * @property {(action: Record<string, unknown> & { kind: string }) => Promise<ResultMessage>} act
 * @property {(message: Record<string, unknown> & { t: string }) => boolean} send
 * @property {(url: string) => void} openLink
 * @property {() => boolean} dark  whether the page is dark now
 * @property {string} windowId
 * @property {(text: string) => void} say  a line in the key bar
 * @property {(key: KeyLike) => void} key  a key of the window's own, pressed in the panel
 * @property {() => void} keyboardMoved  `hasKeyboard` may answer otherwise now
 * @property {() => void} keepKeyboard  what had the keyboard may be gone
 * @property {() => void} giveKeyboard  the keyboard to the zone's holder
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
  const chords = frameChords();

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
    return frame;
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
        toFrame(opening, { type: 'load', html, word, dark: deps.dark(), chords });
        return;
      }
      case 'ready':
        if (opening.ready) return;
        opening.ready = true;
        if (guard !== null) setTimeout(guard, SETTLED_MS);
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
      case 'focus':
        if (message['word'] !== opening.word) return;
        look(); // the page may hear of it here first
        seen({ kind: 'word', down: message['down'] === true });
        return;
      case 'key': {
        if (message['word'] !== opening.word || holding !== 'kept' || !hasKeyboard()) return;
        const { key, code, ctrlKey, shiftKey } = message;
        if (typeof key !== 'string' || typeof code !== 'string') return;
        deps.key({
          key,
          code,
          ctrlKey: ctrlKey === true,
          shiftKey: shiftKey === true,
          altKey: false,
          metaKey: false,
        });
        return;
      }
    }
  });

  // --- the keyboard -------------------------------------------------------------------------------

  /** @type {Holding} */
  let holding = 'out';
  /** What had the keyboard last outside the frame. @type {Element | null} */
  let holder = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let wordTimer = null;
  /** The frame has it, or `dom.panel` holds it for the next one (`holdKeyboard`). */
  const hasKeyboard = () => {
    const at = doc.activeElement;
    return at !== null && (at === open?.frame || at === dom.panel);
  };
  /** Keeps the keyboard in the panel while its frame is replaced. */
  const holdKeyboard = () => {
    dom.panel.tabIndex = -1;
    dom.panel.focus();
    seen({ kind: 'own' }); // the page put it there; the rule would give it back after WORD_MS
  };
  /** Ends that: to the new frame, or for null to the zone's holder. A dialog that took the keyboard
   *  meanwhile keeps it. @param {HTMLIFrameElement | null} frame */
  const passKeyboard = (frame) => {
    if (doc.activeElement === dom.panel) {
      if (frame === null) deps.giveKeyboard();
      else frame.focus();
    }
    dom.panel.removeAttribute('tabindex');
  };
  /**
   * The rule of who has the keyboard (`keyboardRule`). It gives the keyboard back only from the word
   * and the timeout: inside a `blur` or `focusin` the active element looks right while the keys
   * still go into the frame.
   * @param {Seen} what
   */
  const seen = (what) => {
    const before = holding;
    const { state, giveBack } = keyboardRule(before, what);
    holding = state;
    if (state !== 'asking' && wordTimer !== null) {
      clearTimeout(wordTimer);
      wordTimer = null;
    }
    if (state === 'asking' && before !== 'asking') {
      wordTimer = setTimeout(() => seen({ kind: 'timeout' }), WORD_MS);
    }
    if (giveBack) {
      if (holder instanceof HTMLElement && holder.isConnected) holder.focus();
      if (hasKeyboard()) deps.giveKeyboard(); // the holder could not take it
    }
    if (state !== before) deps.keyboardMoved();
  };
  const look = () => {
    const inFrame = hasKeyboard();
    if (!inFrame && doc.activeElement !== doc.body) holder = doc.activeElement;
    seen({ kind: 'look', inFrame });
  };
  addEventListener('blur', look);
  addEventListener('focus', look);
  doc.addEventListener('focusin', (event) => {
    look();
    // A panel's own focus() makes no `focusin` here; the page's does.
    if (event.target === open?.frame) seen({ kind: 'own' });
  });

  // --- the panel that was open at the last start --------------------------------------------------

  /** Gives up the mark and the lock of an opening at the start. @type {(() => void) | null} */
  let guard = null;
  const settle = () => {
    guard?.();
  };
  addEventListener('pagehide', settle); // a page that a panel stalls never runs it

  /** Marks that this window is opening `name`, and holds a lock that ends with the window.
   *  @param {string} name */
  const beginGuard = (name) =>
    new Promise((/** @type {(value: void) => void} */ begun) => {
      const mark = JSON.stringify({ name, window: deps.windowId, atMs: Date.now() });
      void navigator.locks.request(
        lockOf(deps.windowId),
        () =>
          new Promise((/** @type {(value: void) => void} */ release) => {
            guard = () => {
              guard = null;
              if (kept.get(TRYING_KEY) === mark) kept.set(TRYING_KEY, null);
              release();
            };
            kept.set(TRYING_KEY, mark);
            begun();
          }),
      );
    });

  /** Opens the panel that was open when the profile's window was last closed, unless that opening
   *  is what stalled it. */
  const openLast = async () => {
    const name = kept.get(OPEN_KEY);
    if (name === null) return;
    const trying = readTrying(kept.get(TRYING_KEY));
    if (trying !== null) {
      const { held = [] } = await navigator.locks.query();
      const locks = held.map((lock) => lock.name ?? '');
      if (diedOpening(trying, locks, Date.now())) {
        kept.set(TRYING_KEY, null);
        deps.say(didNotFinish(trying.name));
        return;
      }
    }
    const view = usable((await ask()).find((one) => one.name === name));
    if (view === null || open !== null) return;
    // The mark of another window that is opening its own now stays as it is.
    if (trying === null) await beginGuard(name);
    if (open === null) openPanel(name, view.title);
    else settle();
  };

  // --- opening and closing ----------------------------------------------------------------------

  /** `keep`: another frame follows at once, and the keyboard stays in the panel. */
  const clear = (keep = false) => {
    const hadKeyboard = !keep && hasKeyboard();
    open = null;
    clearOffer();
    offeredAt = -Infinity;
    say('');
    body.replaceChildren(); // the frame goes, and what ran in it
    if (hadKeyboard) {
      look();
      deps.giveKeyboard();
    }
    if (!keep) dom.panel.removeAttribute('tabindex');
  };

  const closeOpen = () => {
    if (open === null) return;
    void deps.act({ kind: 'panel-close', run: open.run });
    settle();
    kept.set(OPEN_KEY, null);
    clear();
    delete dom.main.dataset['panel'];
    dom.panel.hidden = true;
    dom.bar.hidden = true;
    drawList();
  };

  /** @param {string} text */
  const setTitle = (text) => {
    title.textContent = text;
    title.title = text;
    dom.panel.setAttribute('aria-label', text);
  };

  /**
   * Opens the panel, in the place of the one that is open: the server ends that one's program.
   * @param {string} name
   * @param {string} shownTitle  until the answer brings the one just read
   * @param {boolean} [keepKeyboard]  the open one has the keyboard, and the new frame gets it
   */
  const openPanel = (name, shownTitle, keepKeyboard = false) => {
    if (keepKeyboard) holdKeyboard(); // before the frame goes
    clear(keepKeyboard);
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
    setTitle(shownTitle);
    dom.panel.hidden = false;
    dom.bar.hidden = false;
    dom.main.dataset['panel'] = '';
    kept.set(OPEN_KEY, name);
    kept.set(LAST_KEY, name);
    if (!connected) say(NOT_CONNECTED);
    drawList();
    void deps.act({ kind: 'panel-open', name, run: opening.run }).then((result) => {
      if (open !== opening || !connected) return; // a lost connection: the next welcome opens it
      if (result.ok && result.panel !== undefined) {
        opening.html = result.panel.html;
        setTitle(result.panel.title);
        passKeyboard(showFrame(opening));
        return;
      }
      if (result.panelOff === true) {
        closeOpen();
        showList(name);
        return;
      }
      settle();
      passKeyboard(null);
      sayEnded(result.error ?? 'the panel could not be opened', []);
    });
  };
  const reopen = (keepKeyboard = false) => {
    if (open !== null) openPanel(open.name, title.textContent ?? '', keepKeyboard);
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
  /** How many panels there are; null before the first list. @type {number | null} */
  let count = null;
  /** The panel the list was opened at. */
  let marked = '';
  /** What had the keyboard when a key opened the list, which then has it. @type {Element | null} */
  let from = null;

  /** @param {PanelView | undefined} view */
  const usable = (view) =>
    view !== undefined && view.state === 'on' && view.problem === null ? view : null;

  /** @param {PanelView} view */
  const rowOf = (view) => {
    const row = el('div', 'panels-row');
    row.dataset['name'] = view.name;
    if (view.name === marked) row.dataset['marked'] = '';
    const isOpen = open?.name === view.name;
    const line = usable(view)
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

  /**
   * Shows the list, at the panel `name` when one is given; `byKey`: it takes the keyboard, and gives
   * it back when it closes.
   * @param {string} [name]
   * @param {boolean} [byKey]
   */
  const showList = (name = '', byKey = false) => {
    marked = name;
    refused = '';
    if (byKey && list.hidden) from = doc.activeElement;
    list.hidden = false;
    drawList();
    void ask().then(() => {
      if (list.hidden) return;
      const row = list.querySelector('[data-marked]');
      row?.scrollIntoView({ block: 'nearest' });
      if (byKey) {
        const first = (row ?? list).querySelector('button');
        (first ?? dom.button).focus();
      }
    });
  };
  const hideList = () => {
    if (list.hidden) return;
    const hadKeyboard = list.contains(doc.activeElement) || doc.activeElement === dom.button;
    list.hidden = true;
    drawList();
    const back = from;
    from = null;
    if (!hadKeyboard) return;
    if (back instanceof HTMLElement && back.isConnected) back.focus();
    else deps.keepKeyboard();
  };

  /** A click on the panel in the list, a pick in the switcher: opens it, or closes the open one.
   *  @param {string} name @param {boolean} byKey */
  const press = async (name, byKey) => {
    if (open?.name === name) {
      closeOpen();
      return;
    }
    const before = open;
    const view = usable((await ask()).find((one) => one.name === name));
    if (open !== before) return; // the user did something else meanwhile
    if (view === null) showList(name, byKey);
    else openPanel(name, view.title);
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
    const byKey = from !== null;
    hideList();
    if (!byKey) dom.button.focus();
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
    /** Whether the panel has the keyboard. */
    hasKeyboard,
    /** Whether there is a panel at all; an open one whose folder is gone counts until it is closed. */
    any: () => (count ?? 0) > 0 || open !== null,
    /** Ctrl+Shift+B: closes the open panel, else opens the last one used. */
    toggle() {
      const last = open?.name ?? kept.get(LAST_KEY);
      if (last === null) showList('', true);
      else void press(last, true);
    },
    press,
    /** The list says how many panels there are: without one nothing of them shows.
     *  @param {number} now */
    count(now) {
      if (now === count) return;
      if (count === null && now > 0) void openLast();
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
      // No act of the user: a keyboard that is in the panel by right stays there.
      reopen(holding === 'kept' && hasKeyboard());
    },
    lost() {
      connected = false;
      if (open !== null) say(NOT_CONNECTED);
    },
  };
}
