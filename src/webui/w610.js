/* W610 shim for the Rebus page. The page calls api('/api/...'); this answers from the stock settings:
   read  = GET /EN/<page>.html, the handler writes addCfg('name',0xID,'value') lines (name, id and value are all taken from there)
   write = POST /EN/do_cmd.html  CMD=<group>&GO=<page>&SET0=<id>=<value>...   (only values that changed)
   No new backend: the same pages and ids the stock web pages use. The browser's Basic login covers every request. */
/* The board's web server handles about 3 connections at once; more are dropped or wait for a TCP retry (4 parallel requests already fail), and a browser
   opens 6. Every fetch of the page goes through this queue: at most 2 requests are on the wire, a slot is free again when the body has arrived. */
var _fq = [], _fn = 0, _fetch = window.fetch.bind(window);
window.fetch = function (u, o) { return new Promise(function (res, rej) { _fq.push([u, o, res, rej]); _fnext(); }); };
function _fnext() {
  while (_fn < 2 && _fq.length) {
    var j = _fq.shift(), done = (function () { var d; return function () { if (!d) { d = 1; _fn--; _fnext(); } }; })();
    _fn++;
    _fetch(j[0], j[1]).then(function (r) { r.clone().arrayBuffer().then(done, done); return r; }).then(j[2], function (e) { done(); j[3](e); });
  }
}
var W = {};                                   // page -> promise of {name:{i:id, v:value}}
function G(p, o) { return fetch('/EN/' + p, o || { cache: 'no-store' }).then(function (r) { if (!r.ok) throw r.status; return r.text(); }); }
function R(p) {
  return W[p] || (W[p] = G(p).then(function (t) {
    var m = {}, x, re = /addCfg\('(\w+)',(0x[0-9a-fA-F]+),'((?:[^'\\]|\\.)*)'\)/g;
    while (x = re.exec(t)) m[x[1]] = { i: parseInt(x[2], 16), v: x[3].replace(/\\(.)/g, '$1') };
    return m;
  }, function (e) { delete W[p]; throw e; }));
}
function V(m, k) { return m[k] ? m[k].v : ''; }
function post(url, o) {
  var b = [];
  for (var k in o) b.push(k + '=' + encodeURIComponent(o[k]));
  return fetch('/EN/' + url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: b.join('&') })
    .then(function (r) { return r.ok; }, function () { return false; });
}
// write {name:value} through the page that owns the names; names with a "3" twin (the active STA slot) are written together.
// Saves for the same page and command that are started in the same tick leave as ONE request: only the changed ids, in one POST.
var Q = {};
function S(page, cmd, vals, to) {
  var key = page + '|' + cmd + '|' + (to || ''), q = Q[key];
  if (!q) {
    q = Q[key] = { vals: {} };
    q.p = new Promise(function (res) { setTimeout(function () { delete Q[key]; res(flush(page, cmd, q.vals, to)); }, 0); });
  }
  for (var k in vals) q.vals[k] = vals[k];
  return q.p;
}
function flush(page, cmd, vals, to) {
  return R(page).then(function (m) {
    var o = { CMD: cmd, GO: page }, n = 0, k, c;
    for (k in vals) { c = m[k]; if (c && c.v != vals[k]) o['SET' + n++] = c.i + '=' + vals[k]; }
    if (!n) return true;
    delete W[page];
    return post(to || 'do_cmd.html', o);
  });
}
function twin(o) { var r = {}; for (var k in o) { r[k] = o[k]; r[k + '3'] = o[k]; } return r; }
function ok(d) { d = d || {}; d.ok = true; return { status: 200, data: d }; }
function bad(e) { return { status: 500, data: { ok: false, error: String(e) } }; }

var SEC = { OPEN: 0, SHARED: 1, WPAPSK: 2, WPA2PSK: 3, WPA3SAE: 6, WPA3MIX: 7 }, SECN = ['OPEN', 'SHARED', 'WPAPSK', 'WPA2PSK', , , 'WPA3SAE', 'WPA3MIX'];
var BAUD = [50, 75, 110, 134, 150, 200, 300, 600, 1200, 1800, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 345600, 460800];
var BITS = [5, 6, 7, 8], PAR = [0, 2, 1];       // stock parity: 0 none, 1 odd, 2 even; Rebus: 0 none, 1 even, 2 odd (the table swaps them)

// ---- network: STA from sta_config, AP from ap, mode from ephy_config ----
function netGet() {
  return Promise.all([R('sta_config.html'), R('ap.html'), R('ephy_config.html'), valsGet().catch(function () { return {}; })]).then(function (a) {
    var s = a[0], p = a[1], e = a[2], cur = a[3].ip || '', pw = V(s, 'S_EnTy_Pass_P3') || V(s, 'S_EnTy_Pass_P'), ap = V(p, 'AP_EnTy_Pass_P');
    return ok({
      wifi_mode: V(s, 'apsta_en') == 'on' ? 3 : V(e, 'apcli_enable') == '0' ? 2 : 1,
      sta_ssid: V(s, 'ssid_name3') || V(s, 'ssid_name'), sta_bssid: V(s, 'apcli_bssid3') || V(s, 'apcli_bssid'),
      sta_security: SEC[V(s, 'S_SecurityMode3') || V(s, 'S_SecurityMode')] || 0,
      sta_password_enc: encryptPassword(pw), sta_has_password: !!pw,
      sta_dhcp: V(s, 'WAN_TYPE') != '1', sta_ip: V(s, 'SWANIP'), cur_ip: cur, sta_mask: V(s, 'SWANMSK'), sta_gw: V(s, 'SWANGW'), sta_dns: V(s, 'SWANDNS'),
      ap_ssid: V(p, 'NK_ssid_name'), ap_security: SEC[V(p, 'AP_SecurityMode')] || 0, ap_password_enc: encryptPassword(ap), ap_has_password: !!ap,
      ap_channel: +V(p, 'Frequency_name') || 6
    });
  });
}
function netSet(b) {
  var sec = SECN[b.sta_security] || 'WPA2PSK', asec = SECN[b.ap_security] || 'WPA2PSK', mode = b.wifi_mode || 1, st = twin({
    ssid_name: b.sta_ssid, apcli_bssid: b.sta_bssid || '', S_SecurityMode: sec, S_EncryptionType: sec == 'OPEN' ? 'NONE' : sec == 'SHARED' ? 'WEP' : 'AES'
  });
  if (b.sta_password) Object.assign(st, twin({ S_EnTy_Pass_P: b.sta_password }));
  st.WAN_TYPE = b.sta_dhcp ? '2' : '1';
  if (!b.sta_dhcp) { st.SWANIP = b.sta_ip; st.SWANMSK = b.sta_mask; st.SWANGW = b.sta_gw; st.SWANDNS = b.sta_dns; }
  st.apsta_en = mode == 3 ? 'on' : 'off';
  var ap = { NK_ssid_name: b.ap_ssid, AP_SecurityMode: asec, AP_entcy_input: asec == 'OPEN' ? 'NONE' : asec == 'SHARED' ? 'WEP' : 'AES',
    Frequency_name: String(b.ap_channel), Frequency_auto: b.ap_channel ? '0' : '1' };
  if (b.ap_password) ap.AP_EnTy_Pass_P = b.ap_password;
  return S('sta_config.html', 'LAN', st)
    .then(function (r) { return r && S('ap.html', 'WIRELESS_BASIC', ap); })
    .then(function (r) { return r && S('ephy_config.html', 'WIRELESS_BASIC', { apcli_enable: mode == 2 ? '0' : '1', sys_opmode: mode == 2 ? '1' : '2' }); })
    .then(function (r) { return r ? ok({ effect: 'restart' }) : bad('save'); });
}

