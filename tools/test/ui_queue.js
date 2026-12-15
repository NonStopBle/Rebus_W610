// The page's fetch queue: 30 requests at once must never be more than 2 on the wire at the same time. usage: node ui_queue.js
const path = require('path'), http = require('http'), assert = require('assert');
const { JSDOM } = require(path.join(__dirname, '../build/ui/node_modules/jsdom'));
let cur = 0, max = 0, total = 0;
const srv = http.createServer((q, r) => {
  if (q.url == '/') return r.end('<script>' + require('fs').readFileSync(path.join(__dirname, '../../src/webui/w610.js'), 'utf8').split('\n').slice(0, 15).join('\n') + '</script>');
  cur++; total++; max = Math.max(max, cur); setTimeout(() => { cur--; r.end('x'.repeat(5000)); }, 30);
}).listen(8793, async () => {
  try {
    const dom = await JSDOM.fromURL('http://127.0.0.1:8793/', { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, 'http://127.0.0.1:8793'), o); } });
    const w = dom.window, res = await Promise.all(Array.from({ length: 30 }, (_, i) => w.fetch('/EN/vals.html?' + i).then(r => r.text())));
    assert.strictEqual(res.length, 30); assert(res.every(t => t.length == 5000)); assert.strictEqual(total, 30);
    assert(max <= 2 && max >= 1, 'max in flight ' + max); console.log('ui_queue OK, max in flight', max);
  } catch (e) { console.error(e); process.exitCode = 1; } finally { srv.close(); }
});
