// What a panel's page can do (S2 8.2.1, 15.6): the frame of `/panel-frame` in skydeck's real page,
// served by the real server with its real headers. A hostile panel tries every way out this suite
// knows, against counters for HTTP requests, TCP connections and UDP packets on loopback; each must
// stay at zero, and the same counters see the same code once one of the two policies is taken away.
// Then the boot script's side: how it loads a page and what it tells of the keyboard. Chromium
// only: Edge is the owner's manual check.
//
// Not measured, as an unfenced page showed none here either: name lookups (`dns-prefetch`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Page } from 'playwright';

import { sleep } from '../test/helpers/keeper.ts';
import { browser } from './helpers/browser.ts';
import { MARKUP, REPORT, sink, trying, WAYS_OUT } from './helpers/hostile-panel.ts';
import type { Reached } from './helpers/hostile-panel.ts';
import { PAGE_WAIT_MS, connection, launched } from './helpers/shell.ts';

/** How long a way out gets before its counters are read. */
const TRY_MS = 1500;
/** How many frames try at once. */
const AT_ONCE = 6;

/** What a frame posted, as the page got it. */
interface Posted {
  type: string;
  [field: string]: unknown;
}

/** Puts a frame into the page and hands it `html` at its first `boot`, as skydeck's page does. */
async function openFrame(
  page: Page,
  id: string,
  html: string,
  more: { word?: string; dark?: boolean; chords?: string } = {},
): Promise<void> {
  await page.evaluate(
    ({ id, load }) => {
      const frame = document.createElement('iframe');
      frame.id = id;
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:300px;z-index:9999';
      const posted: { type: string }[] = [];
      Reflect.set(globalThis, `posted-${id}`, posted);
      let given = false;
      addEventListener('message', (event) => {
        if (event.source === null || event.source !== frame.contentWindow) return;
        posted.push(event.data as { type: string });
        if ((event.data as { type: string }).type === 'boot' && !given) {
          given = true;
          frame.contentWindow?.postMessage(load, '*');
        }
      });
      frame.src = '/panel-frame';
      document.body.append(frame);
    },
    { id, load: { type: 'load', html, word: '', dark: false, chords: '', ...more } },
  );
}

const posted = (page: Page, id: string): Promise<Posted[]> =>
  page.evaluate((id) => [...(Reflect.get(globalThis, `posted-${id}`) as Posted[])], id);

const closeFrame = (page: Page, id: string): Promise<void> =>
  page.evaluate((id) => document.getElementById(id)?.remove(), id);

const tellFrame = (page: Page, id: string, message: object): Promise<void> =>
  page.evaluate(
    ({ id, message }) => {
      (document.getElementById(id) as HTMLIFrameElement).contentWindow?.postMessage(message, '*');
    },
    { id, message },
  );

/** The messages of a frame once `enough` says so. */
async function untilPosted(
  page: Page,
  id: string,
  enough: (all: Posted[]) => boolean,
): Promise<Posted[]> {
  const deadline = performance.now() + PAGE_WAIT_MS;
  for (;;) {
    const all = await posted(page, id);
    if (enough(all)) return all;
    assert.ok(performance.now() < deadline, `${id} posted only ${JSON.stringify(all)}`);
    await sleep(20);
  }
}

const has =
  (type: string) =>
  (all: Posted[]): boolean =>
    all.some((message) => message.type === type);

/** The `r` of each `report` a panel of this file posted. */
const reports = (all: Posted[]): unknown[] =>
  all.filter((message) => message.type === 'report').map((message) => message['r']);

