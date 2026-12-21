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

// ---- Modbus polling: the jobs live in the job image in the board's own flash sector (src/jobs.h, src/jobs_up.c); the switch is the stock setting modbuspoll_en ----
var JOBS_MAX = 900;                          // jobs in the board's table (src/jobs.h)
var JIMG_MAX = 4096;                         // bytes of the image (one flash sector)
function mbCrc(b, s, e) { var c = 0xffff, i, k; for (i = s; i < e; i++) { c ^= b[i]; for (k = 0; k < 8; k++) c = c & 1 ? c >> 1 ^ 0xa001 : c >> 1; } return c; }
// The job image (layout in src/jobs.h): "JBIN", crc u16, seq u16, ms u16, flags u8, next u8, bloblen u16, the Rebus blob (packJobsBinary), then next x 14 bytes (write jobs).
// jobs: [{uid,fc,addr,qty,type,interval(ms),val,src}]; src = index of the job a "Copy Registers From" job follows. o: {ms, single, tr, gw, blk, dbg}.
// The board lists the jobs as: the reads of each (slave, interval) in the order of their first job, then the followers, then the writes; the register id of a read is its place in that list + 1.
// Returns {img, n (jobs on the board), order (flat index -> place)}; throws an Error when it does not fit.
function jimgBuild(jobs, o) {
  var bat = [], bk = {}, of = [], fol = [], wr = [], pos = [], link = [], lk = {}, p = 0, i, k;
  jobs.forEach(function (j, i) {
    if (j.src != null) { fol.push(i); return; }
    if (j.fc > 4) { wr.push(i); return; }
    k = j.uid + '|' + j.interval; if (!bk[k]) { bk[k] = { batch: 1, id: bat.length + 1, uid: j.uid, interval: j.interval, ix: [] }; bat.push(bk[k]); }
    bk[k].ix.push(i); of[i] = bk[k];
  });
  bat.forEach(function (b) { b.ix.forEach(function (i) { pos[i] = p++; }); });
  fol.forEach(function (i) {
    var s = jobs[i].src, b = of[s]; if (!b) throw new Error('a job follows job ' + s + ', which is not a read job of its own');
    k = jobs[i].uid + '|' + jobs[i].interval + '|' + b.id;
    if (!lk[k]) { lk[k] = { batch: 1, id: 0, uid: jobs[i].uid, interval: jobs[i].interval, linkedTo: b.id, base: p }; link.push(lk[k]); p += b.ix.length; }
  });
  var ents = bat.map(function (b) {
    var f = jobs[b.ix[0]], st = Math.min.apply(null, b.ix.map(function (i) { return jobs[i].addr; }));
    return { batch: 1, id: b.id, interval: b.interval, uid: b.uid, fc: f.fc, start: st, qty: f.qty, sub: b.ix.map(function (i) { var j = jobs[i]; return { id: pos[i] + 1, off: j.addr - st, qty: j.qty, type: j.type, fc: j.fc }; }) };
  });
  link.forEach(function (l, n) { l.id = bat.length + 1 + n; l.fc = 3; l.start = 0; ents.push(l); });
  fol.forEach(function (i) { var b = of[jobs[i].src]; pos[i] = lk[jobs[i].uid + '|' + jobs[i].interval + '|' + b.id].base + b.ix.indexOf(jobs[i].src); });
  wr.forEach(function (i) { pos[i] = p++; });
  if (p > JOBS_MAX) throw new Error(p + ' of ' + JOBS_MAX + ' jobs');
  var blob = packJobsBinary(ents), n = wr.length, len = 14 + blob.length + 14 * n;
  if (len > JIMG_MAX) throw new Error(len + ' of ' + JIMG_MAX + ' bytes');
  var im = new Uint8Array(len), u = function (a, v, c) { for (var k = 0; k < c; k++) im[a + k] = v >>> 8 * k & 255; };
  im.set([74, 66, 73, 78]); window._jseq = ((window._jseq || 0) + 1 + Math.floor(Math.random() * 65000)) & 0xffff;
  u(6, window._jseq, 2); u(8, Math.min(65535, o.ms), 2); im[10] = (o.single ? 1 : 0) | (o.tr ? 2 : 0) | (o.gw ? 4 : 0) | (o.blk ? 8 : 0) | (o.dbg ? 16 : 0); im[11] = n; u(12, blob.length, 2); im.set(blob, 14);
  wr.forEach(function (i, k) { var j = jobs[i], a = 14 + blob.length + 14 * k; im[a] = j.uid; im[a + 1] = j.fc; u(a + 2, j.addr, 2); u(a + 4, j.qty, 2); im[a + 6] = j.type == null ? 5 : j.type; im[a + 7] = j.live ? 1 : 0; u(a + 8, Math.min(65535, j.interval || o.ms), 2); u(a + 10, Number(j.val) || 0, 4); });
  u(4, mbCrc(im, 6, len), 2);
  return { img: im, n: p, order: pos };
}
// The image back to the page's jobs; null when it is not a valid image (no jobs saved yet, a half written sector).
function jimgParse(b) {
  var le = function (a, c) { var v = 0, k; for (k = 0; k < c; k++) v += b[a + k] * Math.pow(2, 8 * k); return v; };
  if (!b || b.length < 14 || b[0] != 74 || b[1] != 66 || b[2] != 73 || b[3] != 78) return null;
  var bl = le(12, 2), len = 14 + bl + 14 * b[11]; if (len > b.length || len > JIMG_MAX || mbCrc(b, 6, len) != le(4, 2)) return null;
  var ents = unpackJobsBinary(b.subarray(14, 14 + bl)), out = [], bs = {}, i, j, k;
  if (!ents) return null;
  ents.forEach(function (e) {
    if (!e.batch) { out.push({ uid: e.uid, fc: e.fc, addr: e.addr, qty: e.qty, type: e.type, interval: e.interval }); return; }
    if (e.linkedTo) return;
    bs[e.id] = []; e.sub.forEach(function (s) { bs[e.id].push(out.length); out.push({ uid: e.uid, fc: s.fc, addr: e.start + s.off, qty: s.qty, type: s.type, interval: e.interval }); });
  });
  ents.forEach(function (e) {
    if (e.batch && e.linkedTo && bs[e.linkedTo]) bs[e.linkedTo].forEach(function (s) { var o = out[s]; out.push({ uid: e.uid, fc: o.fc, addr: o.addr, qty: o.qty, type: o.type, interval: e.interval, src: s }); });
  });
  for (k = 0; k < b[11]; k++) { var a = 14 + bl + 14 * k, w = { uid: b[a], fc: b[a + 1], addr: le(a + 2, 2), qty: le(a + 4, 2), type: b[a + 6], interval: le(a + 8, 2) || le(8, 2), val: String(le(a + 10, 4)) }; if (b[a + 7]) w.live = 1; out.push(w); }
  out.forEach(function (j, i) { j.id = i; });
  var f = b[10];
  return { ms: le(8, 2), single: !!(f & 1), tr: !!(f & 2), gw: !!(f & 4), blk: !!(f & 8), dbg: !!(f & 16), jobs: out };
}
function jimgGet() {
  return fetch('/EN/jobs.html', { cache: 'no-store' }).then(function (r) { return r.ok ? r.arrayBuffer() : new ArrayBuffer(0); }).then(function (a) {
    return jimgParse(new Uint8Array(a)) || { ms: 200, single: false, tr: false, gw: false, blk: false, dbg: false, jobs: [] };
  });
}
function appGet() {
  return Promise.all([R('app_config.html'), jimgGet()]).then(function (a) {
    var t = a[1], on = V(a[0], 'modbuspoll_en') == 'on';
    return ok({ app_mode: !on ? 0 : t.gw ? 1 : 2, polling: on, send_method: t.tr ? 1 : 0, interval: t.ms, same_interval: t.jobs.every(function (j) { return j.interval == t.ms; }) ? 1 : 0 });
  });
}
function appSet(b) {
  return S('app_config.html', ' Application Setting', { modbuspoll_en: b.polling ? 'on' : 'off' }).then(function (r) { return r ? ok({ effect: 'restart' }) : bad('save'); });
}
function jobsGet() { return jimgGet().then(function (t) { window._jm = t.single ? 'SINGLE' : 'BATCH'; window._jg = t.gw; window._jb = t.blk; window._jd = t.dbg; var lv = document.getElementById('a_live'); if (lv) lv.value = t.blk ? 'BLOCKED' : 'ALLOWED'; return { status: 200, data: t.jobs }; }); }
// ---- Binary jobs: the Rebus format, byte for byte (packJobsBinary in the Rebus script.js, apply_jobs_binary in its webserver.h, src/jobs.h job_load_bin here) ----
// jobs: [{batch,id,name,interval(ms),  single: device_id,device_name,uid,fc,addr,qty,type  |  batch: uid,fc,start,independentPoll,copy_register|linkedTo,sub:[{id,name,off,qty,type,fc}]}]
function packJobsBinary(jobs) {
  var b = [], u8 = function (v) { b.push(v & 255); }, u16 = function (v) { u8(v); u8(v >> 8); }, u32 = function (v) { u16(v); u16(v >>> 16); },
      str = function (x) { var e = unescape(encodeURIComponent(String(x || '').slice(0, 10))); u8(e.length); for (var i = 0; i < e.length; i++) b.push(e.charCodeAt(i)); };   // UTF-8 without TextEncoder (the PC tests run in jsdom)
  u16(jobs.length);
  jobs.forEach(function (j) {
    u8(j.batch ? 1 : 0); u16(j.id || 0); str(j.name); u32(j.interval || 1000);
    if (!j.batch) { u16(j.device_id || 0); str(j.device_name); u8(j.uid || 1); u8(j.fc || 3); u16(j.addr || 0); u16(j.qty || 1); u8(j.type == null ? 5 : j.type); return; }
    var cr = j.copy_register || j.linkedTo || 0, sub = cr ? [] : j.sub || [];
    u8(j.uid || 1); u8(j.fc || 3); u16(j.start || 0); u16(cr || j.qty || 0); u16(sub.length); u8(j.independentPoll ? 1 : 0);   // a link: regs 0, qty = the id of the device it follows
    sub.forEach(function (s) { u16(s.id || 0); str(s.name); u16(s.off || 0); u16(s.qty || 1); u8(s.type == null ? 5 : s.type); u8(s.fc || j.fc || 3); });
  });
  return new Uint8Array(b);
}
// The same bytes back to job objects (what the board keeps is this blob; the page shows and exports it). Returns null for a damaged blob.
function unpackJobsBinary(buf) {
  var p = 0, bad = false, u8 = function () { if (p + 1 > buf.length) { bad = true; return 0; } return buf[p++]; }, u16 = function () { return u8() | u8() << 8; }, u32 = function () { return (u16() | u16() << 16) >>> 0; },
      str = function () { var n = u8(), s = ''; if (p + n > buf.length) { bad = true; return ''; } s = String.fromCharCode.apply(null, buf.subarray(p, p + n)); p += n; try { return decodeURIComponent(escape(s)); } catch (e) { return s; } }, out = [], n = u16();
  for (var i = 0; i < n && !bad; i++) {
    var j = { batch: !!u8(), id: u16(), name: str(), interval: u32() };
    if (!j.batch) { j.device_id = u16(); j.device_name = str(); j.uid = u8(); j.fc = u8(); j.addr = u16(); j.qty = u16(); j.type = u8(); }
    else {
      j.uid = u8(); j.fc = u8(); j.start = u16(); var q = u16(), r = u16(); j.independentPoll = !!u8(); j.sub = [];
      if (!r && q) j.copy_register = j.linkedTo = q; else { j.qty = q; for (var k = 0; k < r && !bad; k++) j.sub.push({ id: u16(), name: str(), off: u16(), qty: u16(), type: u8(), fc: u8() }); }
    }
    out.push(j);
  }
  return bad ? null : out;
}
// Post the image (multipart field "jobs", command JOBS_BIN, src/jobs_up.c), read it back to see it is the one that was sent, then the stock polling switch.
// A job image that the engine runs is loaded within about a second (Live apply, src/modbus.c): "Active Now". Turning polling on or off, or an engine that is not running, needs a restart.
async function jobsSet(img, on) {
  var live = await valsGet().then(function (o) { return o.run && on; }, function () { return false; }), bd = 'jb' + Date.now().toString(36);
  var enc = function (t) { var o = [], i; for (i = 0; i < t.length; i++) o.push(t.charCodeAt(i)); return o; };    // multipart body by hand: the same bytes in every browser and in the PC tests
  var body = enc('--' + bd + '\r\nContent-Disposition: form-data; name="CMD"\r\n\r\nJOBS_BIN\r\n--' + bd + '\r\nContent-Disposition: form-data; name="GO"\r\n\r\napp_config.html\r\n--' + bd + '\r\nContent-Disposition: form-data; name="jobs"; filename="jobs.bin"\r\nContent-Type: application/octet-stream\r\n\r\n')
    .concat(Array.prototype.slice.call(img), enc('\r\n--' + bd + '--\r\n'));
  await fetch('/EN/do_cmd.html?CMD=JOBS_BIN&GO=app_config.html', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + bd }, body: new Uint8Array(body) }).catch(function () { });
  var back = await fetch('/EN/jobs.html', { cache: 'no-store' }).then(function (r) { return r.ok ? r.arrayBuffer() : new ArrayBuffer(0); }, function () { return new ArrayBuffer(0); });
  back = new Uint8Array(back);
  if (back.length != img.length || img.some(function (v, i) { return back[i] != v; })) return bad('save');
  var r = await S('app_config.html', ' Application Setting', { modbuspoll_en: on ? 'on' : 'off' });
  return r ? ok({ effect: live ? 'live' : 'restart' }) : bad('save');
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
function jobsImportImage(jobs) {
  jobs = rebusJobs(jobs);
  var map = {}, flat = jobs.map(function (x, k) { map[x.id != null ? x.id : k] = k; return { uid: +x.uid || 1, fc: +x.fc || 3, addr: +x.addr || 0, qty: +x.qty || 1, type: x.type == null ? 9 : +x.type, interval: +x.interval || 1000, val: x.val, src: x.src }; });
  flat.forEach(function (x) { if (x.src != null) { if (map[x.src] == null) throw new Error('a job follows job ' + x.src + ', which is not in the file'); x.src = map[x.src]; } });
  var ms = Math.max(10, parseInt($('a_interval').value) || 1000);   // the default interval of the page, as saveModbus does; one interval for every job replaces it
  if (flat.length && flat.every(function (x) { return x.interval == flat[0].interval; })) ms = flat[0].interval;
  var pk = document.getElementById('a_package');
  return jimgBuild(flat, { ms: Math.max(10, ms), single: window._jm == 'SINGLE', tr: pk && pk.value == 'TRANSPARENT', gw: window._jg, blk: window._jb, dbg: window._jd }).img;
}
async function jobsImport(jobs, polling) {
  var res = await jobsSet(jobsImportImage(jobs), polling);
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
async function saveModbus(dry) {
  if (!dry) showSaveStatus('status_app_modbus', 'saving');
  var TY = { INT8: 0, INT16: 1, INT32: 2, INT64: 3, UINT8: 4, UINT16: 5, UINT32: 6, UINT64: 7, FLOAT16: 8, FLOAT32: 9, FLOAT64: 10 }, jobs = [], cards = document.querySelectorAll('.device-card'), single = false, ms = Math.max(10, parseInt($('a_interval').value) || 1000), gi = ms, same = $('a_same').value != 'NO', c, r, i, q;
  var range = {}, fol = [], flw = [], err = '';
  for (i = 0; i < cards.length; i++) {
    c = cards[i];
    var iv = same ? gi : parseInt(c.querySelector('.d-interval').value) || gi, mode = c.querySelector('.d-mode').value == 'SINGLE';
    if (!i) single = mode;
    if (c.dataset.linkedTo) { fol.push({ src: c.dataset.linkedTo, uid: parseInt(c.querySelector('.d-uid').value), iv: iv, name: c.querySelector('.device-name-input').value }); continue; }   // a follower has no registers of its own
    var rows = c.querySelectorAll('tbody tr'), rg = range[c.id.replace('dev-', '')] = { first: jobs.length, n: rows.length, iv: iv, reads: 0, uids: {}, fu: {} };
    for (r = 0; r < rows.length; r++) {
      q = rows[r].querySelectorAll('input, select');
      jobs.push({ fc: +q[2].value, uid: +q[3].value, addr: +q[4].value, qty: +q[5].value, type: TY[q[6].value] == null ? 9 : TY[q[6].value], interval: iv, val: q[7].value });
      if (+q[2].value <= 4) rg.reads++;
      rg.uids[+q[3].value] = 1;
    }
  }
  // "Copy Registers From": a follower is the read jobs of the device it follows again, under its own Unit ID (one link in the image)
  fol.forEach(function (f) {
    var rg = range[f.src];
    if (!rg) { err = f.name + ': the device it follows is not above it'; return; }
    if (!(f.uid >= 1 && f.uid <= 247)) { err = f.name + ': Unit ID must be 1-247'; return; }
    if (rg.uids[f.uid]) { err = f.name + ': Unit ID ' + f.uid + ' is also the Unit ID of the device it follows'; return; }
    if (!rg.reads) { err = f.name + ': the device it follows has no read register'; return; }
    if (rg.fu[f.uid]) { err = f.name + ': another device that follows the same registers has Unit ID ' + f.uid; return; }
    rg.fu[f.uid] = 1;
    for (var k = rg.first; k < rg.first + rg.n; k++) if (jobs[k].fc <= 4) flw.push({ uid: f.uid, fc: jobs[k].fc, addr: jobs[k].addr, qty: jobs[k].qty, type: jobs[k].type, interval: f.iv, src: k });
  });
  var all = jobs.concat(flw);
  if (jobs.length && jobs.every(function (j) { return j.interval == jobs[0].interval; })) ms = jobs[0].interval;   // every job has the same interval: it is the default
  var lv = document.getElementById('a_live'); if (lv) window._jb = lv.value == 'BLOCKED';
  var pk = document.getElementById('a_package'), bd = document.getElementById('a_polling'), res, im = null;
  if (!err) try { im = jimgBuild(all, { ms: ms || 1000, single: single, tr: pk && pk.value == 'TRANSPARENT', gw: window._jg, blk: window._jb, dbg: window._jd }); } catch (e) { err = e.message; }
  if (dry) return { len: im ? im.img.length : JIMG_MAX + 1, n: im ? im.n : all.length, err: err };   // capacity bar: only measure
  if (err) res = { data: { ok: false } }, showSaveStatus('status_app_modbus', 'err', err);
  else {
    res = await jobsSet(im.img, !bd || bd.value == 'YES').then(function (x) { return x; }, bad);
    showSaveStatus('status_app_modbus', res.data.ok ? 'ok' : 'err', 'Jobs Saved', res.data.effect);
  }
  if (res.data.ok) clearDirty('app_modbus');
}

// Capacity bar (Rebus "Capacity Usage"): the real limits here are the 4096 bytes of the job image and the 900 jobs of the table
var _capT = 0;
function updateModbusCapacityBar() {
  var bar = $('modbus_capacity_bar'); if (!bar) return;
  saveModbus(true).then(function (o) { return o; }, function (e) { return { len: JIMG_MAX + 1, n: 0, over: e.message }; }).then(function (o) {
    var pct = Math.min(100, Math.max(o.len / JIMG_MAX, o.n / JOBS_MAX) * 100);
    bar.style.width = pct.toFixed(1) + '%'; bar.style.background = pct >= 100 ? 'var(--danger-color)' : pct > 80 ? '#e67e22' : '#27ae60';
    $('modbus_capacity_usage').textContent = o.over ? o.over : o.len + ' / ' + JIMG_MAX + ' bytes of jobs, ' + o.n + ' / ' + JOBS_MAX + ' jobs';
    $('modbus_capacity_pct').textContent = pct.toFixed(1) + '%';
    $('modbus_capacity_full_badge').style.display = pct >= 100 ? 'block' : 'none';
  });
}
['input', 'change', 'click'].forEach(function (ev) { document.addEventListener(ev, function () { clearTimeout(_capT); _capT = setTimeout(updateModbusCapacityBar, 300); }); });
[1500, 4000, 8000].forEach(function (t) { setTimeout(updateModbusCapacityBar, t); });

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
