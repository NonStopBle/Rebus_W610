// jsdom check of "Copy Registers From" (the Rebus feature) against tools/test/fake_board.js, which runs the engine's G/L loader for the live values.
// usage: node ui_copy.js   (starts its own fake board; needs build/usr_ui.html from ./build.sh or tools/build/ui/mkui.js)
const path = require('path'), { spawn } = require('child_process');
const { JSDOM } = require(path.join(__dirname, '../build/ui/node_modules/jsdom'));
const assert = require('assert'), port = 8792, base = 'http://127.0.0.1:' + port;
const fb = spawn('node', [path.join(__dirname, 'fake_board.js'), port], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const state = async () => (await fetch(base + '/_state')).json();
let alerts = [];
async function open() {
  const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.confirm = () => true; w.alert = m => alerts.push(m); } });
  await sleep(1500); return dom.window;
}
(async () => {
  try {
    await sleep(500);
    let w = await open(), d = w.document, $ = i => d.getElementById(i);
    const onBoard = async () => JSON.stringify(w.jimgParse(new Uint8Array(await (await fetch(base + '/EN/jobs.html')).arrayBuffer())).jobs), t0 = await onBoard(); console.log('start', t0);
    // jobs round trip: export (the data the button downloads) and import it back: the same jobs
    const jobs = (await w.api('/api/config/jobs')).data; assert(jobs.length > 0);
    const img = j => w.jobsImportImage(j), same = im => JSON.stringify(w.jimgParse(im).jobs); assert.strictEqual(same(img(jobs)), t0, 'import of an export gives the same jobs');
    // a follower (G token) survives the round trip
    const fol = jobs.concat([{ id: 99, uid: 4, fc: jobs[0].fc, addr: jobs[0].addr, qty: jobs[0].qty, type: jobs[0].type, interval: jobs[0].interval, src: 0 }]);
    const tg = w.jimgParse(img(fol)).jobs; assert.strictEqual(tg.length, jobs.length + 1); assert(tg[tg.length - 1].uid == 4 && tg[tg.length - 1].src == 0, JSON.stringify(tg[tg.length - 1]));
    // a Rebus file (no src, names, device names) is accepted
    { const r1 = w.jimgParse(img([{ id: 1001, name: 'x', device_name: 'm', uid: 1, fc: 3, addr: 3203, qty: 4, type: 7, interval: 1000, active: true }])).jobs; assert(r1.length == 1 && r1[0].addr == 3203 && r1[0].type == 7); }
    // full config: fetch, apply, same state
    const cfg = await w.fetchFullConfig(); assert(cfg.network && cfg.uart && cfg.socket && cfg.app && cfg.device && cfg.jobs.length == jobs.length);
    $('full_config_json').value = JSON.stringify(cfg); await w.applyFullConfig(); await sleep(300);
    console.log($('status_full_config').innerText); assert(/Import Success/.test($('status_full_config').innerText), $('status_full_config').innerText);
    assert.strictEqual(await onBoard(), t0);
    // a file exported by the original Rebus firmware (batch jobs with sub[], followers by linkedTo, XOR-hex passwords)
    const rf = '/home/thinkpad/Downloads/rebus_config_2026-09-21T04-31-52_building_j_e.json';
    if (require('fs').existsSync(rf)) {
      const rc = JSON.parse(require('fs').readFileSync(rf, 'utf8'));
      assert.strictEqual(w.decryptPassword(w.encryptPassword('12341234')), '12341234');
      const rt = img(rc.jobs); console.log('rebus file job image', rt.length, 'bytes', w.jimgParse(rt).jobs.length, 'jobs'); assert(rt.length <= 4096);
    }
    console.log('ui_io OK');
  } catch (e) { console.log('FAIL', e); process.exitCode = 1; } finally { fb.kill(); process.exit(); }
})();
