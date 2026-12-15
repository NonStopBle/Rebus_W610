// Node-RED helpers (appended to the page by mkui.js): the decoder for the aggregated packet and the register mapping, as in the Rebus UI.
// The decoder reads the Rebus 'f' frame (dec_mode 0, TCP/UDP) and gives the same msg.payload as the Rebus decoder, so the Rebus
// mapping node works behind it. AES-256, MQTT, LoRaWAN and Mesh frames are not produced by this board.
var NR_DECODER = `// USR-W610 aggregated data packet decoder (Rebus frame '#' dec_mode 'f' len16 | type unit regId16 value ... | flip | time u64 | crc16 | CR LF)
// Wire to a TCP-in or UDP-in node (output: Buffer).
const CRC_ENABLE = true;
const TYPE_SIZE = [1, 2, 4, 8, 1, 2, 4, 8, 2, 4, 8];
const TYPE_NAME = ['INT8', 'INT16', 'INT32', 'INT64', 'UINT8', 'UINT16', 'UINT32', 'UINT64', 'FLOAT16', 'FLOAT32', 'FLOAT64'];

function modbusCrc16(b) {
    let c = 0xFFFF;
    for (let i = 0; i < b.length; i++) {
        c ^= b[i];
        for (let k = 0; k < 8; k++) c = (c & 1) ? (c >> 1) ^ 0xA001 : c >> 1;
    }
    return c;
}
function decodeFloat16(b, o) {
    const h = b.readUInt16LE(o), s = h >> 15 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
    if (e === 0) return s * (f / 1024) * Math.pow(2, -14);
    if (e === 31) return f ? NaN : s * Infinity;
    return s * (1 + f / 1024) * Math.pow(2, e - 15);
}
function decodeValue(t, b, o) {
    switch (t) {
        case 0: return b.readInt8(o);
        case 1: return b.readInt16LE(o);
        case 2: return b.readInt32LE(o);
        case 3: return Number(b.readBigInt64LE(o));
        case 4: return b.readUInt8(o);
        case 5: return b.readUInt16LE(o);
        case 6: return b.readUInt32LE(o);
        case 7: return Number(b.readBigUInt64LE(o));
        case 8: return decodeFloat16(b, o);
        case 9: return b.readFloatLE(o);
        case 10: return b.readDoubleLE(o);
    }
    return null;
}

// Every message is one complete datagram or stream chunk; leftovers are not carried over.
let rx = msg.payload;
const out = [];
while (rx.length >= 5) {
    if (rx[0] !== 0x23 || rx[2] !== 0x66) { rx = rx.slice(1); continue; }
    const len = rx[3] | (rx[4] << 8);
    const total = 5 + len + 1 + 8 + (CRC_ENABLE ? 2 : 0) + 2;
    if (rx.length < total) break;
    const frame = rx.slice(0, total);
    rx = rx.slice(total);
    if (frame[total - 2] !== 0x0D || frame[total - 1] !== 0x0A) { node.warn('Bad footer, frame skipped'); continue; }
    const end = 5 + len;
    if (CRC_ENABLE && frame.readUInt16LE(end + 9) !== modbusCrc16(frame.slice(0, end + 9))) { node.warn('CRC FAIL'); continue; }
    const flip = frame[end];
    const unix = Number(frame.readBigUInt64LE(end + 1));
    const last = context.get('lastFlip'), lastT = context.get('lastTime');
    const latency = (last !== undefined && flip !== last) ? Date.now() - lastT : null;
    context.set('lastFlip', flip);
    context.set('lastTime', Date.now());
    const values = [];
    for (let i = 5; i < end;) {
        const t = frame[i], size = TYPE_SIZE[t];
        if (!size || i + 4 + size > end) { node.error('Payload decode error at ' + (i - 5)); break; }
        values.push({
            index: values.length, unitId: frame[i + 1], regId: frame.readUInt16LE(i + 2),
            type: TYPE_NAME[t], typeCode: t, value: decodeValue(t, frame, i + 4),
            rawHex: frame.slice(i + 4, i + 4 + size).toString('hex').toUpperCase()
        });
        i += 4 + size;
    }
    out.push({ payload: {
        transport: 'TCP_UDP', sourceIp: msg.ip, sourcePort: msg.port, flip: flip, latency: latency,
        valueCount: values.length, values: values, timestamp: new Date().toISOString(),
        deviceUnixtime: unix, deviceTimestamp: unix > 0 ? new Date(unix * 1000).toISOString() : null,
        frameSize: total, payloadSize: len
    } });
}
return out.length ? [out] : null;`;

