/* Binary views from JS to C++ and out on the wire, compared byte for byte. A typed array of at
 * most 64 bytes lives on the V8 heap with no ArrayBuffer: NativeString copies its bytes out rather
 * than calling Buffer(), which would give it a new off-heap backing store on every send. */
const uWS = require('../dist/index.js');
const WebSocket = require('ws');

const port = 9003;
/* 32 KB in all, under the default maxBackpressure, so no send is dropped */
const BULK = 1000;
let failures = 0;

function check(what, actual, expected) {
    if (actual !== expected) {
        failures++;
        console.error(`Test failed: ${what}\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`);
    } else {
        console.log(`Test passed: ${what}`);
    }
}

/* A pattern, not zeros, so a wrong offset or length shows. Indexed writes keep the array on-heap */
function pattern(view, seed) {
    for (let i = 0; i < view.length; i++) {
        view[i] = (seed + i * 7) & 0xff;
    }
    return view;
}

/* Each call builds fresh views: the server sends one set, the client compares against another */
function cases() {
    const list = [];
    for (const n of [0, 1, 63, 64, 65, 1000]) {
        list.push([`Buffer.alloc(${n})`, pattern(Buffer.alloc(n), n)]);
    }
    list.push(['Uint8Array(16)', pattern(new Uint8Array(16), 3)]);
    list.push(['Uint16Array(8)', pattern(new Uint16Array(8), 5)]);
    /* subarray() gives the parent an ArrayBuffer first, so this takes the off-heap path with an offset */
    list.push(['subarray at offset 3', pattern(Buffer.alloc(100), 9).subarray(3, 43)]);
    const ab = new ArrayBuffer(32);
    pattern(new Uint8Array(ab), 11);
    list.push(['DataView at offset 5', new DataView(ab, 5, 20)]);
    return list;
}

function hex(view) {
    return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('hex');
}

const app = uWS.App().ws('/*', {
    open: (ws) => {
        for (const [, view] of cases()) {
            ws.send(view, true);
        }

        /* publish reads the message through NativeString too */
        ws.subscribe('views');
        app.publish('views', pattern(Buffer.alloc(24), 13), true);

        /* Kept alive, so a backing store given to any of them would still count here */
        const kept = [];
        for (let i = 0; i < BULK; i++) {
            kept.push(pattern(Buffer.alloc(32), i));
        }
        const before = process.memoryUsage().arrayBuffers;
        for (const view of kept) {
            ws.send(view, true);
        }
        const grown = process.memoryUsage().arrayBuffers - before;
        check(`${BULK} on-heap sends allocate no backing store (arrayBuffers grew ${grown} B)`, grown < BULK * 32 / 4, true);

        ws.send('done', false);
    }
}).listen(port, (token) => {
    if (!token) {
        console.error('Test failed: could not listen on ' + port);
        process.exit(1);
    }

    const expected = cases().map(([name, view]) => [name, hex(view)]);
    expected.push(['publish Buffer.alloc(24)', hex(pattern(Buffer.alloc(24), 13))]);
    const received = [];

    const client = new WebSocket(`ws://localhost:${port}`);
    client.on('message', (data, isBinary) => {
        if (isBinary) {
            received.push(data.toString('hex'));
            return;
        }
        expected.forEach(([name, bytes], i) => check(`bytes, ${name}`, received[i], bytes));
        check('message count', received.length, expected.length + BULK);
        client.close();
    });
    client.on('close', () => {
        if (failures) {
            console.error(`\n${failures} view test(s) failed`);
            process.exit(1);
        }
        console.log('\nAll view tests passed');
        process.exit(0);
    });
    client.on('error', (error) => {
        console.error('Test failed: client error', error);
        process.exit(1);
    });
});