// ---- LAN: the Ethernet port (ephy_config) and the LAN side of the module: IP, mask, DHCP server (ap) ----
function ethGet() {
  return Promise.all([R('ap.html'), R('ephy_config.html'), R('sta_config.html'), valsGet().catch(function () { return {}; })]).then(function (a) {
    var p = a[0], e = a[1], s = a[2];
    return ok({ port: V(e, 'phy_en') != 'on' ? 'OFF' : V(e, 'phy_mode') == 'enable' ? 'WAN' : 'LAN', dhcp: V(p, 'dhcp_name') == '1', ip: V(p, 'LANIP'), mask: V(p, 'LANMSK'),
      start: V(p, 'LAN_DHCPD_START'), end: V(p, 'LAN_DHCPD_END'), wifi_ip: a[3].ip || '', wifi_dhcp: V(s, 'WAN_TYPE') != '1' });
  });
}
function ethSet(b) {
  return S('ap.html', 'WIRELESS_BASIC', { dhcp_name: b.dhcp ? '1' : '0', LANIP: b.ip, LANMSK: b.mask, LAN_DHCPD_START: b.start, LAN_DHCPD_END: b.end })
    .then(function (r) { return r && S('ephy_config.html', ' Application Setting', { phy_en: b.port == 'OFF' ? 'off' : 'on', phy_mode: b.port == 'WAN' ? 'enable' : 'disable' }); })
    .then(function (r) { return r ? ok({ effect: 'restart' }) : bad('save'); });
}
function $(i) { return document.getElementById(i); }
async function loadEth() {
  var r = await api('/api/config/eth'); if (r.status != 200) return;
  var d = r.data, g = function (i, v) { if ($(i)) $(i).value = v; };
  g('e_status', location.hostname); $('e_status').style.color = 'var(--accent-color)';
  g('e_wifi', d.wifi_ip ? d.wifi_ip + (d.wifi_dhcp ? '  (DHCP)' : '  (static)') : 'not connected');
  g('e_bridge', d.port); g('e_dhcp', d.dhcp ? 'SERVER' : 'OFF'); g('e_ip', d.ip); g('e_mask', d.mask); g('e_gate', d.start); g('e_dns', d.end);
}
async function ethSave() {
  showSaveStatus('status_net_eth', 'saving');
  var r = await api('/api/config/eth', 'POST', { port: $('e_bridge').value, dhcp: $('e_dhcp').value == 'SERVER', ip: $('e_ip').value, mask: $('e_mask').value, start: $('e_gate').value, end: $('e_dns').value });
  showSaveStatus('status_net_eth', r.data.ok ? 'ok' : 'err', 'LAN Saved', r.data.effect);
}

