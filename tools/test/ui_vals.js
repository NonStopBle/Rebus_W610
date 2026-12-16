// jsdom check of Live Values (RELOAD) and the Power Meter reset against tools/test/fake_board.js.  usage: node ui_vals.js   (starts its own fake board)
const path = require('path'), { spawn } = require('child_process');
const { JSDOM } = require(path.join(__dirname, '../build/ui/node_modules/jsdom'));
const assert = require('assert'), port = 8791, base = 'http://127.0.0.1:' + port;
const fb = spawn('node', [path.join(__dirname, 'fake_board.js'), port], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  try {
    await sleep(500);
    const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.confirm = () => true; } });
    const w = dom.window;
    await sleep(1500);
    const $ = i => w.document.getElementById(i);
    assert($('lv_every') && $('pm_unit'), 'Live Values and Power Meter controls exist');
    console.log('cards', w.document.querySelectorAll('.device-card').length, 'rows', w.document.querySelectorAll('.device-card tbody tr').length);
    await w.loadVals();
    const vals = [...w.document.querySelectorAll('.device-card tbody tr')].map(r => r.querySelector('td:nth-last-child(2) input').value);
    console.log('values', vals.join(' '));
    assert(vals[0] === '1' && vals.every(v => v !== '' && v !== '--'), 'every row has a value');
    await fetch(base + '/_engine?off', { method: 'POST', body: 'off' });
    await w.loadVals(); assert(/not running/.test($('lv_msg').textContent), 'engine off is reported');
    await fetch(base + '/_engine?on', { method: 'POST', body: 'on' });
    $('pm_unit').value = '5'; await w.pmReset(); assert(/Not allowed/.test($('pm_msg').textContent), 'refused while Allow External Reset is off');
    $('pm_allow').checked = true; $('pm_brand').value = '1'; $('pm_model').value = '1'; assert(await w.pmSave()); assert.strictEqual((await (await fetch(base + '/_state')).json()).RMIP, '5.1.1.1');
    assert(/curl/.test($('grp_pm_api_info').textContent) && $('grp_pm_api_info').style.display == 'block', 'API info shows when allowed');
    await w.pmReset();
    console.log('reset:', $('pm_msg').textContent); assert(/confirmed.*unit 5/.test($('pm_msg').textContent));
    $('c_proto').value = 'MODBUS_RTU_TCP'; w.togglePowerMeterVisibility(); assert.strictEqual($('grp_power_meter').style.display, 'none', 'hidden in the Modbus RTU <-> TCP mode');
    $('c_proto').value = 'APPLICATION'; w.togglePowerMeterVisibility(); assert.strictEqual($('grp_power_meter').style.display, '', 'shown in Application mode');
    const st = await (await fetch(base + '/_state')).json(); assert.strictEqual(+st.RMPORT & 255, 5); assert.strictEqual(+st.RMPORT >> 8, 1);
    $('pm_unit').value = '300'; await w.pmReset(); assert(/1-247/.test($('pm_msg').textContent));
    await w.loadDeviceInfo(); assert.strictEqual(w.document.getElementById('d_mac').value, '9C:A5:25:D4:80:D1', 'MAC from vals.html: ' + w.document.getElementById('d_mac').value);
    console.log('ui_vals OK');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { fb.kill(); setTimeout(() => process.exit(process.exitCode || 0), 100); }
})();