test('a panel’s page is fenced in, on skydeck’s real page', async (t) => {
  const chromium = await browser(t, { webrtc: true });
  const { page } = await launched(t, chromium);
  // Chromium asks before a page from elsewhere may reach loopback, and takes an answer of
  // `route.fulfill` for one: granted, so that the zeros below are the policies' and the controls'
  // requests come.
  await page.context().grantPermissions(['local-network-access']);
  await page.evaluate(() => Reflect.set(globalThis, 'stillHere', true));

  /** Opens a frame for each page, and says what each reached and reported. */
  const attempt = async (
    t: TestContext,
    pages: [string, (http: string, ice: string) => string][],
  ): Promise<{ name: string; reached: Reached; all: Posted[] }[]> => {
    const tries = await Promise.all(
      pages.map(async ([name, html], n) => {
        const to = await sink(t);
        await openFrame(page, `try-${n}`, html(to.http, to.ice));
        return { name, to, id: `try-${n}` };
      }),
    );
    for (const { id } of tries) await untilPosted(page, id, (all) => reports(all).length > 0);
    await sleep(TRY_MS);
    const results = [];
    for (const { name, to, id } of tries) {
      results.push({ name, reached: to.reached(), all: await posted(page, id) });
      await closeFrame(page, id);
    }
    return results;
  };

  await t.test('no way out sends a request, a connection or a packet', async (t) => {
    const ways: [string, (http: string, ice: string) => string][] = [
      ...Object.entries(WAYS_OUT).map(([name, code]): [string, typeof code] => [
        name,
        (http, ice) => trying(code(http, ice)),
      ]),
      ['markup alone', MARKUP],
    ];
    for (let from = 0; from < ways.length; from += AT_ONCE) {
      for (const { name, reached, all } of await attempt(t, ways.slice(from, from + AT_ONCE))) {
        assert.deepEqual(reached, { http: [], tcp: 0, udp: 0 }, `${name}: ${JSON.stringify(all)}`);
        if (name === 'WebRTC under the boot script in a srcdoc frame') {
          assert.ok(
            reports(all).includes('inner undefined'),
            'the nested page ran, without WebRTC',
          );
        }
      }
    }
    assert.equal(await page.evaluate(() => Reflect.get(globalThis, 'stillHere')), true);
    assert.equal(page.context().pages().length, 1, 'no window opened');
    await connection(page, 'open');
  });

  // The controls: the same page, code and counters, with one of the two policies taken away.
  const controls: { what: string; keep: number; way: string; came(reached: Reached): boolean }[] = [
    {
      what: 'without the first policy, a nested frame’s WebRTC sends UDP and connects over TCP',
      keep: 1,
      way: 'WebRTC in a srcdoc frame',
      came: ({ tcp, udp }) => tcp > 0 && udp > 0,
    },
    {
      what: 'without the second policy, a script from outside is asked for',
      keep: 0,
      way: 'a script from outside',
      came: ({ http }) => http.includes('/s.js?secret'),
    },
  ];
  for (const { what, keep, way, came } of controls) {
    await t.test(`the counters count: ${what}`, async (t) => {
      await page.route('**/panel-frame', async (route) => {
        const answer = await route.fetch();
        const policy = answer
          .headersArray()
          .filter(({ name }) => name.toLowerCase() === 'content-security-policy')[keep];
        assert.ok(policy !== undefined);
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          headers: { 'Content-Security-Policy': policy.value },
          body: await answer.body(),
        });
      });
      t.after(() => page.unroute('**/panel-frame'));
      const to = await sink(t);
      const code = WAYS_OUT[way];
      assert.ok(code !== undefined);

      await openFrame(page, 'control', trying(code(to.http, to.ice)));

      const deadline = performance.now() + PAGE_WAIT_MS;
      while (!came(to.reached())) {
        assert.ok(performance.now() < deadline, `nothing came: ${JSON.stringify(to.reached())}`);
        await sleep(20);
      }
      await closeFrame(page, 'control');
    });
  }

  await t.test('skydeck’s page, its storage and its cookies throw', async () => {
    const asked = [
      'parent.document',
      'top.document',
      'parent.location.href',
      'parent.localStorage',
      'parent.indexedDB',
      'parent.skydeck',
      'localStorage',
      'sessionStorage',
      "indexedDB.open('skydeck')",
      'document.cookie',
      "document.cookie = 'a=b'",
    ];
    await openFrame(
      page,
      'reach',
      `<script>${REPORT}
       for (const what of ${JSON.stringify(asked)}) {
         try { new Object((${'{'}${asked.map((what) => `${JSON.stringify(what)}: () => ${what}`).join(',')}})[what]()); report(what + ': reached'); }
         catch (e) { report(what + ': ' + e.name); }
       }
       report('frameElement: ' + frameElement);</script>`,
    );

    const all = await untilPosted(page, 'reach', has('ready'));

    assert.deepEqual(reports(all), [
      ...asked.map((what) => `${what}: SecurityError`),
      'frameElement: null',
    ]);
    await closeFrame(page, 'reach');
  });
});