// ---- UART and socket: app_config ----
function uartGet() {
  return R('app_config.html').then(function (m) {
    var f = +V(m, 'uart_fc');
    return ok({ baudrate: BAUD[V(m, 'uart_baudrate')] || 115200, databits: BITS[V(m, 'uart_bits')] || 8, parity: PAR[V(m, 'uart_parity')] || 0,
      stopbits: +V(m, 'uart_stop') + 1, rs485: false, rs485_auto: false, flow_control: f ? 1 : 0 });
  });
}
function uartSet(b) {
  var i = BAUD.indexOf(b.baudrate);
  if (i < 0) return Promise.resolve(bad('baud rate'));
  return S('app_config.html', ' Application Setting', { uart_baudrate: String(i), uart_bits: String(BITS.indexOf(b.databits)), uart_parity: String(PAR.indexOf(b.parity)),
    uart_stop: String(b.stopbits - 1), uart_fc: b.flow_control ? '1' : '0' }).then(function (r) { return r ? ok({ effect: 'restart' }) : bad('save'); });
}
// UDP server access control (src/udpacl.c): one stock setting, "<A|S>,<S|D>[,ip...]" (mode Auto/Specify, reply to Source port/Device port). The page reads it from the A line of
// vals.html and writes it with do_cmd like a stock id; KICK appends ";seq * 256 + slot" to the same text (never SYS_RM_EN 0x01070100: the stock web server reads it).
var ACL_ID = 0x11310200, _kseq = 1 + Math.floor(Math.random() * 254);
function aclParse(t) {
  var p = (t || '').split(',');
  return { mode: p[0] == 'S', dev: p[1] == 'D', ips: p.slice(2).filter(function (x) { return x; }) };
}
function aclText(mode, dev, ips) { return (mode ? 'S' : 'A') + ',' + (dev ? 'D' : 'S') + (ips.length ? ',' + ips.join(',') : ''); }
function aclOk(ips) { return ips.length <= 10 && ips.every(function (x) { var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(x); return m && m.slice(1).every(function (n) { return +n <= 255; }) && +m[1] > 0; }); }
function aclSave(b) { return post('do_cmd.html', { CMD: ' Application Setting', GO: 'app_config.html', SET0: ACL_ID + '=' + aclText(b.acl_mode, b.acl_dev, b.acl_ips) }); }
function aclKick(slot) {                       // slot 1-10, 255 = all; a new sequence number every time
  _kseq = _kseq % 255 + 1;
  return valsGet().catch(function () { return {}; }).then(function (v) { return post('do_cmd.html', { CMD: ' Application Setting', GO: 'app_config.html', SET0: ACL_ID + '=' + (v.acl || 'A,S') + ';' + (_kseq * 256 + slot) }); }).then(function (r) { if (typeof _cmRefresh == 'function') setTimeout(_cmRefresh, 1500); return r; });
}
function aclAdd(v) {
  var l = $('acl_list'); if (!l || l.children.length >= 10) return;
  var d = document.createElement('div'); d.style.cssText = 'display:flex;gap:6px;margin-bottom:6px';
  d.innerHTML = '<input type="text" class="acl-ip" placeholder="192.168.1.10" style="flex:1"><button type="button" class="btn btn-secondary" onclick="this.parentNode.remove()">REM</button>';
  d.firstChild.value = v; l.appendChild(d);
}
function aclFill(ips) { var l = $('acl_list'); if (!l) return; l.innerHTML = ''; ips.forEach(aclAdd); if (!ips.length) aclAdd(''); }
function aclRead() { return [].map.call(document.querySelectorAll('#acl_list .acl-ip'), function (e) { return e.value.trim(); }).filter(function (x) { return x; }); }
function sockGet() {
  return Promise.all([R('app_config.html'), valsGet().catch(function () { return {}; })]).then(function (rr) {
    var m = rr[0], ac = aclParse(rr[1].acl);
    var on = function (k) { return V(m, k) == 'on' || V(m, k) == '1'; }, n = function (k, d) { var x = parseInt(V(m, k)); return isNaN(x) ? d : x; };
    return ok({ protocol: V(m, 'net_protocol') == 'UDP' ? 1 : 0, mode: V(m, 'net_mode') == 'server' ? 1 : 0, port: n('net_port', 8899), addr: V(m, 'net_ip'), backup: on('ip_backup_a'),
      max: n('tcp_ms', 24), timeout: n('tcp_to', 300), auth: V(m, 'tcp_pass') == '1',
      dist: V(m, 'sockdisp_en') == 'on', acl_mode: ac.mode, acl_dev: ac.dev, acl_ips: ac.ips,
      reg_type: V(m, 'app_regen') || 'off', reg_every: V(m, 'm2m_id_every') == 'on', reg_cloud_id: V(m, 'm2m_cloud_id'), reg_cloud_psw: V(m, 'm2m_cloud_psw'), reg_usr: V(m, 'm2m_reg_usr'),
      hb_on: V(m, 'heartbeat_en') == 'on', hb_dir: V(m, 'heartbeat_mode') || 'NET', hb_data: V(m, 'm2m_heartbdata_name'), hb_time: n('HeartBeat_Time', 30),
      af_on: V(m, 'autoframe_mode') == 'enable', af_time: n('AutoFrame_Time', 500), af_len: n('AutoFrame_Length', 1024) });
  });
}
function sockSet(b) {
  var inr = function (x, lo, hi) { return x >= lo && x <= hi; };
  if (!inr(b.port, 1, 65535) || !inr(b.timeout, 0, 600) || (!b.protocol && b.mode && !inr(b.max, 1, 24))) return Promise.resolve({ status: 200, data: { ok: false, error: 'value out of range' } });
  var o = { net_mode: b.mode ? 'server' : 'client', net_protocol: b.protocol ? 'UDP' : 'TCP', net_port: String(b.port), ip_backup_a: b.backup ? 'on' : 'off', tcp_to: String(b.timeout), tcp_pass: b.auth ? '1' : '0' };
  if (b.protocol || !b.mode) o.net_ip = b.addr;                 // stock: the address is not used by a TCP server
  if (!b.protocol && b.mode) o.tcp_ms = String(b.max);
  o.sockdisp_en = b.dist ? 'on' : 'off';
  var acl = b.protocol && b.mode;
  if (acl && !aclOk(b.acl_ips)) return Promise.resolve({ status: 200, data: { ok: false, error: 'allowed IPs: up to 10 valid IPv4 addresses' } });
  if (acl && b.acl_mode && !b.acl_ips.length) return Promise.resolve({ status: 200, data: { ok: false, error: 'Specify IP Address needs at least one allowed IP' } });
  if (b.reg_cloud_psw.length > 8 || b.reg_usr.length > 80) return Promise.resolve({ status: 200, data: { ok: false, error: 'registration text too long' } });
  if (b.hb_on && (!inr(b.hb_time, 1, 65535) || !/^([0-9a-fA-F]{2}){1,20}$/.test(b.hb_data))) return Promise.resolve({ status: 200, data: { ok: false, error: 'heartbeat: hex data (1-20 bytes) and 1-65535 s' } });
  if (b.af_on && (!inr(b.af_time, 100, 10000) || !inr(b.af_len, 16, 4096))) return Promise.resolve({ status: 200, data: { ok: false, error: 'autoframe: 100-10000 ms, 16-4096 bytes' } });
  o.app_regen = b.reg_type; o.m2m_id_first = b.reg_every ? 'off' : 'on'; o.m2m_id_every = b.reg_every ? 'on' : 'off'; o.m2m_cloud_id = b.reg_cloud_id; o.m2m_cloud_psw = b.reg_cloud_psw; o.m2m_reg_usr = b.reg_usr;
  o.heartbeat_en = b.hb_on ? 'on' : 'off'; o.heartbeat_mode = b.hb_dir; if (b.hb_on) { o.m2m_heartbdata_name = b.hb_data.toUpperCase(); o.HeartBeat_Time = String(b.hb_time); }
  o.autoframe_mode = b.af_on ? 'enable' : 'disable'; if (b.af_on) { o.AutoFrame_Time = String(b.af_time); o.AutoFrame_Length = String(b.af_len); }
  return S('app_config.html', ' Application Setting', o).then(function (r) { return r && acl ? aclSave(b) : r; }).then(function (r) { return r ? ok({ effect: 'restart' }) : bad('save'); });
}

