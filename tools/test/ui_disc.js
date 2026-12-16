// jsdom check of the Discovery page against tools/test/fake_board.js (D lines of vals.html).  usage: node ui_disc.js
const path = require('path'), { spawn } = require('child_process');
const { JSDOM } = require(path.join(__dirname, '../build/ui/node_modules/jsdom'));
const assert = require('assert'), port = 8792, base = 'http://127.0.0.1:' + port;
const fb = spawn('node', [path.join(__dirname, 'fake_board.js'), port], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  try {
    await sleep(500);
    const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); } });
    const w = dom.window; await sleep(1500);
    const $ = i => w.document.getElementById(i);
    assert($('discovery') && $('disc_tbody'), 'Discovery section exists');
    assert([...w.document.querySelectorAll('.nav-item')].some(n => /Discovery Devices/.test(n.textContent)), 'nav item');
    const o = w.valsParse('M,9ca525d480d1\nV,7.03T.07\nD,3,USR-A|9ca525d48099|7.03T.07|0|0|80|192.168.2.55\nD,70,bad\nJ,1,1,6,1,0000c03f\n');
    assert.strictEqual(o.peers.length, 1); assert.strictEqual(o.peers[0].ip, '192.168.2.55'); assert.strictEqual(o.peers[0].mac, '9C:A5:25:D4:80:99');
    w.showSection('discovery'); await sleep(800); assert(w._lzok === 1, 'second script loaded on first use'); await w._discRefresh(); await sleep(800);
    const rows = [...$('disc_tbody').querySelectorAll('tr')];
    console.log(rows.map(r => r.textContent.replace(/\s+/g, ' ')).join(' | '));
    assert(rows.length >= 2 && /THIS DEVICE/.test(rows[0].textContent) && /192\.168\.2\.55/.test(rows[1].textContent), 'own row and the peer');
    let opened = ''; w.open = u => opened = u; w._discShowAuth(o.peers[0]); assert.strictEqual(opened, 'http://192.168.2.55/');
    w.showSection('device');
    console.log('ui_disc OK');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { fb.kill(); }
})();
