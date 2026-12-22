// jsdom check of the UDP server access control in the page (Socket A rows, save, Connection Monitor rows and KICK) against tools/test/fake_board.js.  usage: node ui_udpacl.js
const path = require('path'), { spawn } = require('child_process');
const { JSDOM } = require(path.join(__dirname, '../build/ui/node_modules/jsdom'));
const assert = require('assert'), port = 8795, base = 'http://127.0.0.1:' + port;
const fb = spawn('node', [path.join(__dirname, 'fake_board.js'), port], { stdio: 'ignore' });
const eq = (a, b, m) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), m), sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  try {
    await sleep(500);
    const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); } });
    const w = dom.window; await sleep(1500); await new Promise(r => w.lazyLoad(r));   // the second script (Connection Monitor rows) loads on first use
    const $ = i => w.document.getElementById(i), vis = i => $(i).style.display != 'none';
    const state = async () => (await fetch(base + '/_state')).json();
    // text helpers
    assert.strictEqual(w.aclText(true, false, ['1.2.3.4', '5.6.7.8']), 'S,S,1.2.3.4,5.6.7.8'); assert.strictEqual(w.aclText(false, true, []), 'A,D');
    eq(w.aclParse('S,D,1.2.3.4'), { mode: true, dev: true, ips: ['1.2.3.4'] });
    assert(w.aclOk(['172.16.6.115']) && !w.aclOk(['1.2.3']) && !w.aclOk(['256.1.1.1']) && !w.aclOk(['0.0.0.0']));
    // rows follow Mode / Protocol / IP Access Control
    const set = (id, v) => { $(id).value = v; };
    set('out_mode', 'SERVER'); set('out_proto', 'TCP'); w.toggleOutboundFields(); assert(!vis('grp_out_acl') && !vis('grp_out_reply') && !vis('grp_out_allow'), 'TCP server: no access control');
    set('out_proto', 'UDP'); w.toggleOutboundFields(); assert(vis('grp_out_acl') && vis('grp_out_reply') && !vis('grp_out_allow') && !vis('grp_out_addr'), 'UDP server, Auto');
    set('out_acl', 'SPECIFY'); w.toggleOutboundFields(); assert(vis('grp_out_allow'), 'Specify shows the list');
    set('out_mode', 'CLIENT'); w.toggleOutboundFields(); assert(!vis('grp_out_acl') && vis('grp_out_addr'), 'UDP client: address, no access control');
    set('out_mode', 'SERVER'); set('out_port', '2102'); set('out_reply', 'DEV'); w.toggleOutboundFields();
    // list: + Add IP and REM
    w.aclFill(['172.16.6.115']); w.aclAdd('172.16.6.20'); eq(w.aclRead(), ['172.16.6.115', '172.16.6.20']);
    $('acl_list').children[0].querySelector('button').click(); eq(w.aclRead(), ['172.16.6.20']);
    w.aclAdd('172.16.6.115');
    // save: a bad address is refused, nothing written
    w.aclAdd('300.1.1.1'); let r = await w.sockSet({ protocol: 1, mode: 1, port: 2102, addr: '', backup: false, max: 24, timeout: 300, auth: false, dist: false, reg_type: 'off', reg_every: false, reg_cloud_id: '', reg_cloud_psw: '', reg_usr: '',
      hb_on: false, hb_dir: 'NET', hb_data: '', hb_time: 30, af_on: false, af_time: 500, af_len: 1024, acl_mode: true, acl_dev: true, acl_ips: w.aclRead() });
    assert.strictEqual(r.data.ok, false); assert.strictEqual((await state()).UDPACL, 'A,S');
    r = await w.sockSet({ protocol: 1, mode: 1, port: 2102, addr: '', backup: false, max: 24, timeout: 300, auth: false, dist: false, reg_type: 'off', reg_every: false, reg_cloud_id: '', reg_cloud_psw: '', reg_usr: '',
      hb_on: false, hb_dir: 'NET', hb_data: '', hb_time: 30, af_on: false, af_time: 500, af_len: 1024, acl_mode: true, acl_dev: true, acl_ips: ['172.16.6.20', '172.16.6.115'] });
    assert.strictEqual(r.data.ok, true); let s = await state();
    assert.strictEqual(s.UDPACL, 'S,D,172.16.6.20,172.16.6.115'); assert.strictEqual(s.net_protocol, 'UDP'); assert.strictEqual(s.net_mode, 'server'); assert.strictEqual(s.net_port, '2102');
    r = await w.sockSet({ protocol: 1, mode: 1, port: 2102, addr: '', backup: false, max: 24, timeout: 300, auth: false, dist: false, reg_type: 'off', reg_every: false, reg_cloud_id: '', reg_cloud_psw: '', reg_usr: '',
      hb_on: false, hb_dir: 'NET', hb_data: '', hb_time: 30, af_on: false, af_time: 500, af_len: 1024, acl_mode: true, acl_dev: false, acl_ips: [] });
    assert.strictEqual(r.data.ok, false, 'Specify with an empty list is refused');
    // load: the page shows what the board reports
    w.sockGet && (r = await w.sockGet()); assert.strictEqual(r.data.acl_mode, true); assert.strictEqual(r.data.acl_dev, true); eq(r.data.acl_ips, ['172.16.6.20', '172.16.6.115']);
    // Connection Monitor: socket row + one row per client, each with KICK
    w.W = {}; const v = await w.valsGet(); assert.strictEqual(v.clients.length, 2); assert.strictEqual(v.clients[1].ip, '172.16.6.115');
    const A = k => ({ net_mode: { v: 'server' }, net_protocol: { v: 'UDP' }, net_port: { v: '2102' } })[k];
    const rows = w._cmRows(v, { net_mode: { v: 'server' }, net_protocol: { v: 'UDP' }, net_port: { v: '2102' } }, 0, 1000), t = rows.join('\n').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    assert(/LISTENING UDP SERVER UDP .*:2102 listening/.test(t) && /172\.16\.6\.20:5000/.test(t) && /172\.16\.6\.115:5001/.test(t), t);
    assert.strictEqual((rows.join('').match(/KICK/g) || []).length, 2); assert(/aclKick\(2\)/.test(rows.join('')));
    await w.aclKick(2); s = await state(); assert.strictEqual(+s.KICK & 255, 2); assert(+s.KICK >> 8 > 0);
    const v2 = await w.valsGet(); assert(v2.clients[1].rev && !v2.clients[0].rev, 'the kicked slot is shown as left');
    console.log('ui_udpacl OK');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { fb.kill(); setTimeout(() => process.exit(process.exitCode || 0), 100); }
})();
