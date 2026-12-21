// The page's job image builder/parser (jimgBuild, jimgParse in src/webui/w610.js): round trip, and the image file that tests/test_bin.c loads with the C engine.
// usage: node jimg.js [out.bin]
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../../src/webui/w610.js'), 'utf8');
const grab = n => { const a = src.indexOf('function ' + n + '('); let d = 0, i = src.indexOf('{', a); for (let k = i; ; k++) { if (src[k] == '{') d++; if (src[k] == '}' && !--d) return src.slice(a, k + 1); } };
global.window = {};
const L = new Function('window', 'var JOBS_MAX=900,JIMG_MAX=4096;' + ['mbCrc', 'packJobsBinary', 'unpackJobsBinary', 'jimgBuild', 'jimgParse'].map(grab).join('\n') + 'return {jimgBuild,jimgParse}')(global.window);
const jobs = [
  { uid: 13, fc: 3, addr: 3203, qty: 4, type: 7, interval: 1000 }, { uid: 13, fc: 3, addr: 3059, qty: 2, type: 9, interval: 1000 },
  { uid: 14, fc: 4, addr: 10, qty: 2, type: 9, interval: 2000 }, { uid: 9, fc: 6, addr: 5, qty: 1, type: 5, interval: 1000, val: '1234' },
  { uid: 20, fc: 3, addr: 3203, qty: 4, type: 7, interval: 1000, src: 0 }, { uid: 20, fc: 3, addr: 3059, qty: 2, type: 9, interval: 1000, src: 1 },
  { uid: 21, fc: 4, addr: 10, qty: 2, type: 9, interval: 500, src: 2 },
];
const o = { ms: 1000, single: true, tr: false, gw: false, blk: true, dbg: false };
const r = L.jimgBuild(jobs, o), p = L.jimgParse(r.img);
assert(p && p.ms == 1000 && p.single && p.blk && !p.tr && !p.dbg);
assert.strictEqual(r.n, 7);
const k = j => [j.uid, j.fc, j.addr, j.qty, j.type, j.interval, j.val, j.src == null ? '' : j.src].join();
// the board's order: reads by (slave, interval), then followers, then writes; the writes moved to the end
assert.deepStrictEqual(p.jobs.map(k), [0, 1, 2, 4, 5, 6, 3].map(i => k(jobs[i])).map((s, n) => s));
p.jobs.forEach((j, i) => assert.strictEqual(j.id, i));
assert.strictEqual(r.order[3], 6);
// damaged: every flipped byte and every cut is refused
for (let i = 0; i < r.img.length; i++) { const c = Uint8Array.from(r.img); c[i] ^= 1; assert.strictEqual(L.jimgParse(c), null, 'byte ' + i); }
for (let c = 0; c < r.img.length; c++) assert.strictEqual(L.jimgParse(r.img.subarray(0, c)), null);
assert.throws(() => L.jimgBuild([{ uid: 1, fc: 3, addr: 0, qty: 1, type: 5, interval: 100, src: 3 }], o));
assert.strictEqual(L.jimgParse(new Uint8Array(4096).fill(255)), null);
// size: 900 reads of 14 slaves do not fit 4096 bytes, a Rebus-like config does
const big = []; for (let u = 1; u <= 40; u++) for (let a = 0; a < 14; a++) big.push({ uid: u, fc: 3, addr: a * 2, qty: 2, type: 9, interval: 1000 });
assert.throws(() => L.jimgBuild(big, o), /bytes/);
if (process.argv[2]) fs.writeFileSync(process.argv[2], r.img);
console.log('jimg ok:', r.img.length, 'bytes,', r.n, 'jobs');
