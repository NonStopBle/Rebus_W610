/* Stock settings that the Rebus page has no rows for: Low Level extras (485, baud adaptive, 485 switch, Data Transfor Mode), Httpdclient mode,
   Device Management (timeout reboot, reboot time, remote upgrade, remote monitor) and Port mapping (UPnP). One declarative table, one saver.
   Row: [key, label, kind, options, extra]  kind: sel [[value,text]...] | txt [maxlen] | num [min,max] | area [maxlen];  extra: {dep:[key,value], pg, cmd, id, alias, desc}
   Every row reads and writes through the shim of w610.js (R / S), so they are the same ids the stock pages post. */
var ON = [['off', 'Disable'], ['on', 'Enable']], OO = [['off', 'off'], ['on', 'on']], AC = ' Application Setting';
var XD = {"m2m_udlx":"Uses the serial port as RS485 (half duplex).","m2m_aabr":"The module adapts its baudrate to the first data it receives (RFC2217).","trxen_en":"Switches the RS485 direction pin by itself.","trxt_Time":"Delay in us before the direction pin changes.","httpdscmode_en":"Long: the HTTP connection stays open. Short: it is closed after the time below.","Httpdscmode_Time":"Closes a short connection after this time.","httpd_mode":"New: you write the whole header yourself. Old: the fields below.","httpd_server":"Address of the HTTP server the data is sent to.","httpd_port":"Port of the HTTP server.","httpd_type":"HTTP request type used to send the data.","httpd_path":"Path of the request on the server.","httpd_cnec":"Value of the Connection header.","httpd_user":"Value of the User-Agent header.","httpd_cntype":"Value of the Content-type header.","Timeout_Time_name":"Reboots the module when no data passes for this time.","reboottime_mode":"Reboots the module at a fixed time interval.","RebootTime_Time":"The module reboots every this many hours.","upgrade_ip":"Address of the server that has the new firmware.","upgrade_port":"Port of the firmware server.","upgrade_to":"Minutes between two contacts with the server.","monitor_mode":"Sends the module state to a monitor server.","monitor_to":"Minutes between two reports to the monitor server.","upnp_ext_port":"Port the router opens to the outside.","upnp_int_port":"Port of this module the router forwards to.","upnp_time":"Seconds between two renewals of the port forward at the router."};
var XP = [
  { key: 'comm_low_x', sec: 'communication', into: 'comm_low', pg: 'app_config.html', cmd: AC, rows: [
    ['#', 'RS485 and Baudrate'],
    ['m2m_udlx', '485 mode :', 'sel', ON],
    ['m2m_aabr', 'Baudrate adaptive (RFC2117) :', 'sel', ON],
    ['trxen_en', '485 selector switch :', 'sel', OO],
    ['trxt_Time', 'Switch delay (1-350 us) :', 'num', [1, 350], { dep: ['trxen_en', 'on'] }]] , virt: true },
  { key: 'comm_httpc', sec: 'communication', at: 9, title: 'HTTPD Client Mode', rows: [
    ['httpdscmode_en', 'Httpdclient Mode :', 'sel', [['long', 'long'], ['short', 'short']], { pg: 'app_config.html', cmd: AC }],
    ['Httpdscmode_Time', 'Time out (3-65535 s) :', 'num', [3, 65535], { pg: 'app_config.html', cmd: AC, dep: ['httpdscmode_en', 'short'] }],
    ['httpd_mode', 'HTTPD Header Set Mode :', 'sel', [['new', 'new'], ['old', 'old']], { alias: 0x122c0200 }],
    ['httpd_server', 'HTTPD Server address :', 'txt', [100]],
    ['httpd_port', 'HTTPD Server port :', 'num', [1, 65535]],
    ['httpd_type', 'HTTPD Request Type :', 'sel', [['GET', 'GET'], ['PUT', 'PUT'], ['POST', 'POST']]],
    ['httpd_path', 'HTTPD Header path :', 'txt', [150]],
    ['httpd_cnec', 'HTTPD Header Connection :', 'txt', [32], { dep: ['httpd_mode', 'old'] }],
    ['httpd_user', 'HTTP Header User-Agent :', 'txt', [32], { dep: ['httpd_mode', 'old'] }],
    ['httpd_cntype', 'HTTP Header Content-type :', 'txt', [32], { dep: ['httpd_mode', 'old'] }],
    ['httpd_head', 'Custom HTTP Header :', 'area', [250], { dep: ['httpd_mode', 'new'], id: 0x122d0200, desc: 'Write only: the stock page does not show the saved header. Leave empty to keep it. One line, no line break at the end.' }]],
    pg: 'httpd_client.html', cmd: 'WIRELESS_BASIC' },
  { key: 'dev_timers', sec: 'device', at: 9, title: 'Timeout Reboot and Reboot Time', pg: 'management.html', cmd: AC, rows: [
    ['timeout_mode', 'Timeout Function :', 'sel', OO, { desc: 'Reboots when no data passes for the time below.' }],
    ['Timeout_Time_name', 'Timeout Time (60-65535 s) :', 'num', [60, 65535], { dep: ['timeout_mode', 'on'] }],
    ['reboottime_mode', 'Reboot Function :', 'sel', OO],
    ['RebootTime_Time', 'Reboot Time (1-720 h) :', 'num', [1, 720], { dep: ['reboottime_mode', 'on'] }]] },
  { key: 'dev_remote', sec: 'device', at: 9, title: 'Remote Upgrade and Remote Monitor', pg: 'management.html', cmd: AC, rows: [
    ['upgrade_mode', 'Remote Upgrade function :', 'sel', OO, { desc: 'Contacts the server below for new firmware. Keep it off unless you run your own server.' }],
    ['upgrade_ip', 'Remote Server Address :', 'txt', [32], { dep: ['upgrade_mode', 'on'] }],
    ['upgrade_port', 'Remote Server Port :', 'num', [1, 65535], { dep: ['upgrade_mode', 'on'] }],
    ['upgrade_to', 'Upload interval (1-120 min) :', 'num', [1, 120], { dep: ['upgrade_mode', 'on'] }],
    ['monitor_mode', 'Remote Monitor function :', 'sel', OO],
    ['monitor_to', 'Upload interval (1-120 min) :', 'num', [1, 120], { dep: ['monitor_mode', 'on'], alias: 0x11360200 }]] },
  { key: 'net_upnp', sec: 'network', at: 9, title: 'Port Mapping (UPnP)', pg: 'app_config.html', cmd: AC, rows: [
    ['upnp_en', 'Port mapping function :', 'sel', [['0', 'Disable'], ['1', 'Enable']], { desc: 'Asks the router for a port forward to this module.' }],
    ['upnp_ext_port', 'External port (0-65535) :', 'num', [0, 65535], { dep: ['upnp_en', '1'] }],
    ['upnp_int_port', 'Internal port (0-65535) :', 'num', [0, 65535], { dep: ['upnp_en', '1'] }],
    ['upnp_time', 'Mapping interval (0-1000 s) :', 'num', [0, 1000], { dep: ['upnp_en', '1'] }]] }
];
function xe(p, k) { return document.getElementById('x_' + p.key + '_' + k); }
function xrow(p, r) {
  if (r[0] == '#') return '<div class="sub-header" style="border-top: 1px dashed #444; margin-top: 25px; padding-top: 15px;">' + r[1] + '</div>';
  var o = r[4] || {}, id = 'x_' + p.key + '_' + r[0], f;
  if (r[2] == 'virt') f = '<select id="' + id + '"><option value="TRANSPARENT">Transparent</option><option value="MODBUS_RTU_TCP">Modbus RTU &lt;-&gt; Modbus TCP</option><option value="APPLICATION">Application (Modbus Polling)</option></select>';
  else if (r[2] == 'sel') f = '<select id="' + id + '" onchange="xdep(\'' + p.key + '\')">' + r[3].map(function (x) { return '<option value="' + x[0] + '">' + x[1] + '</option>'; }).join('') + '</select>';
  else if (r[2] == 'area') f = '<textarea id="' + id + '" rows="3" maxlength="' + r[3][0] + '" style="width:100%"></textarea>';
  else f = '<input type="' + (r[2] == 'num' ? 'number' : 'text') + '" id="' + id + '"' + (r[2] == 'num' ? ' min="' + r[3][0] + '" max="' + r[3][1] + '"' : ' maxlength="' + r[3][0] + '"') + '>';
  return '<div class="form-group" id="' + id + '_g"><div class="label">' + r[1] + '</div>' + f + ((o.desc || XD[r[0]]) ? '<div class="field-desc">' + (o.desc || XD[r[0]]) + '</div>' : '') + '</div>';
}
function xbuild(p) {
  var h = p.rows.map(function (r) { return xrow(p, r); }).join('');
  if (p.into) return h;                      // rows of a panel that is already on the page; its own APPLY saves them (see the saveConfig hook below)
  return '<div class="panel" id="pn_' + p.key + '"><div class="panel-header">' + p.title + ' <span id="status_' + p.key + '" class="status-indicator"></span><span id="badge_' + p.key + '" class="effect-badge badge-restart">Restart Required</span></div>' + h +
    '<div class="btn-group"><button class="btn btn-secondary" onclick="xload(XPK(\'' + p.key + '\'))">RELOAD</button><button class="btn btn-primary" onclick="xsave(XPK(\'' + p.key + '\'))">SAVE</button></div></div>';
}
function XPK(k) { return XP.filter(function (x) { return x.key == k; })[0]; }
function xdep(key) {
  var p = XP.filter(function (x) { return x.key == key; })[0];
  p.rows.forEach(function (r) { if (r[0] == '#') return; var d = (r[4] || {}).dep, g = document.getElementById('x_' + key + '_' + r[0] + '_g'); if (d && g) g.style.display = xe(p, d[0]).value == d[1] ? '' : 'none'; });
}
function xmap(pg, p) {            // the page's settings; rows with an alias id are found by id when the handler prints another name
  return R(pg).then(function (m) {
    p.rows.forEach(function (r) { if (r[0] == '#' || r[2] == 'virt') return; var o = r[4] || {}; if (o.alias && !m[r[0]]) for (var k in m) if (m[k].i == o.alias) m[r[0]] = m[k]; });
    return m;
  });
}
function xpages(p) {
  var g = {};
  p.rows.forEach(function (r) { if (r[0] == '#' || r[2] == 'virt') return; var o = r[4] || {}, pg = o.pg || p.pg, cmd = o.cmd || p.cmd, k = pg + '|' + cmd; (g[k] = g[k] || { pg: pg, cmd: cmd, rows: [] }).rows.push(r); });
  return Object.keys(g).map(function (k) { return g[k]; });
}
function xload(p) {
  return Promise.all(xpages(p).map(function (g) {
    return xmap(g.pg, p).then(function (m) {
      g.rows.forEach(function (r) { var e = xe(p, r[0]), c = m[r[0]]; if (!e || !c) return; if (r[2] == 'sel' && !r[3].some(function (x) { return x[0] == c.v.trim(); })) return; e.value = c.v.trim(); });
    });
  })).then(function () { return p.virt ? dtmLoad() : 0; }).then(function () { xdep(p.key); }, function () { });
}
async function xsave(p) {
  var st = 'status_' + (p.into || p.key), bad = function (m) { showSaveStatus(st, 'err', m); document.getElementById(st).innerText = m; return false; };
  showSaveStatus(st, 'saving');
  var out = [];
  for (var r of p.rows) {
    if (r[0] == '#' || r[2] == 'virt') continue;
    var o = r[4] || {}, e = xe(p, r[0]), v = e.value, hidden = document.getElementById('x_' + p.key + '_' + r[0] + '_g').style.display == 'none';
    if (hidden || (v === '' && o.id)) continue;
    if (r[2] == 'num') {
      if (!/^\d+$/.test(v) || +v < r[3][0] || +v > r[3][1]) return bad(r[1].replace(/ :$/, '') + ': ' + r[3][0] + '-' + r[3][1]);
    } else if (r[2] == 'area') { v = v.replace(/[\r\n]+$/, ''); if (/[\r\n]/.test(v)) return bad('Custom header: one line only'); }
    if ((r[2] == 'txt' || r[2] == 'area') && v.length > r[3][0]) return bad(r[1].replace(/ :$/, '') + ': too long');
    if (/^(httpd_server|upgrade_ip)$/.test(r[0]) && !v) return bad(r[1].replace(/ :$/, '') + ' is empty');
    out.push([r, v]);
  }
  for (var g of xpages(p)) {
    var m = await xmap(g.pg, p), vals = {}, ids = [];
    for (var x of out) {
      if (g.rows.indexOf(x[0]) < 0) continue;
      var o2 = x[0][4] || {};
      if (o2.id) ids.push(o2.id + '=' + x[1]); else if (!m[x[0][0]]) return bad(x[0][0] + ' is not on the page of this board'); else vals[x[0][0]] = x[1];
    }
    if (!(await S(g.pg, g.cmd, vals))) return bad('save');
    for (var i of ids) if (!(await post('do_cmd.html', { CMD: g.cmd, GO: g.pg, SET0: i }))) return bad('save');
  }
  if (p.virt && !(await dtmSave())) return bad('save');
  showSaveStatus(st, 'ok', 'Saved', 'restart');
  return true;
}
// Data Transfor Mode = the Rebus "App Mode": Transparent = polling off; Modbus RTU <-> TCP = polling on with the flag "g" in the job text header; Application = polling on, no flag.
function dtmLoad() {
  return R('app_config.html').then(function (m) {
    var on = V(m, 'modbuspoll_en') == 'on', g = /g/.test((V(m, 'ModbusPoll_Time') || '').split(' ')[0]);
    if ($('c_dbg')) $('c_dbg').value = /d/.test((V(m, 'ModbusPoll_Time') || '').split(' ')[0]) ? 'ON' : 'OFF';
    $('c_proto').value = !on ? 'TRANSPARENT' : g ? 'MODBUS_RTU_TCP' : 'APPLICATION';
    if ($('q_c_proto')) $('q_c_proto').value = $('c_proto').value;
    togglePowerMeterVisibility();
  });
}
function dtmSave() {
  var v = $('c_proto').value;
  return R('app_config.html').then(function (m) {
    var t = (V(m, 'ModbusPoll_Time') || '200').split(' '), head = t[0].replace(/[gd]/g, '');
    if ($('c_dbg') && $('c_dbg').value == 'ON') head += 'd';
    if (v == 'MODBUS_RTU_TCP') head += 'g';
    return S('app_config.html', AC, { modbuspoll_en: v == 'TRANSPARENT' ? 'off' : 'on', ModbusPoll_Time: [head].concat(t.slice(1)).join(' ') });
  });
}
document.addEventListener('DOMContentLoaded', function () {
  var sc = window.saveConfig;                // the Low Level APPLY also saves the stock rows that were merged into that panel
  window.saveConfig = async function (t) { var r = await sc.apply(this, arguments); if (t === 'comm_low') await xsave(XPK('comm_low_x')); return r; };
  XP.forEach(function (p) {
    var sec = document.getElementById(p.sec);
    if (p.into) { var hd = $('c_proto').closest('.form-group').previousElementSibling; hd.insertAdjacentHTML('beforebegin', xbuild(p)); }
    else sec.insertAdjacentHTML('beforeend', xbuild(p));
    xdep(p.key); xload(p);
  });
  pmLoad();
});
