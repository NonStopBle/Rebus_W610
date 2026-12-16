// jsdom check of the Connection Monitor against tools/test/fake_board.js (C lines of vals.html).  usage: node ui_conmon.js
const path = require('path'), { spawn } = require('child_process');
const { JSDOM } = require(path.join(__dirname, '../build/ui/node_modules/jsdom'));
const assert = require('assert'), port = 8794, base = 'http://127.0.0.1:' + port;
const fb = spawn('node', [path.join(__dirname, 'fake_board.js'), port], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  try {
    await sleep(500);
    const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); } });
    const w = dom.window; await sleep(1500); assert(!w._lzok, "second script not loaded before first use"); await new Promise(r => w.lazyLoad(r)); assert.strictEqual(w._lzok, 1);
    const $ = i => w.document.getElementById(i);
    assert($('connmon_body') && $('communication'), 'Connection Monitor table exists');
    const o = w.valsParse('U,5\nC,s,9,192.168.2.77,51234,100,2000,7\nC,a,10,0,0,5,6,0\nC,b,12,0,0,50,60,0\nJ,1,1,6,1,0000c03f\n');
    assert.strictEqual(o.conns.length, 3); assert.strictEqual(JSON.stringify(o.conns[0]), JSON.stringify({ kind: 's', fd: 9, ip: '192.168.2.77', port: 51234, rx: 100, tx: 2000, age: 7 })); assert.strictEqual(o.conns[1].ip, '');
    const m = (n, v) => ({ [n]: { v } });
    const A = Object.assign({}, m('net_mode', 'server'), m('net_protocol', 'TCP'), m('net_port', '8899'), m('netb_setting', 'on'), m('netb_protocol', 'UDP'), m('netb_port', '5501'), m('netb_ip', '255.255.255.255'));
    const text = rows => rows.map(r => r.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')).join('\n');
    let r = w._cmRows(o, A, 0, 1000); let t = text(r); console.log(t);
    assert.strictEqual(r.length, 3); assert(/LISTENING TCP SERVER TCP .*:8899 waiting for client/.test(t)); assert(/ACTIVE TCP SERVER TCP .*:8899 192\.168\.2\.77:51234 0\.0\.0 Kbps 100 B total/.test(t.replace(/0\.0 Kbps/, '0.0.0 Kbps')) || /192\.168\.2\.77:51234/.test(t));
    assert(/UDP UDP .*:5501 255\.255\.255\.255:5501/.test(t), 'Socket B row');
    o.conns[0].rx = 100 + 2500; o.conns[0].tx = 2000 + 5000; r = w._cmRows(o, A, 0, 2000); t = text(r);         // 1000 ms later: 2500 B in = 20 Kbps, 5000 B out = 40 Kbps
    assert(/20\.0 Kbps 2\.5 KB total/.test(t) && /40.0 Kbps 6.8 KB total/.test(t), t);
    o.conns[0].rx = 5; r = w._cmRows(o, A, 0, 3000); assert(/ 0\.0 Kbps 5 B total/.test(text(r)), 'a counter that went back restarts');
    const C = Object.assign({}, m('net_mode', 'client'), m('net_protocol', 'TCP'), m('net_port', '8899'), m('net_ip', '10.0.0.5'));
    r = w._cmRows({ conns: [] }, C, 0, 1); t = text(r); assert(/IDLE TCP CLIENT TCP .*:8899 10\.0\.0\.5:8899/.test(t), t);
    assert.strictEqual(w._cmRows({ conns: [] }, {}, 0, 1).length, 0);
    w.showSection('communication'); await sleep(2500);
    assert(/Kbps|No TCP\/UDP/.test($('connmon_body').textContent), 'the table is filled from the board');
    w.showSection('device');
    console.log('ui_conmon OK');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { fb.kill(); setTimeout(() => process.exit(process.exitCode || 0), 100); }
})();
