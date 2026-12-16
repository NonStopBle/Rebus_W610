// jsdom check against the fake board (PC only): the "restart required" flag is dropped when the board's uptime shows it restarted, kept otherwise.  usage: node ui_restart.js
const path = require('path'), { spawn } = require('child_process');
const { JSDOM } = require(path.join(__dirname, '../build/ui/node_modules/jsdom'));
const assert = require('assert'), port = 8793, base = 'http://127.0.0.1:' + port;
const fb = spawn('node', [path.join(__dirname, 'fake_board.js'), port], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function page(flag) {
  const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.localStorage.setItem('usr_restart_pending', JSON.stringify(flag)); } });
  await sleep(1500); return dom.window;
}
(async () => {
  try {
    await sleep(500);
    let w = await page({ up: 5, t: Date.now() - 1000 });        // the board has run ~100 s, the flag says 5 s at 1 s ago: it restarted
    assert.strictEqual(w.localStorage.getItem('usr_restart_pending'), null, 'dropped after a restart');
    await fetch(base + '/_restart?0');
    w = await page({ up: 0, t: Date.now() - 1500 });            // the uptime grew like the clock: no restart
    assert(w.localStorage.getItem('usr_restart_pending'), 'kept when the uptime grew like the clock');
    // Live Apply switch: Blocked puts the flag b in the job text header, Allowed takes it out again
    w = await page({ up: 0, t: Date.now() });
    const st = async () => (await (await fetch(base + '/_state')).json()).ModbusPoll_Time;
    assert(w.document.getElementById('a_live'), 'Live Apply row exists');
    w.document.getElementById('a_live').value = 'BLOCKED'; await w.saveModbus(); assert(/^\d+[a-z]*b /.test(await st()), 'b in the header: ' + await st());
    w.document.getElementById('a_live').value = 'ALLOWED'; await w.saveModbus(); assert(!/^\d+[a-z]*b/.test(await st()), 'b removed: ' + await st());
    w.document.getElementById('c_dbg').value = 'ON'; await w.dtmSave(); assert(/^\d+[a-z]*d /.test(await st()), 'd in the header: ' + await st());
    w.document.getElementById('c_dbg').value = 'OFF'; await w.dtmSave(); assert(!/^\d+[a-z]*d/.test(await st()), 'd removed: ' + await st());
    console.log('ui_restart OK'); fb.kill(); process.exit(0);
  } finally { fb.kill(); }
})().catch(e => { console.error(e); process.exit(1); });
