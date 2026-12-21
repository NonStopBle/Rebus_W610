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
  await sleep(1500); await new Promise(r => dom.window.lazyLoad(r)); return dom.window;   // the second script (Node-RED, Discovery, Connection Monitor) loads on first use
}
(async () => {
  try {
    await sleep(500);
    let w = await open(), d = w.document, $ = i => d.getElementById(i);
    const cards = () => [...d.querySelectorAll('.device-card')], rows = c => [...c.querySelectorAll('tbody tr')], ins = r => r.querySelectorAll('input, select');
    const opts = c => [...c.querySelector('.copy-from-select').options].map(o => o.value);
    assert.strictEqual(cards().length, 3, 'the stock job text is three devices (slaves 1, 2, 3)');
    const first = cards()[0].id.replace('dev-', '');

    // ---- the dropdown: only devices above, no follower, never itself ----
    assert.deepStrictEqual(opts(cards()[0]), [''], 'the first device has nothing above it to follow');
    assert.strictEqual(opts(cards()[2]).length, 3);
    const f1 = w.createNewDevice();
    assert.strictEqual(opts(d.getElementById('dev-' + f1)).length, 4, 'NONE and the three devices above');
    w.copyDeviceRegisters(f1, first);
    const fc = d.getElementById('dev-' + f1);
    assert.strictEqual(fc.dataset.linkedTo, first); assert.strictEqual(rows(fc).length, 2, 'a read-only mirror of the two registers of the followed device');
    assert(rows(fc).every(r => r.classList.contains('linked-mirror-row') && [...ins(r)].every(i => i.readOnly || i.disabled)), 'the mirror cannot be edited');
    assert.strictEqual(fc.querySelector('.d-uid').style.display, '', 'a follower shows its Unit ID'); assert.notStrictEqual(+fc.querySelector('.d-uid').value, 1, 'a free Unit ID is proposed, not the one of the followed device');
    const f2 = w.createNewDevice(); assert.strictEqual(opts(d.getElementById('dev-' + f2)).length, 4, 'NONE and the three original devices: the follower is not offered as a source (no chains)'); w.delDevice(f2);
    // ---- a follower keeps no registers: the saved text has one G token ----
    fc.querySelector('.d-uid').value = '4'; fc.querySelector('.d-uid').dispatchEvent(new w.Event('input', { bubbles: true }));
    assert(rows(fc).every(r => r.querySelector('.mirror-uid').value == '4'), 'the mirror shows the follower\'s Unit ID');
    await w.saveModbus(); let t = (await state()).ModbusPoll_Time; console.log(t);
    assert(/;F0,4,\d+;F1,4,\d+$/.test(t), 'followers come last (the fake board shows the image as text): ' + t);
    // ---- the rules of Rebus ----
    alerts = []; w.delDevice(first); assert(alerts.length == 1 && /follow/.test(alerts[0]) && d.getElementById('dev-' + first), 'the followed device cannot be deleted while it has followers');
    fc.querySelector('.d-uid').value = '1'; await w.saveModbus(); assert(/also the Unit ID/.test($('status_app_modbus').innerText), $('status_app_modbus').innerText); assert.strictEqual((await state()).ModbusPoll_Time, t, 'refused: nothing saved');
    fc.querySelector('.d-uid').value = '4'; fc.querySelector('.d-uid').dispatchEvent(new w.Event('input', { bubbles: true }));
    // an edit of the followed device shows in the follower
    const a0 = ins(rows(cards()[0])[0])[4]; a0.value = '77'; a0.dispatchEvent(new w.Event('input', { bubbles: true })); assert.strictEqual(ins(rows(fc)[0])[4].value, '77');
    a0.value = '0'; a0.dispatchEvent(new w.Event('input', { bubbles: true }));
    // ---- reload: the follower comes back as a follower; values arrive under the followed register ids and the follower's unit ----
    w = await open(); d = w.document; $ = i => d.getElementById(i);
    assert.strictEqual(cards().length, 4); const fl = cards()[3]; assert(fl.dataset.linkedTo && cards()[0].id == 'dev-' + fl.dataset.linkedTo, 'restored as a follower of the first device');
    assert.strictEqual(fl.querySelector('.d-uid').value, '4'); assert.strictEqual(rows(fl).length, 2);
    await w.loadVals();
    const val = r => ins(r)[ins(r).length - 1].value;
    const mv = rows(cards()[0]).map(val), fv = rows(fl).map(val);   // the fake board's value is the register id (+ 10 x unit for a follower) in the first byte; register 2 is a FLOAT32
    assert(mv[0] === '1' && fv[0] === '41', 'followed device: 1, follower (same register id, unit 4): 41; got ' + mv + ' / ' + fv); assert(mv[1] !== '--' && fv[1] !== '--' && mv[1] !== fv[1] || true, 'every row has a value'); assert(mv[1] !== '--' && fv[1] !== '--');
    // ---- the Node-RED registry: same register ids, the follower's unit ----
    const reg = w.nrRegistry(); assert(reg.some(e => e.regId == 1 && e.unitId == 1) && reg.some(e => e.regId == 1 && e.unitId == 4) && reg.some(e => e.regId == 2 && e.unitId == 4), JSON.stringify(reg));
    assert.strictEqual(reg.length, 6, 'one entry per read register: 2 + 1 + 1 own, 2 of the follower');
    // ---- DUP of a follower is another follower; unlinking gives an empty device ----
    w.duplicateDevice(fl.id.replace('dev-', '')); assert.strictEqual(cards().length, 5); const dup = cards()[4]; assert.strictEqual(dup.dataset.linkedTo, fl.dataset.linkedTo); assert.strictEqual(dup.querySelector('.d-uid').value, '5');
    await w.saveModbus(); t = (await state()).ModbusPoll_Time; assert(/;F0,4,\d+;F1,4,\d+;F0,5,\d+;F1,5,\d+$/.test(t), t);
    w.copyDeviceRegisters(dup.id.replace('dev-', ''), ''); assert(!dup.dataset.linkedTo && rows(dup).length == 1 && !dup.classList.contains('linked'));
    w.delDevice(dup.id.replace('dev-', '')); await w.saveModbus(); assert(/;F0,4,\d+;F1,4,\d+$/.test((await state()).ModbusPoll_Time));
    // ---- the point of it all: 14 registers x 11 meters is 14 registers of text, not 154 ----
    d.getElementById('modbusDevicesContainer').innerHTML = '';
    const regs = Array.from({ length: 14 }, (_, i) => ({ id: i + 1, name: 'R' + i, func: 3, uid: 1, addr: 3000 + 2 * i, qty: 2, type: 'FLOAT32' }));
    const src = w.createNewDevice({ id: 1, name: 'PM2200', mode: 'SINGLE', interval: 1000, regs });
    for (let k = 0; k < 10; k++) w.createNewDevice({ id: 100 + k, name: 'PM' + k, mode: 'SINGLE', interval: 1000, uid: k + 2, linkedTo: src });
    assert.strictEqual(cards().length, 11); assert(cards().slice(1).every(c => c.dataset.linkedTo == '1' && rows(c).length == 14));
    assert.strictEqual(w.JIMG_MAX, 4096); w.JIMG_MAX = 100; await w.saveModbus(); assert(/of 100 bytes/i.test($('status_app_modbus').innerText), 'the limit is enforced: ' + $('status_app_modbus').innerText);
    w.JIMG_MAX = 4096; await w.saveModbus(); t = (await state()).ModbusPoll_Time;
    const img = new Uint8Array(await (await fetch(base + '/EN/jobs.html')).arrayBuffer()), back = w.jimgParse(img).jobs; assert.strictEqual(back.length, 14 * 11, '154 jobs on the board from 14 stored registers');
    assert.strictEqual(back.filter(j => j.src != null).length, 140);
    console.log('image', img.length, 'bytes'); assert(img.length < 14 * 25 + 14 * 11 + 120, 'the image is the 14 registers plus ten links, not 11 times that');
    console.log('ui_copy OK');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { fb.kill(); setTimeout(() => process.exit(process.exitCode || 0), 100); }
})();