// Register table of the page: one entry per read row, in the order of the saved job text. The register id is the
// job's position in that text (starting at 1), which is what the board puts into every record. Writes count too.
// A device that follows another one (Copy Registers From) has no jobs of its own: it uses the register ids of that device under its own unit id.
function nrRegistry() {
  var e = [], n = 0, first = {};
  document.querySelectorAll('.device-card').forEach(function (c) {
    var dev = c.querySelector('.device-name-input').value || 'Device', own = !c.dataset.linkedTo, uid = c.querySelector('.d-uid'), ids = [];
    c.querySelectorAll('tbody tr').forEach(function (r) {
      var q = r.querySelectorAll('input, select'), fc = q[2].dataset.fc || q[2].value;
      if (own) { n++; ids.push(n); if (+fc <= 4) e.push({ regId: n, unitId: +q[3].value, device: dev, name: q[1].value || 'reg_' + n }); }
      else e.push({ regId: +q[0].value + 1, unitId: +uid.value, device: dev, name: q[1].value || 'reg_' + (+q[0].value + 1) });   // a follower: the register ids of the device it follows, under its own unit id
    });
  });
  return e;
}
function nrRemap() {
  var ip = location.hostname, name = (document.getElementById('d_name') || {}).value || ip, m = nrRegistry().map(function (e) {
    return '        "' + e.regId + ':' + e.unitId + '": { device: ' + JSON.stringify(e.device) + ', register: ' + JSON.stringify(e.name) + ' }';
  }).join(',\n');
  return `// Auto-generated from the register table of the page. Generate it again after any change.
// Chain this Function node after the decoder. Output: { "<gateway ip>": [ { device, unitId, gateway, registers: [ { regId, name, value } ] } ] }
const GATEWAY_LABELS = { ${JSON.stringify(ip)}: ${JSON.stringify(name)} };
const REGISTRY_MAP = {
    ${JSON.stringify(ip)}: {
${m || '        // (no read registers yet)'}
    }
    // another gateway: "<ip>": { "1:1": { device: "...", register: "..." } },
};
const DEFAULT_GATEWAY = ${JSON.stringify(ip)};

const values = (msg.payload && msg.payload.values) || [];
const gw = (msg.payload && msg.payload.sourceIp) || DEFAULT_GATEWAY;
const label = GATEWAY_LABELS[gw] || gw, map = REGISTRY_MAP[gw] || {};
const list = [];
for (const v of values) {
    const meta = map[v.regId + ':' + v.unitId];
    const device = meta ? meta.device : label + '_unitId_' + v.unitId;
    let d = list.find(x => x.device === device);
    if (!d) { d = { device: device, unitId: v.unitId, gateway: label, registers: [] }; list.push(d); }
    d.registers.push({ regId: v.regId, name: meta ? meta.register : 'reg_' + v.regId, value: v.value });
}
msg.payload = { [gw]: list };
return msg;`;
}