// ---- Modbus polling: the switch and the job text are two stock settings (see docs/MODBUS.md) ----
var JOBS_MAX = 900;                          // jobs in the board's table (src/jobs.h)
// text = "<ms>[s][t] slave,func,addr,count,type[,every[,value[,live]]];...  and  L<job>,<slave>[,every]  and  G<first>,<count>,<every>,<slave>,..."
function jobsParse(text) {
  var p = (text || '200').split(' '), d = parseInt(p[0]) || 200, J = (p[1] || '').split(';'), out = [], i, x, l, s, o, pv = [];
  for (i = 0; i < J.length; i++) {
    x = J[i].split(','); if (x.length < 2) continue;
    if (x[0].charAt(0) != 'G' && x[0].charAt(0) != 'L') { for (var c = 0; c < 5; c++) if (c != 2) { if (x[c] === undefined || x[c] === '') x[c] = pv[c]; else pv[c] = x[c]; } }   // an empty slave, function, count or type is the one of the job before (src/modbus.c load)
    if (x[0].charAt(0) == 'G') {             // "Copy Registers From": G<first>,<count>,<every>,<slave>,...  the read jobs first .. first+count-1 again for each slave, keeping the source's register ids
      var f = +x[0].slice(1), n = +x[1], ev = x[2] ? x[2] * 10 : 0, q, k, u, sd;
      var us = []; for (q = 3; q < x.length; q++) { var rg = x[q].split('-'), a = +rg[0], z = rg.length > 1 ? +rg[1] : a; for (u = a; u <= z && u <= 247; u++) us.push(u); }
      for (q = 0; q < us.length; q++) {
        u = us[q]; if (!(u >= 1 && u <= 247) || !(f >= 0 && n >= 1 && f + n <= JOBS_MAX)) continue;
        var rs = []; for (k = f; k < f + n; k++) { o = out[k]; if (o && o.fc <= 4) rs.push(k); }
        sd = rs.length > 0 && out.length + rs.length <= JOBS_MAX;
        rs.forEach(function (k) { if (out[k].src != null || out[k].uid == u) sd = false; if (out.some(function (j) { return j.src == k && j.uid == u; })) sd = false; });
        if (sd) rs.forEach(function (k) { o = out[k]; out.push({ uid: u, fc: o.fc, addr: o.addr, qty: o.qty, type: o.type, interval: ev || o.interval, src: k }); });
      }
      continue;
    }
    l = x[0].charAt(0) == 'L';
    if (l) { var o = out[+x[0].slice(1)]; if (!o) continue; out.push({ uid: +x[1], fc: o.fc, addr: o.addr, qty: o.qty, type: o.type, interval: x[2] ? x[2] * 10 : d }); continue; }
    s = x[1] > 4;
    out.push({ uid: +x[0], fc: +x[1], addr: +x[2], qty: +x[3], type: +x[4], interval: s ? (x[5] && x[5] != '0' ? x[5] * 10 : d) : (x[5] ? x[5] * 10 : d), val: s ? x[6] : undefined });
  }
  return { ms: d, single: /s/.test(p[0]), tr: /t/.test(p[0]), gw: /g/.test(p[0]), blk: /b/.test(p[0]), dbg: /d/.test(p[0]), jobs: out };
}
function appGet() {
  return R('app_config.html').then(function (m) {
    var t = jobsParse(V(m, 'ModbusPoll_Time')), on = V(m, 'modbuspoll_en') == 'on';
    return ok({ app_mode: !on ? 0 : t.gw ? 1 : 2, polling: on, send_method: t.tr ? 1 : 0, interval: t.ms, same_interval: t.jobs.every(function (j) { return j.interval == t.ms; }) ? 1 : 0 });
  });
}
function appSet(b) {
  return S('app_config.html', ' Application Setting', { modbuspoll_en: b.polling ? 'on' : 'off' }).then(function (r) { return r ? ok({ effect: 'restart' }) : bad('save'); });
}
function jobsGet() { return R('app_config.html').then(function (m) { var t = jobsParse(V(m, 'ModbusPoll_Time')); window._jm = t.single ? 'SINGLE' : 'BATCH'; window._jg = t.gw; window._jb = t.blk; window._jd = t.dbg; var lv = document.getElementById('a_live'); if (lv) lv.value = t.blk ? 'BLOCKED' : 'ALLOWED'; t.jobs.forEach(function (j, i) { j.id = i; }); return { status: 200, data: t.jobs }; }); }
function uidRuns(u) {                        // 2,3,4,5 -> "2-5" (runs of three or more), so 63 followers fit the 255 characters
  var o = [], i = 0, j;
  while (i < u.length) { j = i; while (j + 1 < u.length && u[j + 1] == u[j] + 1) j++; if (j - i >= 2) o.push(u[i] + '-' + u[j]); else for (var k = i; k <= j; k++) o.push(u[k]); i = j + 1; }
  return o.join(',');
}
function jobsText(jobs, ms, single, tr, groups) {    // jobs: [{uid,fc,addr,qty,type,interval,val}]; groups: the G tokens of the devices that follow another device
  var first = {}, pv = [], o = jobs.map(function (j, i) {
    var w = j.fc > 4, e = j.interval && j.interval != ms ? Math.round(j.interval / 10) : '', f = [j.uid, j.fc, j.addr, j.qty, w ? 5 : j.type], k = j.fc + '/' + j.addr + '/' + j.qty + '/' + j.type, s, z;
    z = f.map(function (v, c) { return c != 2 && v == pv[c] ? '' : v; }).concat([e]);      // an empty slave, function, count or type repeats the job before (src/modbus.c load)
    if (w) z.push(j.val || 0);
    while (z[z.length - 1] === '') z.pop();
    z = z.join(',');
    if (!w) {                                // "Copy Registers From": the same registers of another slave is a link to the first job that has them (the engine's L<job>,<slave>[,every])
      s = first[k];
      if (s == null) first[k] = i;
      else if (jobs[s].uid != j.uid) { var l = 'L' + s + ',' + j.uid + (e !== '' ? ',' + e : ''); if (l.length < z.length) return l; }
    }
    pv = f;
    return z;
  });
  return ms + (single ? 's' : '') + (tr ? 't' : '') + (window._jg ? 'g' : '') + (window._jb ? 'b' : '') + (window._jd ? 'd' : '') + (o.length ? ' ' + o.concat(groups || []).join(';') : '');
}
// A job text saved while the engine runs is loaded by the engine within about a second (Live apply, src/modbus.c): "Active Now".
// Turning polling on or off, or an engine that is not running, needs a restart.
function jobsSet(text, on) {
  return valsGet().then(function (o) { return o.run && on; }, function () { return false; }).then(function (live) {
    return S('app_config.html', ' Application Setting', { modbuspoll_en: on ? 'on' : 'off', ModbusPoll_Time: text }).then(function (r) { return r ? ok({ effect: live ? 'live' : 'restart' }) : bad('save'); });
  });
}

// ---- device ----
function infoGet() {
  return Promise.all([R('sta_config.html'), R('ephy_config.html'), valsGet().catch(function () { return {}; })]).then(function (a) {
    return ok({ device_name: V(a[0], 'HN'), fw_version: a[2].fw || '', hw_version: V(a[0], 'hd_ver'), mac: a[2].mac || '', heap: 0 });
  });
}
function infoSet(b) { return S('sta_config.html', 'LAN', { HN: b.device_name }).then(function (r) { return r ? ok({ effect: 'restart' }) : bad('save'); }); }
function sysCmd(page, n) { return post(page, { CMD: 'SYS_CONF', GO: 'management.htm', CCMD: n }).then(function (r) { return r ? ok() : bad('failed'); }); }
function pwdSet(b) {
  return R('management.html').then(function (m) {
    if (V(m, 'SYSPS') !== b.current) return { status: 200, data: { ok: false, error: 'Current password is wrong' } };
    return S('management.html', 'SYS', { SYSPS: b['new'] }).then(function (r) { return r ? ok() : bad('save'); });
  });
}

var ROUTE = {
  'GET /api/config/network': netGet, 'POST /api/config/network': netSet, 'GET /api/config/eth': ethGet, 'POST /api/config/eth': ethSet, 'GET /api/config/uart': uartGet, 'POST /api/config/uart': uartSet,
  'GET /api/config/socket': sockGet, 'POST /api/config/socket': sockSet, 'GET /api/config/app': appGet, 'POST /api/config/app': appSet,
  'GET /api/config/jobs': jobsGet, 'GET /api/device/info': infoGet, 'POST /api/device/info': infoSet,
  'POST /api/device/reboot': function () { return sysCmd('restart.html', 0); }, 'POST /api/device/reset': function () { return sysCmd('load_factory.html', 1); },
  'POST /api/users/password': pwdSet
};
async function api(path, method, body) {
  var f = ROUTE[(method || 'GET') + ' ' + path];
  if (!f) return { status: 404, data: { ok: false } };
  try { return await f(body); } catch (e) { return bad(e); }
}
var PASS_XOR_KEY = 'AEI_KEY_2025XYZ!';       // the Rebus files hold passwords as hex XOR this key (PASS_XOR_KEY in the Rebus firmware)
function decryptPassword(h) { var o = '', i; if (!h || h.length % 2 || /[^0-9a-fA-F]/.test(h)) return h || ''; for (i = 0; i < h.length; i += 2) o += String.fromCharCode(parseInt(h.substr(i, 2), 16) ^ PASS_XOR_KEY.charCodeAt((i / 2) % PASS_XOR_KEY.length)); return o; }
function encryptPassword(s) { var o = '', i, c; for (i = 0; i < (s || '').length; i++) { c = (s.charCodeAt(i) & 255) ^ PASS_XOR_KEY.charCodeAt(i % PASS_XOR_KEY.length); o += (c < 16 ? '0' : '') + c.toString(16); } return o; }

