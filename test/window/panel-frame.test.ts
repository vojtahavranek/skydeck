// The document of a panel's frame (S2 8.2.1, 15.6): its bytes, its two policies word for word, what
// keeps it from being made, and its answers over HTTP beside everybody else's. What the policies
// hold in a browser is test-page/panel-fence.test.ts's.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { httpHandler, loadAssets, securityHeaders } from '../../src/window/assets.ts';
import { panelFrame } from '../../src/window/panel-frame.ts';
import { testPlatform } from '../helpers/platform.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test('the document is the script inline, byte for byte, and the first policy names those bytes', () => {
  const script = bytes("(() => { const a = '✓'; })();\n");

  const { body, headers } = panelFrame(script);

  const inline = /<script>([^]*)<\/script>$/.exec(Buffer.from(body).toString('utf8'))?.[1];
  assert.deepEqual(bytes(inline ?? ''), script);
  const hash = createHash('sha256').update(script).digest('base64');
  assert.deepEqual(headers, {
    'Content-Security-Policy': [
      `sandbox allow-scripts; default-src 'none'; script-src 'sha256-${hash}' 'strict-dynamic'; ` +
        "style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
      "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; " +
        'img-src data:; font-src data:',
    ],
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
});

test('a script that cannot stand inline as it is, is refused', () => {
  for (const text of ['a </script> b', 'a </SCRIPT b', 'a <!-- b', 'a\r\nb', 'a\0b']) {
    assert.throws(() => panelFrame(bytes(text)), /it holds/, JSON.stringify(text));
  }
  assert.throws(() => panelFrame(Uint8Array.from([0x61, 0xff])), /it is not UTF-8/);
});

interface Answer {
  status: number | undefined;
  headers: IncomingMessage['headers'];
  /** Each `Content-Security-Policy` line of its own. */
  policies: string[];
  body: Buffer;
}

function ask(
  port: number,
  path: string,
  { method = 'GET', host = `127.0.0.1:${port}` } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method, agent: false, headers: { Host: host } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            policies: res.headersDistinct['content-security-policy'] ?? [],
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** The checkout's own files, served as the window's server serves them. */
async function served(t: TestContext): Promise<{ port: number; build: string; script: Buffer }> {
  const { platform } = testPlatform(t);
  const assets = loadAssets(platform.files, platform.appRoot);
  let bound = 0;
  const listener = await platform.net.listenHttp(
    { host: '127.0.0.1', port: 0 },
    { request: httpHandler(assets, () => bound) },
  );
  t.after(() => listener.close());
  bound = listener.port;
  const script = readFileSync(join(platform.appRoot, 'web/panel-frame.js'));
  return { port: bound, build: assets.build, script };
}

test('GET /panel-frame: the checkout’s script under two policies, never cached, no X-Frame-Options', async (t) => {
  const { port, script } = await served(t);

  for (const path of ['/panel-frame', '/panel-frame?x=1']) {
    const answer = await ask(port, path);

    assert.equal(answer.status, 200);
    assert.deepEqual(answer.policies, panelFrame(script).headers['Content-Security-Policy']);
    assert.deepEqual(answer.body, Buffer.from(panelFrame(script).body));
    assert.equal(answer.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(answer.headers['cache-control'], 'no-store');
    assert.equal(answer.headers['x-content-type-options'], 'nosniff');
    assert.equal(answer.headers['referrer-policy'], 'no-referrer');
    assert.equal(answer.headers['x-frame-options'], undefined);
  }
});

test('its refusals, and every other answer, carry the page’s headers', async (t) => {
  const { port, build } = await served(t);
  const page = Object.entries(securityHeaders(port));

  for (const [path, options, status] of [
    ['/panel-frame', { host: `localhost:${port}` }, 421],
    ['/panel-frame', { method: 'POST' }, 405],
    ['/panel-frame', { method: 'OPTIONS' }, 403],
    ['/panel-frame/', {}, 404],
    [`/assets/${build}/web/panel-frame.js`, {}, 404],
    ['/', {}, 200],
    [`/assets/${build}/web/app.js`, {}, 200],
  ] as const) {
    const answer = await ask(port, path, options);

    assert.equal(answer.status, status, path);
    for (const [name, value] of page) {
      assert.equal(answer.headers[name.toLowerCase()], value, `${path} ${name}`);
    }
  }
});
