// The one document of a panel's frame (S2 8.2.1, 15.6): skydeck's boot script, inline, and nothing
// of any panel, with headers of its own. The panel's page never goes over HTTP: skydeck's page gets
// it over its proven connection and hands it to the frame.
import { createHash } from 'node:crypto';

export interface PanelFrame {
  body: Uint8Array;
  headers: Record<string, string | string[]>;
}

/** What would end the inline script early, or make the parser read other bytes than were hashed. */
const NOT_INLINE = /<\/script|<!--|[\r\0]/i;

/**
 * Two policies, and a browser asks both. The first allows the boot script by its hash and what that
 * script starts: a document nested in the panel inherits it and can run the boot script only, which
 * takes WebRTC away first (blocking frames does not do: no policy is asked for a `srcdoc` frame).
 * Alone it would let a script from anywhere be loaded; the second allows only inline and `blob:`
 * scripts.
 */
function policies(hash: string): string[] {
  return [
    "sandbox allow-scripts; default-src 'none'; " +
      `script-src 'sha256-${hash}' 'strict-dynamic'; style-src 'unsafe-inline'; ` +
      "img-src data:; font-src data:; frame-src 'none'; base-uri 'none'; form-action 'none'; " +
      "frame-ancestors 'self'",
    "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; " +
      'img-src data:; font-src data:',
  ];
}

/**
 * The frame's document and headers around `script`, the bytes of web/panel-frame.js. Throws an
 * Error that says what is wrong when they cannot stand inline as they are. No `X-Frame-Options`:
 * its DENY would keep skydeck's own page out; `frame-ancestors` says who may show it.
 */
export function panelFrame(script: Uint8Array): PanelFrame {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(script);
  } catch {
    throw new Error('it is not UTF-8');
  }
  if (NOT_INLINE.test(text)) {
    throw new Error('it holds </script, <!--, a carriage return or a NUL');
  }
  const hash = createHash('sha256').update(script).digest('base64');
  return {
    body: Buffer.concat([
      Buffer.from('<!doctype html><meta charset="utf-8"><script>'),
      script,
      Buffer.from('</script>'),
    ]),
    headers: {
      'Content-Security-Policy': policies(hash),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  };
}