// ---- Jobs and full-config export / import (same buttons and file formats as the Rebus page) ----
function saveJson(name, obj) {
  var a = document.createElement('a'), ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
  a.download = name + '_' + ts + '.json'; a.click(); URL.revokeObjectURL(a.href);
}
function readJsonFile(ev, st, then) {
  var f = ev.target.files[0]; if (!f) return;
  var r = new FileReader();
  r.onload = function (e) { ev.target.value = ''; var o; try { o = JSON.parse(e.target.result); } catch (x) { showSaveStatus(st, 'err', 'Invalid JSON file'); return; } then(o); };
  r.readAsText(f);
}
async function exportJobsOnly() {
  showSaveStatus('status_app_modbus', 'saving', 'Exporting jobs...');
  var res = await api('/api/config/jobs');
  if (res.status !== 200 || !Array.isArray(res.data)) return showSaveStatus('status_app_modbus', 'err', 'Export Failed');
  saveJson('rebus_modbus_jobs', { jobs: res.data });
  showSaveStatus('status_app_modbus', 'ok', 'Jobs Exported');
}
// jobs: [{uid,fc,addr,qty,type,interval,val,id,src}] -> one job text. A job with src follows the registers of job src (Copy Registers From).
// A file exported by the original Rebus firmware: a BATCH job holds its registers in sub[] and a job with linkedTo copies the registers of that job.
function rebusJobs(jobs) {
  if (!jobs.some(function (j) { return j.sub || j.linkedTo || j.batch != null; })) return jobs;
  var out = [], ids = {}, fol = [];
  jobs.forEach(function (j) {
    if (j.active === false) return;
    if (j.linkedTo && j.linkedTo != j.id) { fol.push(j); return; }
    var mine = [];
    (j.batch && Array.isArray(j.sub) ? j.sub.map(function (s) { return { fc: s.fc || j.fc, addr: s.off, qty: s.qty, type: s.type }; }) : [{ fc: j.fc, addr: j.addr != null ? j.addr : j.start, qty: j.qty, type: j.type, val: j.val }]).forEach(function (s) {
      s.id = out.length; s.uid = j.uid; s.interval = j.interval; mine.push(s.id); out.push(s);
    });
    ids[j.id] = mine;
  });
  fol.forEach(function (j) {
    (ids[j.linkedTo] || []).forEach(function (i) { if (out[i].fc <= 4) out.push({ id: out.length, uid: j.uid, fc: out[i].fc, addr: out[i].addr, qty: out[i].qty, type: out[i].type, interval: j.interval, src: i }); });
  });
  window._jm = jobs.some(function (j) { return j.batch; }) ? 'BATCH' : 'SINGLE';
  return out;
}
function jobsImportText(jobs) {
  jobs = rebusJobs(jobs);
  var lead = [], map = {}, g = {}, groups = [], i, j, n = 0;
  jobs.forEach(function (x, k) { if (x.src == null) { map[x.id != null ? x.id : k] = lead.length; lead.push({ uid: +x.uid || 1, fc: +x.fc || 3, addr: +x.addr || 0, qty: +x.qty || 1, type: x.type == null ? 9 : +x.type, interval: +x.interval || 1000, val: x.val }); } });
  jobs.forEach(function (x) {
    if (x.src == null) return;
    var s = map[x.src]; if (s == null) throw new Error('a job follows job ' + x.src + ', which is not in the file');
    for (i = s; i > 0 && lead[i - 1].uid == lead[s].uid; i--);
    for (j = s; j + 1 < lead.length && lead[j + 1].uid == lead[s].uid; j++);
    var iv = +x.interval || lead[s].interval, ev = iv == lead[s].interval ? '' : Math.max(1, Math.round(iv / 10)), k = i + '|' + ev, q = g[k];
    if (!q) { q = g[k] = { first: i, n: j - i + 1, ev: ev, uids: [] }; groups.push(q); }
    if (q.uids.indexOf(+x.uid) < 0) q.uids.push(+x.uid);
  });
  var ms = Math.max(10, parseInt($('a_interval').value) || 1000);   // the default interval of the page, as saveModbus does; one interval for every job replaces it
  if (lead.length && lead.every(function (x) { return x.interval == lead[0].interval; })) ms = lead[0].interval;
  groups.forEach(function (q) { q.uids.sort(function (a, b) { return a - b; }); n += q.uids.length * lead.slice(q.first, q.first + q.n).filter(function (x) { return x.fc <= 4; }).length; });
  var pk = document.getElementById('a_package'), t = jobsText(lead, Math.max(10, ms), window._jm == 'SINGLE', pk && pk.value == 'TRANSPARENT', groups.map(function (q) { return 'G' + q.first + ',' + q.n + ',' + q.ev + ',' + uidRuns(q.uids); }));
  if (t.length > JOBTEXT_MAX || lead.length + n > JOBS_MAX) throw new Error(t.length + ' of ' + JOBTEXT_MAX + ' characters, ' + (lead.length + n) + ' of ' + JOBS_MAX + ' jobs');
  return t;
}
async function jobsImport(jobs, polling) {
  var t = jobsImportText(jobs), res = await jobsSet(t, polling);
  if (!res.data.ok) throw new Error('Modbus Jobs failed');
  return res;
}
function loadJobsOnlyFile(ev) {
  readJsonFile(ev, 'status_app_modbus', async function (o) {
    var jobs = Array.isArray(o) ? o : Array.isArray(o.jobs) ? o.jobs : null;
    if (!jobs) return showSaveStatus('status_app_modbus', 'err', 'No "jobs" section found in file');
    if (!confirm('This will OVERWRITE all current Modbus Polling jobs on this device with ' + jobs.length + ' job(s) from the file. Continue?')) return;
    showSaveStatus('status_app_modbus', 'saving', 'Importing jobs...');
    try { var r = await jobsImport(jobs, !$('a_polling') || $('a_polling').value == 'YES'); showSaveStatus('status_app_modbus', 'ok', 'Jobs Imported', r.data.effect); await loadJobs(); }
    catch (e) { showSaveStatus('status_app_modbus', 'err', 'Import Failed: ' + e.message); }
  });
}
async function fetchFullConfig() {
  var r = await Promise.all(['network', 'uart', 'socket', 'app'].map(function (k) { return api('/api/config/' + k); }).concat([api('/api/device/info'), api('/api/config/jobs')]));
  if (r.some(function (x) { return x.status !== 200; })) throw new Error('read failed');
  return { _version: '1.1', _export_time: new Date().toISOString(), interface: 'WIFI', network: r[0].data, uart: r[1].data, socket: r[2].data, app: r[3].data, device: { device_name: r[4].data.device_name || '', interface: 'WIFI' }, jobs: r[5].data };
}
async function loadFullConfigToEditor() {
  showSaveStatus('status_full_config', 'saving', 'Loading...');
  try { $('full_config_json').value = JSON.stringify(await fetchFullConfig(), null, 2); setFullConfigApplyEnabled(false); showSaveStatus('status_full_config', 'ok', 'Loaded'); }
  catch (e) { showSaveStatus('status_full_config', 'err', 'Load Failed'); }
}
async function exportFullConfig() {
  showSaveStatus('status_full_config', 'saving', 'Exporting...');
  try { var c = await fetchFullConfig(); $('full_config_json').value = JSON.stringify(c, null, 2); saveJson('rebus_config', c); showSaveStatus('status_full_config', 'ok', 'Exported'); }
  catch (e) { showSaveStatus('status_full_config', 'err', 'Export Failed'); }
}
function setFullConfigApplyEnabled(on) { var b = $('full_config_apply_btn'); if (!b) return; b.disabled = !on; b.style.opacity = on ? '1' : '0.4'; b.style.cursor = on ? 'pointer' : 'not-allowed'; }
function toggleFullConfigEdit(on) { var t = $('full_config_json'); t.readOnly = !on; t.style.cursor = on ? 'text' : 'default'; if (!on) setFullConfigApplyEnabled(false); }
function loadFullConfigFile(ev) {
  readJsonFile(ev, 'status_full_config', function (o) { $('full_config_json').value = JSON.stringify(o, null, 2); setFullConfigApplyEnabled(true); showSaveStatus('status_full_config', 'ok', 'File loaded - click APPLY to push to device'); });
}
function copyFullConfig() { var t = $('full_config_json'); if (t && t.value) navigator.clipboard.writeText(t.value); }
async function applyFullConfig() {
  var t = $('full_config_json'), c, step = async function (name, path, body) { var r = await api(path, 'POST', body); if (r.status < 200 || r.status >= 300 || (r.data && r.data.ok === false)) throw new Error(name + ' failed'); };
  if (!t || !t.value.trim()) return;
  if (!confirm('CRITICAL: This will OVERWRITE ALL current settings on this device. The device will restart to apply changes. Continue?')) return;
  showSaveStatus('status_full_config', 'saving', 'Importing...');
  try {
    c = JSON.parse(t.value);
    ['network', 'uart', 'socket', 'app', 'jobs'].forEach(function (k) { if (!c[k]) throw new Error('Missing required config section: "' + k + '"'); });
    var net = Object.assign({}, c.network); if (net.sta_password_enc) net.sta_password = decryptPassword(net.sta_password_enc); if (net.ap_password_enc) net.ap_password = decryptPassword(net.ap_password_enc);
    showSaveStatus('status_full_config', 'saving', 'Importing... (network)'); await step('Network', '/api/config/network', net);
    showSaveStatus('status_full_config', 'saving', 'Importing... (UART)'); await step('UART', '/api/config/uart', c.uart);
    showSaveStatus('status_full_config', 'saving', 'Importing... (socket)'); await step('Socket', '/api/config/socket', c.socket);
    showSaveStatus('status_full_config', 'saving', 'Importing... (app)'); await step('App', '/api/config/app', c.app);
    if (c.device) { showSaveStatus('status_full_config', 'saving', 'Importing... (device)'); await step('Device Info', '/api/device/info', { device_name: c.device.device_name || '' }); }
    showSaveStatus('status_full_config', 'saving', 'Importing... (jobs)'); await jobsImport(c.jobs, c.app.polling !== false);
    showSaveStatus('status_full_config', 'ok', 'Import Success - Restarting...', 'restart');
    await api('/api/device/reboot', 'POST', {});
    setTimeout(function () { location.reload(); }, 12000);
  } catch (e) { showSaveStatus('status_full_config', 'err', 'Import Failed: ' + e.message); }
}

