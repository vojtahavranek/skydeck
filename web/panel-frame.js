// The boot script of a panel's frame (S2 8.2.1, 15.6). The server puts this file, inline, into the
// one document of `/panel-frame` (src/window/panel-frame.ts), whose policy names it by its hash: so
// it is a classic script, it is all a document nested in a panel may run, and it may hold neither a
// closing script tag nor the start of an HTML comment.
//
// It takes WebRTC away, which no policy covers, says `boot`, and then takes the panel's page from
// skydeck's page: parsed without running it, put in as this document, each inline script started
// as a `blob:` script, in order. From then on it carries messages between the two.
//
// skydeck's page → frame: `load` { html, word, dark, chords }, the first one only; `theme`
// { dark }; `panel` { session?, lines? }, a line being the text of one JSON value.
// Frame → page: `boot`; `ready` once every script ran; `got` after each `panel`; `send` { value };
// `open` { url }; `error` { text }; `focus` { word, down }.
//
// The panel's scripts share this document and can change every global. So what runs after them uses
// only what this closure took before them, and messages have no prototype whose getters could be
// the panel's. `word`, the secret of this opening, is how the page tells this script's words about
// the keyboard from the panel's: it stays in the closure, on no object the panel can reach.
(() => {
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
    Reflect.deleteProperty(window, name);
  }

  const host = parent;
  const now = performance.now.bind(performance);
  const parse = JSON.parse;
  const raise = reportError;
  const text = String;
  const EventOf = Event;
  const toDocument = document.dispatchEvent.bind(document);
  const toWindow = dispatchEvent.bind(window);

  const MAX_ERRORS = 5;
  const MAX_ERROR_LENGTH = 300;
  /** A press of the mouse counts as the cause of the focus that follows it for this long. */
  const PRESS_MS = 500;
  /** Types that name a program. Any other the browser does not know is a data block. */
  const PROGRAM = /script|^module\b|babel|\b[jt]sx\b/;

  /** @type {WindowPostMessageOptions} */
  const toAny = Object.assign(Object.create(null), { targetOrigin: '*' });

  /**
   * Attributes a started script does not keep: `for` and `event` could keep it from running, and
   * `ready` would never come; `integrity` and `crossorigin`, which mean nothing on an inline
   * script, would count for its `blob:` source.
   */
  const NOT_KEPT = ['src', 'nonce', 'type', 'for', 'event', 'integrity', 'crossorigin'];

  let word = '';
  let loaded = false;
  let pressedAt = -Infinity;
  let errors = 0;
  let lastError = '';

  /** @param {object} message */
  const post = (message) => {
    host.postMessage({ __proto__: null, ...message }, toAny);
  };
  /** @param {string} what */
  const complain = (what) => {
    // A thing both policies refuse is reported by each of them.
    if (errors >= MAX_ERRORS || what === lastError) return;
    errors++;
    lastError = what;
    post({ type: 'error', text: what.slice(0, MAX_ERROR_LENGTH) });
  };

  // First of all listeners, and in the capture phase: the panel can neither hear these before this
  // script nor stop them.
  addEventListener(
    'pointerdown',
    (event) => {
      if (event.isTrusted) pressedAt = now();
    },
    true,
  );
  addEventListener(
    'focus',
    (event) => {
      if (event.isTrusted) post({ type: 'focus', word, down: now() - pressedAt < PRESS_MS });
    },
    true,
  );
  addEventListener('error', (event) => {
    complain(text(event.message));
  });
  addEventListener('unhandledrejection', (event) => {
    complain(`Uncaught (in promise) ${text(event.reason)}`);
  });
  document.addEventListener('securitypolicyviolation', (event) => {
    complain(`not allowed in a panel: ${event.blockedURI} (${event.violatedDirective})`);
  });

  /** @typedef {{ call: (value: unknown) => void, next: Listener | null }} Listener */
  /**
   * What the panel listens to, and the last value of a kind for one that listens late.
   * @typedef {{ first: Listener | null, end: Listener | null, has: boolean, last: unknown }} Heard
   */
  /** @type {{ session: Heard, data: Heard }} */
  const kinds = {
    session: { first: null, end: null, has: false, last: null },
    data: { first: null, end: null, has: false, last: null },
  };

  /**
   * @param {'session' | 'data'} kind
   * @param {unknown} value
   */
  const tell = (kind, value) => {
    const heard = kinds[kind];
    heard.has = true;
    heard.last = value;
    // One that is added meanwhile has got this value already (`on`).
    const { end } = heard;
    for (let at = heard.first; at !== null; at = at === end ? null : at.next) {
      const { call } = at;
      try {
        call(value);
      } catch (error) {
        raise(error);
      }
    }
  };

  Object.defineProperty(window, 'skydeck', {
    value: Object.freeze({
      /**
       * @param {string} kind
       * @param {(value: unknown) => void} call
       */
      on(kind, call) {
        if ((kind !== 'session' && kind !== 'data') || typeof call !== 'function') {
          throw new TypeError("skydeck.on takes 'session' or 'data', and a function");
        }
        const heard = kinds[kind];
        const added = { call, next: null };
        if (heard.end === null) heard.first = added;
        else heard.end.next = added;
        heard.end = added;
        if (heard.has) call(heard.last);
      },
      /** @param {unknown} value */
      send(value) {
        post({ type: 'send', value });
      },
      /** @param {unknown} url */
      open(url) {
        post({ type: 'open', url: text(url) });
      },
    }),
  });

  /** @param {unknown} dark */
  const paint = (dark) => {
    document.documentElement.style.colorScheme = dark === true ? 'dark' : 'light';
  };

  /** @param {string} html */
  const load = (html) => {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    // Parsed as for a browser without scripts: what stands in there is not for this one.
    for (const other of parsed.querySelectorAll('noscript')) other.remove();
    document.replaceChild(document.adoptNode(parsed.documentElement), document.documentElement);
    let left = 1;
    const done = () => {
      if (--left > 0) return;
      toDocument(new EventOf('DOMContentLoaded', { bubbles: true }));
      toWindow(new EventOf('load'));
      post({ type: 'ready' });
    };
    for (const old of document.querySelectorAll('script')) {
      const type = (old.getAttribute('type') ?? '').trim().toLowerCase();
      if (old.hasAttribute('nomodule')) continue;
      if (type !== '' && type !== 'text/javascript' && type !== 'module') {
        if (PROGRAM.test(type)) {
          complain(`a script of type "${type}" is not started; use no type, or "module"`);
        }
        continue;
      }
      if (old.hasAttribute('src')) {
        complain(`a script with src is not started: ${old.getAttribute('src')}; put it inline`);
        continue;
      }
      const script = document.createElement('script');
      for (const { name, value } of old.attributes) {
        if (!NOT_KEPT.includes(name)) script.setAttribute(name, value);
      }
      script.type = type === 'module' ? 'module' : 'text/javascript';
      script.async = false;
      script.src = URL.createObjectURL(new Blob([old.textContent], { type: 'text/javascript' }));
      left++;
      script.addEventListener('load', done);
      script.addEventListener('error', done);
      old.replaceWith(script);
    }
    done();
  };

  addEventListener('message', (event) => {
    if (event.source !== host) return;
    const message = event.data;
    if (message.type === 'load') {
      if (loaded) return;
      loaded = true;
      word = message.word;
      load(message.html);
      paint(message.dark);
    } else if (!loaded) {
      return;
    } else if (message.type === 'theme') {
      paint(message.dark);
    } else if (message.type === 'panel') {
      if (message.session !== undefined) tell('session', message.session);
      const { lines } = message;
      if (lines !== undefined) {
        for (let n = 0; n < lines.length; n++) tell('data', parse(lines[n]));
      }
      post({ type: 'got' });
    }
  });

  // Once this document's own load is over, so that the panel's scripts meet one `load`, not two.
  addEventListener('load', () => post({ type: 'boot' }), { once: true });
})();