var NR_TAB = 1;
function nrShow(which) {
  var m = document.getElementById('nrModal');
  if (!m) {
    m = document.createElement('div'); m.id = 'nrModal'; m.className = 'modal-overlay';
    m.innerHTML = '<div class="modal-content help-modal-content"><div class="modal-header help-modal-header"><div class="help-modal-title"><span class="help-modal-icon">P</span><div>' +
      '<div class="help-modal-title-main">Aggregated Data Packet</div><div class="help-modal-title-sub">Node-RED Decoder Example</div></div></div>' +
      '<span class="modal-close-btn" onclick="document.getElementById(\'nrModal\').style.display=\'none\'">\u00d7</span></div>' +
      '<div class="help-modal-desc" id="nrNote"></div><div class="modal-body help-modal-code-wrap"><div class="help-modal-code-titlebar"><div class="help-modal-tabs">' +
      '<button type="button" class="help-modal-tab" id="nrB1" onclick="nrShow(1)">FUNCTION.JS</button>' +
      '<button type="button" class="help-modal-tab" id="nrB2" onclick="nrShow(2)">REMAP.JS <span style="opacity:.6">(auto-generated)</span></button></div>' +
      '<button type="button" class="help-modal-copy-btn" id="nrCp" onclick="nrCopy()"><span class="copy-icon">\u29c9</span><span class="copy-label">Copy</span></button></div>' +
      '<pre class="help-modal-code" id="nrTxt"></pre></div></div>';
    document.body.appendChild(m);
  }
  NR_TAB = which;
  document.getElementById('nrTxt').textContent = which == 1 ? NR_DECODER : nrRemap();
  document.getElementById('nrNote').innerHTML = which == 1
    ? 'Example decoder for the <b>Aggregated Data Packet</b> this board sends over <b>TCP</b> or <b>UDP</b>: <code>#&lt;dec_mode&gt;f &lt;len:2B&gt; &lt;records&gt; &lt;flip:1B&gt; &lt;unixtime:8B&gt; &lt;crc:2B&gt; \\r\\n</code>. One Function node behind a TCP-in or UDP-in node checks the CRC16 and decodes each <code>[type][unitId][regId:2B][value]</code> record. <code>regId</code> is the job number in the saved list, starting at 1. The unixtime is the board clock, 0 if it has no valid time.'
    : '<b>Register Remapping</b> \u2014 chain this AFTER the decoder node. It groups the values into one object per <b>device name</b> with its registers by <b>register name</b>. The table is generated from the register table on this page every time you open this tab, unsaved edits included.';
  document.getElementById('nrB1').className = 'help-modal-tab' + (which == 1 ? ' active' : '');
  document.getElementById('nrB2').className = 'help-modal-tab' + (which == 2 ? ' active' : '');
  m.style.display = 'flex';
}
function nrCopy() {
  var b = document.getElementById('nrCp'), t = document.getElementById('nrTxt').textContent;
  var done = function () { b.classList.add('copied'); b.querySelector('.copy-label').textContent = 'Copied'; setTimeout(function () { b.classList.remove('copied'); b.querySelector('.copy-label').textContent = 'Copy'; }, 1200); };
  if (navigator.clipboard) navigator.clipboard.writeText(t).then(done); else { var r = document.createRange(); r.selectNodeContents(document.getElementById('nrTxt')); getSelection().removeAllRanges(); getSelection().addRange(r); document.execCommand('copy'); done(); }
}
document.addEventListener('DOMContentLoaded', function () {
  var p = document.getElementById('a_package'); if (!p) return;
  var b = document.createElement('button'); b.type = 'button'; b.id = 'btn_aggregated_help'; b.className = 'help-btn'; b.title = 'Decoder example'; b.textContent = '?';
  b.onclick = function () { nrShow(1); };
  var f = function () { b.style.display = p.value == 'AGGREGATED' ? 'inline-block' : 'none'; };
  p.addEventListener('change', f); p.parentNode.insertBefore(b, p.nextSibling); f();
  var u = setInterval(f, 1000); setTimeout(function () { clearInterval(u); }, 5000);   // the saved value is filled in after load
});