// ---- Modbus cards -> one job text (replaces the per-job upload of the original page) ----
var JOBTEXT_MAX = 255;                       // characters of the saved job text: the stock M2M_MODPOLLT keeps 255 (measured on the board 2026-12-16: 255 stored, 256 refused; docs/MODBUS.md)
async function saveModbus() {
  showSaveStatus('status_app_modbus', 'saving');
  var TY = { INT8: 0, INT16: 1, INT32: 2, INT64: 3, UINT8: 4, UINT16: 5, UINT32: 6, UINT64: 7, FLOAT16: 8, FLOAT32: 9, FLOAT64: 10 }, jobs = [], cards = document.querySelectorAll('.device-card'), single = false, ms = Math.max(10, parseInt($('a_interval').value) || 1000), gi = ms, same = $('a_same').value != 'NO', c, r, i, q;
  var range = {}, fol = [], err = '';
  for (i = 0; i < cards.length; i++) {
    c = cards[i];
    var iv = same ? gi : parseInt(c.querySelector('.d-interval').value) || gi, mode = c.querySelector('.d-mode').value == 'SINGLE';
    if (!i) single = mode;
    if (c.dataset.linkedTo) { fol.push({ src: c.dataset.linkedTo, uid: parseInt(c.querySelector('.d-uid').value), iv: iv, name: c.querySelector('.device-name-input').value }); continue; }   // a follower has no registers of its own
    var rows = c.querySelectorAll('tbody tr'), rg = range[c.id.replace('dev-', '')] = { first: jobs.length, n: rows.length, iv: iv, reads: 0, uids: {} };
    for (r = 0; r < rows.length; r++) {
      q = rows[r].querySelectorAll('input, select');
      jobs.push({ fc: +q[2].value, uid: +q[3].value, addr: +q[4].value, qty: +q[5].value, type: TY[q[6].value] == null ? 9 : TY[q[6].value], interval: iv, val: q[7].value });
      if (+q[2].value <= 4) rg.reads++;
      rg.uids[+q[3].value] = 1;
    }
  }
  // "Copy Registers From": one G token per followed device and interval, listing the Unit IDs that follow it
  var gk = {}, groups = [], extra = 0;
  fol.forEach(function (f) {
    var rg = range[f.src];
    if (!rg) { err = f.name + ': the device it follows is not above it'; return; }
    if (!(f.uid >= 1 && f.uid <= 247)) { err = f.name + ': Unit ID must be 1-247'; return; }
    if (rg.uids[f.uid]) { err = f.name + ': Unit ID ' + f.uid + ' is also the Unit ID of the device it follows'; return; }
    if (!rg.reads) { err = f.name + ': the device it follows has no read register'; return; }
    var ev = f.iv == rg.iv ? '' : Math.max(1, Math.round(f.iv / 10)), k = f.src + '|' + ev, g = gk[k];
    if (!g) { g = gk[k] = { first: rg.first, n: rg.n, ev: ev, uids: [] }; groups.push(g); }
    if (g.uids.indexOf(f.uid) >= 0) { err = f.name + ': another device that follows the same registers has Unit ID ' + f.uid; return; }
    g.uids.push(f.uid); extra += rg.reads;
  });
  if (jobs.length && jobs.every(function (j) { return j.interval == jobs[0].interval; })) ms = jobs[0].interval;   // every job has the same interval: it is the default, so no job repeats it (4 characters a job of the 255)
  var lv = document.getElementById('a_live'); if (lv) window._jb = lv.value == 'BLOCKED';
  var pk = document.getElementById('a_package'), t = err ? '' : jobsText(jobs, ms || 1000, single, pk && pk.value == 'TRANSPARENT', groups.map(function (g) { return 'G' + g.first + ',' + g.n + ',' + g.ev + ',' + uidRuns(g.uids); })), bd = document.getElementById('a_polling'), res;
  if (err) res = { data: { ok: false } }, showSaveStatus('status_app_modbus', 'err', err);
  else if (t.length > JOBTEXT_MAX || jobs.length + extra > JOBS_MAX) res = { data: { ok: false } }, showSaveStatus('status_app_modbus', 'err', t.length + ' of ' + JOBTEXT_MAX + ' characters, ' + (jobs.length + extra) + ' of ' + JOBS_MAX + ' jobs');
  else {
    res = await jobsSet(t, !bd || bd.value == 'YES').then(function (x) { return x; }, bad);
    showSaveStatus('status_app_modbus', res.data.ok ? 'ok' : 'err', 'Jobs Saved', res.data.effect);
  }
  if (res.data.ok) clearDirty('app_modbus');
}