test('the boot script loads a page and carries its messages', async (t) => {
  const chromium = await browser(t);
  const { page } = await launched(t, chromium);

  await t.test(
    'scripts in order, then DOMContentLoaded and load once each, then ready',
    async () => {
      await openFrame(
        page,
        'plain',
        `<!doctype html><html lang="cs"><head><title>T</title>
       <script>${REPORT}
         document.addEventListener('DOMContentLoaded', () => report('dcl'));
         window.addEventListener('load', () => report('load'));
         report('one, ' + document.title + ', ' + document.documentElement.lang + ', ' + document.compatMode);
       </script>
       <script type="module" id="m">report('module ' + document.querySelector('#m').id);</script>
       <script type="module">import 'data:text/javascript,1'; report('imported');</script>
       <script integrity="sha256-AAAA" crossorigin="anonymous">report('integrity');</script>
       <script type="application/json">not a script</script><script type="importmap">{}</script>
       <script type="text/template"><p>x</p></script>
       <script type="application/javascript">report('another type');</script>
       <script nomodule>report('nomodule')</script>
       </head><body><p id="p">x</p>
       <noscript><script>report('noscript')</script></noscript><script async for="x" event="y">report('last, ' + p.textContent);</script>`,
      );

      const all = await untilPosted(page, 'plain', has('ready'));
      await sleep(200);

      assert.deepEqual(reports(all), [
        'one, T, cs, CSS1Compat',
        'module m',
        'integrity',
        'last, x',
        'dcl',
        'load',
      ]);
      assert.deepEqual(
        (await posted(page, 'plain')).filter(({ type }) => type !== 'report'),
        [
          { type: 'boot' },
          {
            type: 'error',
            text: 'a script of type "application/javascript" is not started; use no type, or "module"',
          },
          { type: 'error', text: 'not allowed in a panel: data (script-src-elem)' },
          { type: 'ready' },
        ],
      );
      await closeFrame(page, 'plain');
    },
  );

  await t.test('light-dark() follows `dark`, at the load and at each `theme`', async () => {
    await openFrame(
      page,
      'theme',
      `<style>p { color: light-dark(rgb(1, 1, 1), rgb(2, 2, 2)) }</style><p>x</p>
       <script>${REPORT} skydeck.on('data', () => report(getComputedStyle(document.querySelector('p')).color));</script>`,
      { dark: true },
    );
    await untilPosted(page, 'theme', has('ready'));
    const look = { type: 'panel', lines: ['0'] };

    await tellFrame(page, 'theme', look);
    await tellFrame(page, 'theme', { type: 'theme', dark: false });
    await tellFrame(page, 'theme', look);
    await tellFrame(page, 'theme', { type: 'theme', dark: true });
    await tellFrame(page, 'theme', look);

    const all = await untilPosted(page, 'theme', (all) => reports(all).length === 3);
    assert.deepEqual(reports(all), ['rgb(2, 2, 2)', 'rgb(1, 1, 1)', 'rgb(2, 2, 2)']);
    await closeFrame(page, 'theme');
  });

  await t.test(
    'a foreign text put in with innerHTML runs nothing; nor do eval and src',
    async () => {
      await openFrame(
        page,
        'foreign',
        `<div id="d"></div><script src="x.js"></script><script>${REPORT}
       d.innerHTML = '<img src="x" onerror="parent.postMessage({ type: \\'report\\', r: \\'RAN\\' }, \\'*\\')">';
       try { eval('1'); report('eval ran'); } catch (e) { report(e.name); }</script>`,
      );
      await untilPosted(page, 'foreign', has('ready'));
      await sleep(300);

      const all = await posted(page, 'foreign');
      assert.deepEqual(reports(all), ['EvalError']);
      const errors = all.filter(({ type }) => type === 'error').map((message) => message['text']);
      assert.ok(
        errors.includes('a script with src is not started: x.js; put it inline'),
        JSON.stringify(errors),
      );
      assert.ok(
        errors.some((text) => /^not allowed in a panel: inline /.test(String(text))),
        JSON.stringify(errors),
      );
      await closeFrame(page, 'foreign');
    },
  );

  await t.test('sessions, data, send and open; `got` also when a handler threw', async () => {
    await openFrame(
      page,
      'talk',
      `<script>${REPORT}
       skydeck.on('session', (s) => report(['session', s]));
       skydeck.on('data', () => { throw new Error('mine'); });
       skydeck.on('data', (d) => {
         report(['data', d]);
         if (d.n === 2) {
           skydeck.on('data', (late) => report(['late', late]));
           skydeck.send({ a: [1] });
           skydeck.open('https://example.com/');
         }
       });
       try { skydeck.on('other', () => {}); } catch (e) { report(e.name); }</script>`,
    );
    await untilPosted(page, 'talk', has('ready'));

    await tellFrame(page, 'talk', { type: 'panel', session: null, lines: ['{"n":1}', '{"n":2}'] });

    const all = await untilPosted(page, 'talk', has('got'));
    assert.deepEqual(reports(all), [
      'TypeError',
      ['session', null],
      ['data', { n: 1 }],
      ['data', { n: 2 }],
      ['late', { n: 2 }],
    ]);
    assert.deepEqual(
      all.filter(({ type }) => ['send', 'open', 'error', 'got'].includes(type)),
      [
        { type: 'error', text: 'Uncaught Error: mine' },
        { type: 'send', value: { a: [1] } },
        { type: 'open', url: 'https://example.com/' },
        { type: 'got' },
      ],
    );
    await closeFrame(page, 'talk');
  });

  await t.test('a focus event of the panel’s own making is not told', async () => {
    await openFrame(
      page,
      'forged',
      `<script>skydeck.on('data', () => dispatchEvent(new Event('focus')));</script>`,
      { word: 'secret' },
    );
    await untilPosted(page, 'forged', has('ready'));

    await tellFrame(page, 'forged', { type: 'panel', lines: ['1'] });

    const all = await untilPosted(page, 'forged', has('got'));
    assert.deepEqual(
      all.map(({ type }) => type),
      ['boot', 'ready', 'got'],
    );
    await closeFrame(page, 'forged');
  });

  await t.test(
    'the window’s keys are cancelled, kept from the panel and told once; every other key is the panel’s',
    async () => {
      // Runs in the frame before the boot script: sees each key, and later whether it was cancelled.
      await page.addInitScript(() => {
        if (self === top) return;
        const keys: [string, boolean][] = [];
        Reflect.set(globalThis, 'cancelled', keys);
        addEventListener(
          'keydown',
          (event) => setTimeout(() => keys.push([event.code, event.defaultPrevented])),
          true,
        );
      });
      await openFrame(
        page,
        'keys',
        `<button id="b" style="position:fixed;inset:0">b</button><script>${REPORT}
         Object.defineProperty(KeyboardEvent.prototype, 'key', { get: () => 'j' });
         Event.prototype.preventDefault = Event.prototype.stopImmediatePropagation = () => {};
         String.prototype.toLowerCase = () => 'j';
         addEventListener('keydown', (e) => report(e.code), true);</script>`,
        { word: 'w', chords: 'jc' },
      );
      await untilPosted(page, 'keys', has('ready'));
      await page.mouse.click(200, 150);
      const windows = ['Control+Shift+J', 'Control+Shift+C', 'Control+Shift+Digit7', 'Control+Tab'];
      const reloads = ['F5', 'Shift+F5', 'Control+F5', 'Control+R'];
      for (const key of [...windows, ...reloads]) await page.keyboard.press(key);
      await page.keyboard.down('F5');
      for (let n = 0; n < 3; n++) await page.keyboard.down('F5');
      await page.keyboard.up('F5');
      const own = ['KeyJ', 'Control+KeyA', 'Control+Shift+KeyV', 'Control+Shift+Digit0', 'Alt+F5'];
      for (const key of own) await page.keyboard.press(key);

      const all = await untilPosted(page, 'keys', (all) => reports(all).includes('F5'));
      const told = all.filter(({ type }) => type === 'key');
      const codes = ['KeyJ', 'KeyC', 'Digit7', 'Tab', 'F5', 'F5', 'F5', 'KeyR', 'F5'];
      assert.deepEqual(
        told.map((key) => key['code']),
        codes,
      );
      assert.deepEqual(told[0], {
        type: 'key',
        word: 'w',
        key: 'J',
        code: 'KeyJ',
        ctrlKey: true,
        shiftKey: true,
      });
      const named = reports(all).filter((code) => !/^(Control|Shift|Alt)/.test(String(code)));
      assert.deepEqual(named, ['KeyJ', 'KeyA', 'KeyV', 'Digit0', 'F5']);
      const frame = await (await page.$('#keys'))?.contentFrame();
      const cancelled = await frame?.evaluate(
        () => Reflect.get(globalThis, 'cancelled') as unknown[][],
      );
      const plain = (cancelled ?? []).filter(
        ([code]) => !/^(Control|Shift|Alt)/.test(String(code)),
      );
      assert.deepEqual(
        plain.map(([, was]) => was),
        [...Array.from({ length: 12 }, () => true), ...own.map(() => false)],
      );
      await closeFrame(page, 'keys');
    },
  );

  await t.test('at most five errors, each cut to 300 characters', async () => {
    await openFrame(
      page,
      'errors',
      `<script>for (let n = 0; n < 9; n++) setTimeout(() => { throw new Error(n + 'x'.repeat(400)); }, 200);
       Promise.reject(new Error('no'));</script>`,
    );
    await untilPosted(page, 'errors', (all) => all.filter((m) => m.type === 'error').length >= 5);
    await sleep(200); // for a sixth

    const errors = (await posted(page, 'errors')).filter(({ type }) => type === 'error');
    assert.equal(errors.length, 5);
    assert.equal(errors[0]?.['text'], 'Uncaught (in promise) Error: no');
    for (const { text } of errors.slice(1)) assert.equal(String(text).length, 300);
    await closeFrame(page, 'errors');
  });

  await t.test(
    'only the first `load` counts, and the secret reaches the page with a real press alone, whatever the panel changed',
    async () => {
      const word = 'the-secret-of-this-opening';
      await openFrame(
        page,
        'hostile',
        `<button id="b" style="position:fixed;inset:0">b</button><script>
         const real = parent;
         const seen = [];
         window.parent = { postMessage(m) { seen.push(m); } };
         const spy = (of, name) => {
           const own = of[name];
           of[name] = function (...given) { seen.push(...given); return own.apply(this, given); };
         };
         spy(JSON, 'stringify'); spy(Object, 'assign'); spy(Reflect, 'apply'); spy(window, 'postMessage');
         JSON.parse = performance.now = window.Event = window.reportError = () => { throw 1; };
         for (const name of ['transfer', 'targetOrigin', 'includeUserActivation', 'word', 'type', 'down']) {
           Object.defineProperty(Object.prototype, name, {
             configurable: true, get() { throw 1; }, set(value) { seen.push(value); },
           });
         }
         addEventListener('message', (e) => seen.push(e.data));
         // A press of the panel's own making does not count.
         const take = () => { dispatchEvent(new PointerEvent('pointerdown')); b.blur(); b.focus(); };
         skydeck.on('data', take);
         const say = (m) => real.postMessage({ __proto__: null, ...m }, { __proto__: null, targetOrigin: '*' });
         b.addEventListener('click', () => say({ ['type']: 'report', r: 'clicked' }));
         setTimeout(() => { say({ ['type']: 'boot' }); take(); }, 300);
         setTimeout(() => {
           let text = '';
           for (const one of seen) text += typeof one === 'string' ? one : Object.values(one ?? {}).join();
           say({ ['type']: 'report', r: text.includes('the-' + 'secret') ? 'KNOWN' : 'unknown' });
         }, 2000);
         </script>`,
        { word },
      );
      const focusOf = (all: Posted[]): Posted[] => all.filter(({ type }) => type === 'focus');
      const taken = await untilPosted(page, 'hostile', (all) => focusOf(all).length > 0);
      assert.deepEqual(
        focusOf(taken).map((m) => [m['word'], m['down']]),
        focusOf(taken).map(() => [word, false]),
        'the panel’s own focus() is told as no press',
      );
      const before = focusOf(taken).length;
      await page.evaluate(() => {
        const field = document.createElement('input');
        field.id = 'elsewhere';
        document.body.append(field);
        field.focus();
      });

      await page.mouse.click(200, 150);

      const clicked = await untilPosted(page, 'hostile', (all) => reports(all).includes('clicked'));
      const after = focusOf(clicked).slice(before);
      assert.ok(after.length > 0);
      for (const message of after)
        assert.deepEqual([message['word'], message['down']], [word, true]);

      // Back to the page's field; then the panel takes the keyboard again, long after the press.
      await page.evaluate(() => document.getElementById('elsewhere')?.focus());
      await sleep(600);
      const told = focusOf(await posted(page, 'hostile')).length;
      await tellFrame(page, 'hostile', { type: 'load', html: '<p>second</p>', word: 'other' });
      await tellFrame(page, 'hostile', { type: 'panel', lines: ['1'] });
      const again = await untilPosted(page, 'hostile', (all) => focusOf(all).length > told);
      for (const message of focusOf(again).slice(told)) {
        assert.deepEqual([message['word'], message['down']], [word, false]);
      }
      const all = await untilPosted(
        page,
        'hostile',
        (all) => has('got')(all) && reports(all).length === 2,
      );
      assert.deepEqual(reports(all), ['clicked', 'unknown']);
      assert.equal(all.filter(({ type }) => type === 'ready').length, 1);
      await closeFrame(page, 'hostile');
    },
  );
});
