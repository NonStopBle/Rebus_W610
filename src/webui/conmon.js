// Connection Monitor (High Level Communication panel): the rows of the real Rebus table (Status, Role, Proto, Local, Remote, RX, TX, Action).
// The board sends C lines in vals.html (src/conmon.c, src/uipage.c): s = an accepted client of the Socket A TCP server, a = the descriptor of Socket A as
// TCP client or UDP, b = Socket B, each with the bytes counted so far. The addresses, ports and modes of A and B come from the stock settings (app_config.html).
// Rates are made here from two reads (the board sends totals): kbit/s over the time between them.
var _cmTimer = null, _cmBusy = 0, _cmPrev = {};
function _cmStart() { _cmRefresh(); if (!_cmTimer) _cmTimer = setInterval(_cmRefresh, 2000); }
function _cmStop() { if (_cmTimer) clearInterval(_cmTimer); _cmTimer = null; _cmPrev = {}; }
function _cmBytes(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB'; }
function _cmRate(key, rx, tx, now) {           // kbit/s since the last read of the same link; a counter that went back (new client on the same descriptor) starts again
  var p = _cmPrev[key], r = { rx: 0, tx: 0 };
  if (p && now > p.t && rx >= p.rx && tx >= p.tx) { r.rx = (rx - p.rx) * 8 / (now - p.t); r.tx = (tx - p.tx) * 8 / (now - p.t); }   // bytes * 8 / ms = kbit/s
  _cmPrev[key] = { t: now, rx: rx, tx: tx };
  return r;
}
function _cmCell(rate, tot) { return rate.toFixed(1) + ' Kbps<br><span style="color:#777;font-size:10px;">' + _cmBytes(tot) + ' total</span>'; }
function _cmRows(v, a, b, now) {
  var rows = [], me = location.hostname, k = function (m, n) { return m && m[n] ? m[n].v : ''; };
  var addr = function (ip, port) { return ip && port ? ip + ':' + port : '–'; };
  var add = function (key, state, role, proto, local, remote, rx, tx, kick) {
    var r = _cmRate(key, rx || 0, tx || 0, now), dot = state == 1 ? 'var(--success-color)' : state == 2 ? '#e0a030' : 'var(--danger-color)';
    rows.push('<tr><td><span class="connmon-dot" style="background:' + dot + ';"></span>' + (state == 1 ? 'ACTIVE' : state == 2 ? 'LISTENING' : 'IDLE') + '</td><td>' + role + '</td><td>' + proto +
      '</td><td class="connmon-mono">' + local + '</td><td class="connmon-mono">' + remote + '</td><td class="connmon-mono">' + (rx == null ? '–' : _cmCell(r.rx, rx)) +
      '</td><td class="connmon-mono">' + (tx == null ? '–' : _cmCell(r.tx, tx)) + '</td><td>' + (kick ? '<button class="btn btn-secondary" onclick="aclKick(' + kick + ')">KICK</button>' : '') + '</td></tr>');
  };
  var c = function (kind) { return v.conns.filter(function (x) { return x.kind == kind; }); };
  var aOn = k(a, 'net_mode') != '', server = k(a, 'net_mode') == 'server', udp = k(a, 'net_protocol') == 'UDP', aport = k(a, 'net_port');
  if (aOn) {
    if (server && !udp) {
      add('A', 2, 'TCP SERVER', 'TCP', addr(me, aport), 'waiting for client…', null, null);
      c('s').forEach(function (x) { add('s' + x.fd, 1, 'TCP SERVER', 'TCP', addr(me, aport), addr(x.ip, x.port), x.rx, x.tx); });
    } else {
      var x = c('a')[0];
      if (server && udp && v.acl) {              // UDP server with access control: the socket, then one row per client slot (port 0 = a listed address that has not sent yet)
        add('A', 2, 'UDP SERVER', 'UDP', addr(me, aport), 'listening', null, null);
        (v.clients || []).forEach(function (q) { add('q' + q.slot, q.port && !q.rev ? 1 : 0, 'UDP SERVER', 'UDP', addr(me, aport), q.ip + (q.port ? ':' + q.port : '') + (q.rev ? ' (left)' : ''), q.rx, q.tx, q.slot); });
      } else
      add('A', x ? 1 : 0, server ? 'UDP SERVER' : udp ? 'UDP' : 'TCP CLIENT', udp ? 'UDP' : 'TCP', addr(me, aport), server ? '–' : addr(k(a, 'net_ip'), aport), x ? x.rx : 0, x ? x.tx : 0);
    }
  }
  if (k(a, 'netb_setting') == 'on' || c('b').length) {
    var y = c('b')[0], bu = k(a, 'netb_protocol') == 'UDP', bs = k(a, 'netb_mode') == 'server', bp = k(a, 'netb_port');
    add('B', y ? 1 : 0, bu ? 'UDP' : bs ? 'TCP SERVER' : 'TCP CLIENT', bu ? 'UDP' : 'TCP', addr(me, bp), bs && !bu ? '–' : addr(k(a, 'netb_ip'), bp), y ? y.rx : 0, y ? y.tx : 0);
  }
  return rows;
}
function _cmRefresh() {
  if (_cmBusy || !document.getElementById('connmon_body')) return;
  _cmBusy = Promise.all([valsGet(), R('app_config.html').catch(function () { return {}; })]).then(function (r) {
    var rows = _cmRows(r[0], r[1], 0, Date.now());
    document.getElementById('connmon_body').innerHTML = rows.join('') || '<tr><td colspan="8" style="text-align:center; color:#666;">No TCP/UDP link is active</td></tr>';
  }).catch(function () {}).then(function () { _cmBusy = 0; });
  return _cmBusy;
}