// ---- Wi-Fi scan: GET site_survey.html; the handler scans and prints one table row per network ----
// The stock survey prints an SSID with non-ASCII bytes as 0x<hex> (and cuts it at 14 bytes, maybe inside a character): show it as UTF-8 text
function ssidText(s) {
  if (!/^0x([0-9a-f]{2})+$/i.test(s)) return s;
  var b = new Uint8Array(s.length / 2 - 1);
  for (var i = 0; i < b.length; i++) b[i] = parseInt(s.substr(2 + 2 * i, 2), 16);
  return new TextDecoder().decode(b).replace(/\uFFFD+$/, '');
}
function scanParse(t) {
  var rows = t.split(/<tr>/i).slice(1), out = [];
  rows.forEach(function (r) {
    var c = r.match(/<td[^>]*>([\s\S]*?)<\/td>/gi), a = /selectedSSIDChange\(this\.value,'([^']*)','([^']*)',(\d+),'([^']*)','([^']*)'\)/.exec(r), v = /value="([^"]*)"/.exec(r);
    if (!a || !c || c.length < 7) return;
    var tx = c.map(function (x) { return x.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, '').trim(); }), au = a[5] == 'OPEN' ? 0 : 3;
    var mac = (a[1].length == 12 ? a[1].replace(/(..)(?!$)/g, '$1:') : a[1]).toLowerCase();    // the click handler has the MAC without colons; the table cell has them
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) return;           // the survey also lists a dummy row whose BSSID is the word BSSID
    out.push({ ssid: ssidText(v ? v[1] : tx[1]), bssid: mac, rssi: Math.round((parseInt(tx[3]) || 0) / 2 - 100), ch: +a[3], auth: au, sec: ({ OPEN: 'OPEN', SHARED: 'WPA_PSK', WPAPSK: 'WPA_PSK', WPA2PSK: 'WPA2_PSK', WPA3SAE: 'WPA3_SAE', WPA3MIX: 'WPA3_WPA2_MIXED' })[a[5]] || 'WPA2_PSK' });
  });
  return out;
}
function scanWifi(source) {
  currentScanSource = source;
  document.querySelectorAll('.scan-btn').forEach(function (b) { b.innerText = 'SCANNING…'; b.disabled = true; });
  return doScan().then(function () { openWifiModal(); });
}
function doScan() {
  var lb = document.getElementById('wifiListBody');
  if (lb) lb.innerHTML = '<div style="padding:20px;text-align:center;color:#888;">Scanning…</div>';
  // The survey answers while the radio is still scanning: the first read has few networks and 0% for most. Read twice, 3 s apart, keep the best signal per BSSID.
  var pass = function () { return G('site_survey.html').then(scanParse, function () { return []; }); };
  return pass().then(function (a) {
    return new Promise(function (ok) { setTimeout(ok, 3000); }).then(pass).then(function (b) {
      var best = {};
      a.concat(b).forEach(function (n) { if (!best[n.bssid] || n.rssi > best[n.bssid].rssi || (n.ssid && !best[n.bssid].ssid)) best[n.bssid] = n; });
      _wsScanNets = Object.keys(best).map(function (k) { return best[k]; });
    });
  })
    .then(function () { document.querySelectorAll('.scan-btn').forEach(function (b) { b.innerText = 'SCAN'; b.disabled = false; }); renderWifiList(); });
}
function refreshWifiList() { doScan(); }
function updateMqttDeviceDropdowns() { }

