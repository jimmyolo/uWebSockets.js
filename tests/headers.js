/* req.getHeaders() returns in one call the same strings forEach hands its callback one header at a
 * time: [key0, value0, key1, value1, ...], keys lowercased, values decoded as utf-8. Raw sockets, so
 * the test owns the bytes on the wire: duplicates, an empty value, non-ASCII bytes. */
const uWS = require('../dist/index.js');
const net = require('net');

const port = 9004;
let failures = 0;

function check(what, actual, expected) {
    if (actual !== expected) {
        failures++;
        console.error(`Test failed: ${what}\n  expected ${expected}\n  actual   ${actual}`);
    } else {
        console.log(`Test passed: ${what}`);
    }
}

const many = [];
for (let i = 0; i < 60; i++) {
    many.push([`X-Many-${String(i).padStart(2, '0')}`, `value ${i}`]);
}

/* the lines after the request line, and the flat array they must come back as */
const CASES = {
    'bare': {
        send: [['Host', 'x']],
        expect: ['host', 'x']
    },
    'duplicates': {
        send: [['Host', 'x'], ['X-Dup', 'a'], ['X-Other', 'o'], ['X-Dup', 'b']],
        expect: ['host', 'x', 'x-dup', 'a', 'x-other', 'o', 'x-dup', 'b']
    },
    'empty value': {
        send: [['Host', 'x'], ['X-Empty', ''], ['X-After', 'z']],
        expect: ['host', 'x', 'x-empty', '', 'x-after', 'z']
    },
    'utf-8 value': {
        send: [['Host', 'x'], ['X-Utf8', 'a caf\u{e9} \u{4e2d}\u{6587} \u{1f600} z']],
        expect: ['host', 'x', 'x-utf8', 'a caf\u{e9} \u{4e2d}\u{6587} \u{1f600} z']
    },
    /* The parser trims bytes below 33 off both ends of a value with a signed char compare, so it also
     * strips non-ASCII bytes there (HttpParser.h). Only equality with forEach is checked */
    'utf-8 at the edges': {
        send: [['Host', 'x'], ['X-Utf8', '\u{e9}a caf\u{e9} \u{4e2d}\u{6587} \u{1f600} z\u{1f600}']],
        expect: null
    },
    'many': {
        send: [['Host', 'x'], ...many],
        expect: ['host', 'x', ...many.flatMap(([k, v]) => [k.toLowerCase(), v])]
    }
};

const seen = {};

const app = uWS.App().get('/h/:name', (res, req) => {
    const name = decodeURIComponent(req.getParameter(0));
    const fromForEach = [];
    req.forEach((k, v) => fromForEach.push(k, v));
    seen[name] = { headers: req.getHeaders(), fromForEach };
    res.end('ok');
});

/* one connection per request, the whole head in one write */
function rawGet(name, lines) {
    return new Promise((resolve, reject) => {
        const head = `GET /h/${encodeURIComponent(name)} HTTP/1.1\r\n` + lines.map(([k, v]) => `${k}:${v === '' ? '' : ' ' + v}\r\n`).join('') + '\r\n';
        const socket = net.connect(port, '127.0.0.1', () => socket.write(Buffer.from(head, 'utf8')));
        const chunks = [];
        socket.on('data', (c) => {
            chunks.push(c);
            if (Buffer.concat(chunks).includes('\r\n\r\nok')) {
                socket.destroy();
            }
        });
        socket.on('error', reject);
        socket.on('close', () => resolve(Buffer.concat(chunks).toString()));
    });
}

app.listen('127.0.0.1', port, async (token) => {
    if (!token) {
        console.error('Failed to listen on port ' + port);
        process.exit(1);
    }

    for (const [name, { send, expect }] of Object.entries(CASES)) {
        const response = await rawGet(name, send);
        const got = seen[name];
        if (!got) {
            failures++;
            console.error(`Test failed: ${name}, handler never ran, server answered ${JSON.stringify(response.split('\r\n')[0])}`);
            continue;
        }
        check(`${name}, an array`, Array.isArray(got.headers), true);
        if (expect) {
            check(`${name}, the expected headers`, JSON.stringify(got.headers), JSON.stringify(expect));
        }
        check(`${name}, the same as forEach`, JSON.stringify(got.headers), JSON.stringify(got.fromForEach));
    }

    if (failures) {
        console.error(`\n${failures} getHeaders test(s) failed`);
        process.exit(1);
    }
    console.log('\nAll getHeaders tests passed');
    process.exit(0);
});
