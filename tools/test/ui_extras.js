// jsdom check of the stock-settings panels (extras.js) and the logout button against tools/test/fake_board.js.  usage: node ui_extras.js
const path = require('path'), { spawn } = require('child_process');
const { JSDOM } = require(path.join(__dirname, '../build/ui/node_modules/jsdom'));
const assert = require('assert'), port = 8792, base = 'http://127.0.0.1:' + port;
const fb = spawn('node', [path.join(__dirname, 'fake_board.js'), port], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  try {
    await sleep(500);
    const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.confirm = () => true; } });
    const w = dom.window, d = w.document; await sleep(1500);
    const $ = (p, k) => d.getElementById('x_' + p + '_' + k), st = async () => (await fetch(base + '/_state')).json();
    const XPK = k => w.XP.filter(x => x.key == k)[0], set = (p, k, v) => { $(p, k).value = v; $(p, k).dispatchEvent(new w.Event('change')); };
    for (const k of ['comm_httpc', 'dev_timers', 'dev_remote', 'net_upnp']) assert(d.getElementById('pn_' + k), 'panel ' + k);
    assert(/Logout/.test(d.body.innerHTML) && typeof w.logout == 'function', 'logout button');
    assert(d.querySelector('#communication > .panel:first-child').contains($('comm_low_x', 'm2m_udlx')) && d.getElementById('c_proto').closest('.panel') == d.querySelector('#communication > .panel:first-child'), 'stock rows are inside the Low Level panel');
    assert(/Modbus RTU/.test(d.getElementById('c_proto').innerHTML));
    // dependent rows follow their switch
    assert($('dev_timers', 'Timeout_Time_name_g').style.display == 'none'); set('dev_timers', 'timeout_mode', 'on'); assert($('dev_timers', 'Timeout_Time_name_g').style.display == '');
    // bad values are refused, nothing is posted
    $('dev_timers', 'Timeout_Time_name').value = '30'; assert(await w.xsave(XPK('dev_timers')) === false);
    set('net_upnp', 'upnp_en', '1'); $('net_upnp', 'upnp_ext_port').value = '70000'; assert(await w.xsave(XPK('net_upnp')) === false);
    // good saves reach the stock ids
    $('dev_timers', 'Timeout_Time_name').value = '600'; set('dev_timers', 'reboottime_mode', 'on'); $('dev_timers', 'RebootTime_Time').value = '24'; assert(await w.xsave(XPK('dev_timers')), d.getElementById('status_dev_timers').innerText);
    $('net_upnp', 'upnp_ext_port').value = '1880'; $('net_upnp', 'upnp_int_port').value = '1880'; $('net_upnp', 'upnp_time').value = '1'; assert(await w.xsave(XPK('net_upnp')));
    d.getElementById('c_proto').value = 'MODBUS_RTU_TCP'; set('comm_low_x', 'm2m_udlx', 'on'); set('comm_low_x', 'm2m_aabr', 'on'); set('comm_low_x', 'trxen_en', 'on'); $('comm_low_x', 'trxt_Time').value = '3'; assert(await w.xsave(XPK('comm_low_x')));
    set('comm_httpc', 'httpdscmode_en', 'short'); $('comm_httpc', 'Httpdscmode_Time').value = '30'; set('comm_httpc', 'httpd_mode', 'new');
    $('comm_httpc', 'httpd_server').value = '10.10.100.200'; $('comm_httpc', 'httpd_port').value = '80'; set('comm_httpc', 'httpd_type', 'POST'); $('comm_httpc', 'httpd_path').value = '/abcd';
    $('comm_httpc', 'httpd_head').value = 'Content-type:text/html;charset=utf-8\n'; assert(await w.xsave(XPK('comm_httpc')));
    $('dev_remote', 'upgrade_mode') && set('dev_remote', 'monitor_mode', 'on'); $('dev_remote', 'monitor_to').value = '60'; assert(await w.xsave(XPK('dev_remote')));
    const s = await st();
    const exp = { timeout_mode: 'on', Timeout_Time_name: '600', reboottime_mode: 'on', RebootTime_Time: '24', upnp_en: '1', upnp_ext_port: '1880', upnp_int_port: '1880', upnp_time: '1', m2m_udlx: 'on', m2m_aabr: 'on', trxen_en: 'on', trxt_Time: '3',
      httpdscmode_en: 'short', Httpdscmode_Time: '30', httpd_mode: 'new', httpd_server: '10.10.100.200', httpd_port: '80', httpd_type: 'POST', httpd_path: '/abcd', httpd_head: 'Content-type:text/html;charset=utf-8', monitor_mode: 'on', monitor_to: '60' };
    for (const k in exp) assert.strictEqual(s[k], exp[k], k);
    assert(/g/.test(s.ModbusPoll_Time.split(' ')[0]) && s.modbuspoll_en == 'on', 'Modbus RTU <-> TCP is the bridge flag of the job image');
    d.getElementById('c_proto').value = 'TRANSPARENT'; await w.dtmLoad(); assert.strictEqual(d.getElementById('c_proto').value, 'MODBUS_RTU_TCP');
    // reload shows what was saved
    await w.xload(XPK('comm_httpc')); assert.strictEqual($('comm_httpc', 'httpd_server').value, '10.10.100.200');
    // The job image: the page's jobs go in and come back the same (the reads of one slave and interval are listed together, in the order of their first job)
    const J = (uid, addr, iv) => ({ uid, fc: 3, addr, qty: 2, type: 9, interval: iv || 1000 }), jobs = [J(1, 100), J(1, 102), J(2, 100), J(2, 102), J(3, 100, 500), J(1, 100)];
    const im = w.jimgBuild(jobs, { ms: 1000 }), back = w.jimgParse(im.img); console.log('image', im.img.length, 'bytes');
    assert.strictEqual(back.jobs.length, 6); assert.strictEqual(JSON.stringify(back.jobs.map(j => [j.uid, j.addr, j.interval])), JSON.stringify([[1, 100, 1000], [1, 102, 1000], [1, 100, 1000], [2, 100, 1000], [2, 102, 1000], [3, 100, 500]]));
    // Wi-Fi scan: the MAC has colons, a dummy row is dropped (rows as the real board prints them)
    const row = (n, m, ch, au) => `<tr> <td><input type=radio name=selectedSSID  value="${n}" onClick="selectedSSIDChange(this.value,'${m}','Infrastructure',${ch},'AES','${au}')"></td> <td>${n}</td> <td>a2:56:2c:8e:9a:91</td> <td>100</td> <td>${ch}</td> <td>AES</td> <td>${au}</td> <td>In</td></tr>`;
    const nets = w.scanParse('<table>' + row('USR_HAHA', 'a2562c8e9a91', 1, 'WPA3SAE') + row('Dummy', 'BSSID', 0, 'WPA2PSK') + row('Lab', '0eb9b24d116d', 6, 'WPA2PSK') + '</table>');
    assert.strictEqual(nets.length, 2); assert.strictEqual(nets[0].bssid, 'a2:56:2c:8e:9a:91'); assert.strictEqual(nets[1].bssid, '0e:b9:b2:4d:11:6d');
    w.TextDecoder = TextDecoder;   // jsdom has none; browsers do
    assert.strictEqual(w.ssidText('0x6950686F6E6520E0B882E0B8ADE0'), 'iPhone \u0e02\u0e2d', 'hex SSID of the stock survey shown as text');
    assert.strictEqual(w.ssidText('SNC_IoT'), 'SNC_IoT');
    console.log('ui_extras OK');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { fb.kill(); setTimeout(() => process.exit(process.exitCode || 0), 100); }
})();
