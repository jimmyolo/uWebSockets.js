/* Messages retained past the callback. UWS_OWNED_MESSAGES unset: every one is detached after
 * return. Set to T: those longer than T keep their bytes after later messages reused the
 * receive, fragment and inflation buffers; the rest are detached. */
const uWS = require('../dist/index.js');
const WebSocket = require('ws');

const env = process.env.UWS_OWNED_MESSAGES;
const T = env === undefined ? Infinity : Number(env);
const port = 9017;
const COUNT = 24;
/* below and above any small T, inside one recv, and across several */
const SIZES = [1, 100, 2000, 70000];
let failures = 0, checks = 0;

function fill(n, seed) {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (seed * 31 + i * 7 + (i >> 8)) & 0xff;
  return b;
}
const want = (k) => fill(SIZES[k % SIZES.length], k + 1);

const routes = {
  plain: { compression: uWS.DISABLED, deflate: false, frag: false },
  fragmented: { compression: uWS.DISABLED, deflate: false, frag: true },
  dedicated: { compression: uWS.DEDICATED_COMPRESSOR | uWS.DEDICATED_DECOMPRESSOR, deflate: true, frag: false },
  shared: { compression: uWS.SHARED_COMPRESSOR | uWS.SHARED_DECOMPRESSOR, deflate: true, frag: false },
  dedicatedFragmented: { compression: uWS.DEDICATED_COMPRESSOR | uWS.DEDICATED_DECOMPRESSOR, deflate: true, frag: true },
};

for (const [name, r] of Object.entries(routes)) {
  if (r.compression === undefined) { console.error('FAIL ' + name + ': compression constant is undefined'); process.exit(1); }
}

const app = uWS.App();
for (const [name, r] of Object.entries(routes)) {
  const kept = [];
  app.ws('/' + name, {
    compression: r.compression,
    maxPayloadLength: 1 << 20,
    message: (ws, ab) => {
      kept.push(ab);
      ws.send(ab, true, r.deflate);
      if (kept.length > COUNT) console.error('EXTRA ' + name + ' #' + (kept.length - 1) + ' len ' + ab.byteLength);
      if (kept.length !== COUNT) return;
      /* every message has arrived, so every earlier buffer it pointed into has been reused. The
       * check waits for this callback to return, when the last one is detached too */
      setImmediate(() => kept.forEach((m, k) => {
        const len = SIZES[k % SIZES.length];
        const owned = len > T;
        checks++;
        const ok = owned
          ? !m.detached && Buffer.from(m).equals(want(k))
          : m.detached && m.byteLength === 0;
        if (!ok) {
          failures++;
          console.error('FAIL ' + name + ' #' + k + ' len ' + len + ' owned=' + owned + ' detached=' + m.detached + ' byteLength=' + m.byteLength);
        }
      }));
      console.log('checked ' + name + ': ' + COUNT + ' retained messages');
    },
  });
}

function run(name) {
  const r = routes[name];
  return new Promise((resolve) => {
    const c = new WebSocket('ws://127.0.0.1:' + port + '/' + name, { perMessageDeflate: r.deflate ? { threshold: 0 } : false });
    let echoed = 0;
    c.on('open', () => {
      /* a declined offer would silently turn a deflate route into the plain one */
      checks++;
      if (r.deflate !== /permessage-deflate/.test(c.extensions)) {
        failures++;
        console.error('FAIL ' + name + ' negotiated "' + c.extensions + '"');
      }
      for (let k = 0; k < COUNT; k++) {
        const b = want(k);
        if (r.frag) {
          const h = b.length >> 1;
          c.send(b.subarray(0, h), { binary: true, fin: false, compress: r.deflate });
          c.send(b.subarray(h), { binary: true, fin: true, compress: r.deflate });
        } else {
          c.send(b, { binary: true, compress: r.deflate });
        }
      }
    });
    c.on('message', (data) => {
      checks++;
      if (!Buffer.from(data).equals(want(echoed))) {
        failures++;
        console.error('FAIL echo ' + name + ' #' + echoed);
      }
      if (++echoed === COUNT) { c.close(); resolve(); }
    });
  });
}

app.listen('127.0.0.1', port, async (token) => {
  if (!token) { console.error('listen failed'); process.exit(1); }
  for (const name of Object.keys(routes)) await run(name);
  console.log('UWS_OWNED_MESSAGES=' + env + ': ' + (checks - failures) + '/' + checks + ' checks passed');
  process.exit(failures ? 1 : 0);
});