// ---- engine values and Power Meter reset: /EN/vals.html (handler in the flash code, reads the engine's RAM; see src/uipage.c) ----
// lines: E (engine not running) | R,seq,unit,result | J,id,unit,type,ok,hex (value bytes little-endian; id = job index + 1)
function valsParse(t) {
  var o = { run: true, jobs: [], r: null, peers: [], conns: [], clients: [] };
  t.split('\n').forEach(function (l) {
    var x = l.split(',');
    if (l == 'E') o.run = false;
    else if (x[0] == 'M') o.mac = x[1].replace(/(..)(?!$)/g, '$1:').toUpperCase();
    else if (x[0] == 'I') o.ip = x[1];
    else if (x[0] == 'V') o.fw = x[1];
    else if (x[0] == 'U') o.up = +x[1];
    else if (l == 'P') o.pend = true;               // the saved job text is not the one the engine runs
    else if (x[0] == 'D') {                      // a Discovery peer: age, then name|mac|fw|lat|lon|port|ip (the peer's beacon)
      var f = x.slice(2).join(',').split('|');
      if (f.length > 6) o.peers.push({ age: +x[1], name: f[0], mac: (f[1] || '').replace(/(..)(?!$)/g, '$1:').toUpperCase(), fw: f[2], lat: +f[3] || 0, lon: +f[4] || 0, port: +f[5] || 80, ip: f[6] });
    }
    else if (x[0] == 'C' && x.length > 7) o.conns.push({ kind: x[1], fd: +x[2], ip: x[3] == '0' ? '' : x[3], port: +x[4], rx: +x[5], tx: +x[6], age: +x[7] });   // Connection Monitor (conmon.js)
    else if (x[0] == 'A') o.acl = l.slice(2);       // UDP server access control: the saved setting (udpacl.c)
    else if (x[0] == 'Q' && x.length > 7) o.clients.push({ slot: +x[1], ip: x[2], port: +x[3], rx: +x[4], tx: +x[5], age: +x[6], rev: x[7] == '1' });   // one client slot of it
    else if (x[0] == 'R') o.r = { seq: +x[1], unit: +x[2], res: +x[3] };
    else if (x[0] == 'J' && x.length > 5) o.jobs.push({ id: +x[1], unit: +x[2], type: +x[3], ok: x[4] == '1', hex: x[5] });
  });
  return o;
}
function valDecode(type, hex) {
  var n = hex.length / 2, b = new Uint8Array(8), i, dv;
  for (i = 0; i < n; i++) b[i] = parseInt(hex.substr(2 * i, 2), 16);
  dv = new DataView(b.buffer);
  switch (type) {
    case 0: return dv.getInt8(0); case 1: return dv.getInt16(0, true); case 2: return dv.getInt32(0, true); case 3: return dv.getBigInt64(0, true).toString();
    case 4: return dv.getUint8(0); case 5: return dv.getUint16(0, true); case 6: return dv.getUint32(0, true); case 7: return dv.getBigUint64(0, true).toString();
    case 8: var h = dv.getUint16(0, true), e = h >> 10 & 31, f = h & 1023, v = e == 0 ? f * Math.pow(2, -24) : e == 31 ? (f ? NaN : Infinity) : (1 + f / 1024) * Math.pow(2, e - 15);
      return (h & 0x8000 ? -v : v).toFixed(4);
    case 9: return dv.getFloat32(0, true).toFixed(4); case 10: return dv.getFloat64(0, true).toFixed(6);
  }
  return '--';
}
function valsGet() { return G('vals.html').then(valsParse); }
var _lvTimer;
var _lvBusy;
function loadVals() {
  var m = $('lv_msg');
  if (_lvBusy) return _lvBusy;                  // the last read has not come back: skip this tick, never pile requests up on the board
  return _lvBusy = valsGet().then(function (o) {
    if (!o.run) { if (m) m.textContent = 'Polling engine is not running (no job saved, polling off, or restart needed)'; return; }
    o.jobs.forEach(function (j) {
      document.querySelectorAll('.reg-id-input').forEach(function (inp) {
        if (parseInt(inp.value) !== j.id - 1) return;          // the card id of a loaded job is its index; the packet id is index + 1 (a follower: the id of its source job)
        var row = inp.closest('tr'), u = row && row.querySelectorAll('input, select')[3], v = row && row.querySelector('td:nth-last-child(2) input');
        if (!u || +u.value !== j.unit) return;                  // a follower has the register ids of the device it follows, under its own unit id
        if (v) v.value = j.ok ? valDecode(j.type, j.hex) : '--';
      });
    });
    if (o.pend) { setRestartPending(true, true); if (m) m.textContent = 'Saved job text is not running yet: restart needed'; return; }
    if (m) m.textContent = 'Updated ' + new Date().toLocaleTimeString();
  }, function () { if (m) m.textContent = 'Could not read the values'; }).then(function () { _lvBusy = 0; });
}
function liveValues() {
  clearInterval(_lvTimer); var s = +$('lv_every').value;
  if (s) { loadVals(); _lvTimer = setInterval(loadVals, s * 1000); }
}
var PMRES = { 1: 'Reset sent and confirmed', 2: 'No reply from the unit', 3: 'The meter refused the semaphore read', 4: 'The reset write was not confirmed', 5: 'Not allowed: turn on Allow External Reset and save' };
// the panel settings are one stock setting, SYS_RM_IP ("unit.brand.model.allow", four numbers); the engine reads it at every request, so they are live
function pmCfg(m) { var p = (V(m, 'RMIP') || '').split('.'); return { unit: +p[0] || 1, brand: +p[1] || 0, model: +p[2] || 0, allow: +p[3] == 1 }; }
function togglePowerMeterVisibility() { var g = $('grp_power_meter'), m = $('c_proto'); if (g) g.style.display = m && m.value == 'MODBUS_RTU_TCP' ? 'none' : ''; }   // not in the Modbus RTU <-> TCP bridge mode
function togglePmApi() {
  var on = $('pm_allow').checked, i = $('grp_pm_api_info'), id = 0x01090100, u = parseInt($('pm_unit').value) || 1;
  i.style.display = on ? 'block' : 'none';
  i.textContent = 'API (same login as this page): start a reset with the next sequence number n (1-255, different from the last one):\n  curl -u user:pass -d "CMD= Application Setting" -d "GO=app_config.html" -d "SET0=' + id + '=<n*256+' + u + '>" http://' + location.host + '/EN/do_cmd.html\nThe result is the line R,<n>,' + u + ',<code> of http://' + location.host + '/EN/vals.html (1 done, 2 no reply, 3 refused, 4 not confirmed, 5 not allowed).';
}
async function pmLoad() {
  delete W['app_config.html'];
  try {
    var c = pmCfg(await R('app_config.html'));
    $('pm_unit').value = c.unit; $('pm_brand').value = c.brand; $('pm_model').value = c.model; $('pm_allow').checked = c.allow;
    window._pmAllow = c.allow; $('pm_reset_btn').disabled = !c.allow; togglePmApi();
  } catch (e) { $('pm_msg').textContent = 'Could not read the settings'; }
}
async function pmSave() {
  var u = parseInt($('pm_unit').value);
  if (!(u >= 1 && u <= 247)) { $('pm_msg').textContent = 'Unit ID 1-247'; return false; }
  showSaveStatus('status_pm', 'saving');
  var ip = u + '.' + $('pm_brand').value + '.' + $('pm_model').value + '.' + ($('pm_allow').checked ? 1 : 0), r = await S('app_config.html', ' Application Setting', { RMIP: ip });
  showSaveStatus('status_pm', r ? 'ok' : 'err', 'Saved', 'live');
  if (r) { window._pmAllow = $('pm_allow').checked; $('pm_reset_btn').disabled = !window._pmAllow; togglePmApi(); }
  return r;
}
async function pmReset() {
  var m = $('pm_msg'), u = parseInt($('pm_unit').value);
  if (!(u >= 1 && u <= 247)) { m.textContent = 'Unit ID 1-247'; return; }
  if (!window._pmAllow) { m.textContent = PMRES[5]; return; }
  if (!confirm('Reset the energy (Wh) of unit ' + u + '? This cannot be undone.')) return;
  m.textContent = 'Sending...';
  try {
    delete W['app_config.html'];
    var cur = parseInt(V(await R('app_config.html'), 'RMPORT')) || 0, seq = (cur >> 8) % 255 + 1;   // 1..255, never the same as before
    if (!(await S('app_config.html', ' Application Setting', { RMPORT: String(seq * 256 + u) }))) { m.textContent = 'Could not send the request'; return; }
    for (var i = 0; i < 15; i++) {                                  // the engine looks about once a second
      await new Promise(function (r) { setTimeout(r, 1000); });
      var o = await valsGet();
      if (!o.run) { m.textContent = 'The engine is not running (restart the board once after flashing)'; return; }
      if (o.r && o.r.seq == seq && o.r.res > 0) { m.textContent = (PMRES[o.r.res] || 'Result ' + o.r.res) + ' (unit ' + u + ')'; return; }
    }
    m.textContent = 'No answer from the engine';
  } catch (e) { m.textContent = 'Failed: ' + e; }
}

// ---- logout: the board uses the browser's Basic login, so the page sends a request with wrong credentials (the browser forgets the real ones), then reloads and is asked again ----
function logout() {
  if (!confirm('Confirm Logout?')) return;
  var x = new XMLHttpRequest();
  x.open('GET', '/EN/management.html', true, 'logout', 'logout');
  x.onloadend = function () { location.replace('/'); };
  x.send();
}
