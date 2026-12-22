// Build the single-page web UI: Rebus page + script, cut down to what the W610 can do, plus the shim (src/webui/w610.js).
// usage: node mkui.js <out.html>      (run from anywhere; paths are relative to the repo)
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom'), acorn = require('acorn'), Terser = require('terser'), CleanCSS = require('clean-css'), HM = require('html-minifier-terser');
const W = path.join(__dirname, '../../../src/webui');
const out = process.argv[2] || path.join(__dirname, '../../../build/usr_ui.html');

(async () => {
  // ---------- page ----------
  const dom = new JSDOM(fs.readFileSync(W + '/rebus/index.html', 'utf8')), d = dom.window.document;
  const rm = s => d.querySelectorAll(s).forEach(e => e.remove());
  const row = id => { const e = d.getElementById(id); if (e) e.closest('.form-group').remove(); };
  rm('#auth-overlay'); d.querySelector('.brand').textContent = 'USR-W610'; rm('.diagnostics-panel');
  rm('#quick > .panel:nth-child(3)'); rm('#communication > .panel:nth-child(3)');
  const ms = d.getElementById('mqtt_state').closest('.form-group'); if (ms.previousElementSibling.classList.contains('sub-header')) ms.previousElementSibling.remove();
  ms.remove(); rm('#grp_mqtt_settings'); rm('#grp_mqtt_topic_config');
  // things the W610 does not have: power save, RS485 direction, AP gateway and DNS
  ['q_power_save', 'n_power_save', 'q_c_rs485', 'q_c_rs485_auto', 'c_rs485', 'c_rs485_auto', 'q_ap_gate', 'q_ap_dns', 'n_ap_gate', 'n_ap_dns', 'q_sta_status', 'n_sta_status', 'q_ap_dhcp', 'q_ap_ip', 'q_ap_mask', 'n_ap_dhcp', 'n_ap_ip', 'n_ap_mask', 'e_gate_unused', 'q_interface', 'n_interface', 'q_c_iface', 'c_iface', 'q_c_proto', 'c_polling', 'q_c_polling', 'a_proto', 'a_output'].forEach(row);
  // LAN panel (the Rebus Ethernet panel): Ethernet port role, LAN DHCP server, LAN IP and mask, pool; plus the addresses in use
  const lab = (id, t) => { d.getElementById(id).closest('.form-group').querySelector('.label').textContent = t; };
  d.querySelector('#network > .panel:nth-child(2) .panel-header').firstChild.textContent = 'LAN Configuration';
  lab('e_status', 'Connected via :'); lab('e_bridge', 'LAN Mode :'); lab('e_dhcp', 'LAN DHCP Server :'); lab('e_ip', 'LAN IP Address :'); lab('e_mask', 'LAN Subnet Mask :');
  lab('e_gate', 'DHCP Pool Start :'); lab('e_dns', 'DHCP Pool End :');
  const fg = d.getElementById('e_status').closest('.form-group'), wf = fg.cloneNode(true);
  wf.querySelector('input').id = 'e_wifi'; wf.querySelector('.label').textContent = 'Wi-Fi IP (stored) :'; fg.after(wf);
  d.getElementById('e_bridge').innerHTML = '<option value="OFF">ETHERNET OFF</option><option value="LAN">LAN PORT</option><option value="WAN">WAN PORT</option>';
  d.getElementById('e_dhcp').innerHTML = '<option value="SERVER">SERVER</option><option value="OFF">OFF</option>'; d.getElementById('e_dhcp').removeAttribute('onchange');
  d.querySelectorAll('#network > .panel:nth-child(2) .btn-secondary').forEach(b => b.setAttribute('onclick', 'loadEth()'));
  // Live Values (reads the engine through /EN/vals.html) above the register cards, and the Power Meter panel after the Modbus panel
  const cont = d.getElementById('modbusDevicesContainer');
  cont.insertAdjacentHTML('beforebegin', '<div class="form-group" style="align-items:center; flex-wrap:wrap; gap:6px;"><div class="label">Capacity Usage :</div><div style="flex:1; min-width:160px;"><div style="background:#333; border-radius:4px; height:12px; overflow:hidden;"><div id="modbus_capacity_bar" style="height:100%; width:0%; background:#27ae60; transition:width 0.4s; border-radius:4px;"></div></div><div style="display:flex; justify-content:space-between; font-size:10px; color:#888; margin-top:2px;"><span id="modbus_capacity_usage">0 / 0</span><span id="modbus_capacity_pct">0%</span></div><div id="modbus_capacity_full_badge" style="display:none; margin-top:4px; background:#c0392b; color:#fff; border-radius:4px; padding:2px 8px; font-size:11px; font-weight:600; width:fit-content;">FULL: remove a device or register before adding more</div></div></div>');
  cont.insertAdjacentHTML('beforebegin', '<div class="form-group"><div class="label">Live Values :</div><select id="lv_every" onchange="liveValues()"><option value="0">Off</option><option value="1">Every 1 s</option><option value="5">Every 5 s</option><option value="10">Every 10 s</option><option value="30">Every 30 s</option></select> <button class="btn btn-secondary" onclick="loadVals()">RELOAD</button> <span id="lv_msg" class="field-desc"></span></div>');
  cont.closest('.panel').insertAdjacentHTML('afterend', '<div class="panel" id="grp_power_meter"><div class="panel-header">Modbus Power Meter <span id="status_pm" class="status-indicator"></span><span id="badge_pm" class="effect-badge badge-restart">Restart Required</span></div>'
    + '<div class="form-group"><div class="label">Unit ID :</div><input type="number" id="pm_unit" value="1" min="1" max="247"></div>'
    + '<div class="form-group"><div class="label">Brand :</div><select id="pm_brand"><option value="0">Schneider</option><option value="1">Accuenergy</option></select></div>'
    + '<div class="form-group"><div class="label">Model :</div><select id="pm_model"><option value="0">PM2200</option><option value="1">PM5500</option></select></div>'
    + '<div class="form-group"><div class="label">Reset Value :</div><select id="pm_value"><option value="0">Wh (all accumulated energy)</option></select></div>'
    + '<label class="pm-allow"><input type="checkbox" id="pm_allow" onchange="togglePmApi()"><span><b>Allow External Reset</b><small>A reset is refused while this is off, from this page and from outside.</small></span></label>'
    + '<div id="grp_pm_api_info" class="pm-note" style="display:none"></div>'
    + '<div class="pm-actions"><button class="btn btn-secondary" onclick="pmLoad()">RELOAD</button><button class="btn btn-primary" onclick="pmSave()">SAVE</button><button class="btn btn-danger pm-reset" id="pm_reset_btn" onclick="pmReset()">RESET Wh</button></div>'
    + '<div class="pm-msg" id="pm_msg"></div><div class="pm-help">Reads the meter semaphore (register 5680) and writes [2021, semaphore] to the command register 5000. It runs in the polling queue between two polls, or at once when polling is off.</div></div>');
  // Low Level: "Protocol Bridge" is the Data Transfor Mode of the stock page (transparent / Modbus RTU <-> TCP / polling application), under a sub-header
  const dtm = d.getElementById('c_proto'); dtm.closest('.form-group').querySelector('.label').textContent = 'Data Transfor Mode :'; dtm.setAttribute('onchange', "markDirty('comm_low');togglePowerMeterVisibility()");
  dtm.innerHTML = '<option value="TRANSPARENT">Transparent</option><option value="MODBUS_RTU_TCP">Modbus RTU &lt;-&gt; Modbus TCP</option><option value="APPLICATION">Application (Modbus Polling)</option>';
  dtm.closest('.form-group').insertAdjacentHTML('beforebegin', '<div class="sub-header" style="border-top: 1px dashed #444; margin-top: 25px; padding-top: 15px;">Data Transfor Mode</div>');
  // Debug COM (the flag d in the job text header, saved with the Data Transfor Mode by dtmSave in extras.js)
  dtm.closest('.form-group').insertAdjacentHTML('afterend', '<div class="form-group"><div class="label">Debug COM :</div><select id="c_dbg" onchange="markDirty(\'comm_low\')"><option value="OFF">Off (only Modbus on the serial port)</option><option value="ON">On (WPA3 status codes as broadcast reads)</option></select></div>');
  // Quick Configuration: the same Data Transfor Mode row as the Low Level panel of Communication Settings, kept in step with it (q_c_proto <-> c_proto)
  const qb = d.getElementById('q_c_baud').closest('.form-group');
  qb.insertAdjacentHTML('beforebegin', '<div class="form-group"><div class="label">Data Transfor Mode :</div><select id="q_c_proto" onchange="$(\'c_proto\').value=this.value;markDirty(\'comm_low\');togglePowerMeterVisibility()">' + dtm.innerHTML + '</select></div>');
  dtm.setAttribute('onchange', "$('q_c_proto').value=this.value;markDirty('comm_low');togglePowerMeterVisibility()");
  // Live Apply: a saved job text is loaded by the engine within a second; "Blocked" (the flag b in the job text) keeps the running jobs until a restart
  d.getElementById('a_package').closest('.form-group').insertAdjacentHTML('afterend', '<div class="form-group"><div class="label">Live Apply :</div><select id="a_live" onchange="markDirty(\'app_modbus\')"><option value="ALLOWED">Allowed (jobs change at once)</option><option value="BLOCKED">Blocked (jobs change after a restart)</option></select></div>');
  // only the baud rates the stock setting has
  const BAUD = [50, 75, 110, 134, 150, 200, 300, 600, 1200, 1800, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 345600, 460800];
  d.querySelectorAll('#c_baud option, #q_c_baud option').forEach(o => { if (!BAUD.includes(+o.value)) o.remove(); });
  // the device card value of a write row is typed in
  d.querySelectorAll('script[src]').forEach(s => s.remove());
  d.querySelectorAll('.nav-item').forEach(n => { if (/Device Settings/.test(n.textContent)) n.textContent = 'Device'; });

  // ---------- script ----------
  let js = fs.readFileSync(W + '/rebus/script.js', 'utf8');
  const DROP = `authHideApp authShowApp authLogin authCheck logout buildWsFrame wsSend initWebSocket handleWsMessage handleStatus fmtUptime handleScanResult
    handleModbusData decodeModbusValue updateRegValue handleUartData scheduleFlipbit doFlipbit handleFlipEcho handleTestResult handleWsLog updateWsIndicator
    sendUartMessage sendModbusRequest syncTest updateTestProtocolUI toggleMqttUI toggleMqttSslUI toggleMqttTopicConfig toggleMqttTopicTable addTopicRow
    saveModbus api decryptPassword _authToken _authUser _authRole _ws _wsConnected _flipSeq _flipTime scanWifi refreshWifiList updateMqttDeviceDropdowns`.split(/\s+/);
  const ast = acorn.parse(js, { ecmaVersion: 2022, sourceType: 'script' });
  const cut = [];
  for (const n of ast.body) {
    const names = n.type === 'FunctionDeclaration' ? [n.id.name] : n.type === 'VariableDeclaration' ? n.declarations.map(x => x.id.name) : [];
    if (names.length && names.every(x => DROP.includes(x) || /^WS_[CS]_/.test(x) || x === 'PASS_XOR_KEY')) cut.push([n.start, n.end]);
  }
  cut.reverse().forEach(([a, b]) => { js = js.slice(0, a) + js.slice(b); });
  const rep = (a, b) => { if (!js.includes(a)) throw new Error('script changed, no match: ' + a); js = js.split(a).join(b); };
  // init: no login, no WebSocket; the browser's Basic login protects the page
  rep('authCheck();', 'loadAllConfigs();');
  rep('updateTestProtocolUI();', ''); rep('toggleMqttUI();', ''); rep('toggleMqttTopicConfig();', '');
  rep("xhr.open('POST', '/api/ota/update');", "xhr.open('POST', '/EN/update_firmware.html');");
  rep("xhr.setRequestHeader('Authorization', 'Bearer ' + _authToken);", '');
  rep("fd.append('firmware', file);", "fd.append('CMD', 'SYS_UPG'); fd.append('GO', 'management.htm'); fd.append('files', file);");
  rep('val:  \'--\'', "val:  job.val == null ? '--' : job.val");
  rep("mode:     'SINGLE',", "mode:     window._jm || 'SINGLE',");
  rep("showSaveStatus('status_net_eth', 'ok', 'ETH N/A (WiFi only)');", 'await ethSave();');
  rep('loadNetConfig(),', 'loadNetConfig(), loadEth(),');
  rep('readonly style="color:var(--accent-color);"', 'style="color:var(--accent-color);"');
  const ver = process.env.UIVER || 'USR-W610 UI';
  js += '\nwindow.UIVER=' + JSON.stringify(ver) + ';\n' + fs.readFileSync(W + '/w610.js', 'utf8') + '\n' + fs.readFileSync(W + '/extras.js', 'utf8');
  // Second script, loaded on first use (flash page /EN/usr2.html, src/webui/lazy.js has the stubs the core page keeps): Node-RED decoder window, Discovery, Connection Monitor.
  // The "?" button of the Node-RED window is made at load by the code after its last function, so that part stays in the core page.
  const nr = fs.readFileSync(W + '/nodered.js', 'utf8'), nrCut = nr.indexOf("document.addEventListener('DOMContentLoaded'"); if (nrCut < 0) throw new Error('nodered.js changed');
  let lazyJs = nr.slice(0, nrCut) + '\n' + fs.readFileSync(W + '/disc.js', 'utf8') + '\n' + fs.readFileSync(W + '/conmon.js', 'utf8') + '\n_lzReady();\n';
  { // top-level let/const of the lazy code become var: it runs through an indirect eval, where they would stay private, and the page's inline handlers use some (_discMode)
    const a = acorn.parse(lazyJs, { ecmaVersion: 2022 }), cuts = [];
    for (const n of a.body) if (n.type === 'VariableDeclaration' && n.kind !== 'var') cuts.push([n.start, n.kind.length]);
    cuts.reverse().forEach(([at, len]) => { lazyJs = lazyJs.slice(0, at) + 'var' + lazyJs.slice(at + len); });
  }
  js += '\n' + fs.readFileSync(W + '/lazy.js', 'utf8') + '\n' + nr.slice(nrCut);

  // ---------- one file ----------
  // drop CSS rules whose classes / ids appear nowhere in the page or the script (the raw page is kept in scarce flash)
  const words = new Set((d.body.outerHTML + js + lazyJs).match(/[A-Za-z_][\w-]*/g));
  const purge = c => {
    let o = '', i = 0;
    while (i < c.length) {
      const b = c.indexOf('{', i); if (b < 0) { o += c.slice(i); break; }
      const sel = c.slice(i, b); let depth = 1, j = b + 1;
      while (depth && j < c.length) { depth += c[j] === '{' ? 1 : c[j] === '}' ? -1 : 0; j++; }
      const body = c.slice(b + 1, j - 1);
      if (/^@(media|supports)/.test(sel)) { const inner = purge(body); if (inner) o += sel + '{' + inner + '}'; }
      else if (sel[0] === '@') o += sel + '{' + body + '}';
      else { const keep = sel.split(',').filter(x => (x.match(/[.#][A-Za-z_][\w-]*/g) || []).every(t => words.has(t.slice(1)))); if (keep.length) o += keep.join(',') + '{' + body + '}'; }
      i = j;
    }
    return o;
  };

  // mobile layout: top bar instead of sidebar, stacked forms, register cards scroll sideways
  d.querySelector('style').textContent += `.pm-allow{display:flex;align-items:flex-start;gap:12px;margin:14px 0;padding:12px 14px;border:1px solid var(--border-color);border-radius:8px;cursor:pointer}
.pm-allow input{flex:none;width:20px;height:20px;min-height:0;margin:2px 0 0;padding:0}
.pm-allow span{display:flex;flex-direction:column;gap:3px}
.pm-allow small{font-size:12px;color:#999}
.pm-note{margin:0 0 14px;padding:10px 12px;border-radius:8px;background:rgba(0,0,0,.35);font:12px/1.5 monospace;color:#bbb;white-space:pre-wrap;word-break:break-all}
.pm-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:6px}
.pm-actions .btn{flex:0 0 auto}
.pm-actions .pm-reset{margin-left:auto;background:#b3402f;color:#fff}
.pm-msg{min-height:18px;margin-top:10px;font-size:13px;color:#ccc}
.pm-help{margin-top:10px;font-size:12px;line-height:1.5;color:#888}
@media (max-width:820px){
.pm-actions .btn{flex:1 1 30%}.pm-actions .pm-reset{margin-left:0;flex:1 1 100%}
body{flex-direction:column;height:auto;min-height:100vh;overflow:auto}
.sidebar{width:100%;border-right:0;border-bottom:1px solid var(--border-color);position:sticky;top:0;z-index:20}
.brand{padding:10px 14px}
.nav-links{display:flex;flex-direction:row;overflow-x:auto;overflow-y:hidden;padding:0;-webkit-overflow-scrolling:touch}
.nav-item{white-space:nowrap;padding:10px 14px;border-left:0;border-bottom:3px solid transparent;flex:none}
.nav-item.active{border-left-color:transparent;border-bottom-color:var(--accent-color)}
.main-content{padding:12px;overflow:visible}
.form-group{flex-direction:column;align-items:stretch;gap:4px}
.label{width:auto}
input,select{max-width:none;width:100%;font-size:16px;min-height:38px}
.device-card{overflow-x:auto;-webkit-overflow-scrolling:touch}
.device-card table,.device-card tbody{display:block;width:100%;min-width:0}
.device-card thead{display:none}
.device-card tbody tr{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px 8px;margin:10px 8px;padding:10px;border:1px solid var(--border-color);border-radius:8px;background:rgba(255,255,255,.03)}
.device-card tbody td{display:block;min-width:0;padding:0;border:0;text-align:left}
.device-card tbody td input,.device-card tbody td select{width:100%;min-width:0;box-sizing:border-box;padding:6px 8px;min-height:40px}
.device-card tbody td:nth-child(1){display:none}
.device-card tbody td:nth-child(2){grid-column:span 2}
.device-card tbody td:nth-child(3){grid-column:span 4}
.device-card tbody td:nth-child(4){grid-column:span 4}
.device-card tbody td:nth-child(5){grid-column:span 2}
.device-card tbody td:nth-child(6),.device-card tbody td:nth-child(7){grid-column:span 3}
.device-card tbody td:nth-child(8){grid-column:span 6}
.device-card tbody td:nth-child(9){grid-column:span 4}
.device-card tbody td:nth-child(10){grid-column:span 2;display:flex;align-items:flex-end;justify-content:flex-end;gap:12px}
.device-card tbody td[style*="display: none"]{display:none}
.device-card tbody td::before{display:block;margin-bottom:3px;font-size:11px;letter-spacing:.04em;color:#9aa;text-transform:uppercase}
.device-card tbody td:nth-child(2)::before{content:"Reg ID"}
.device-card tbody td:nth-child(3)::before{content:"Name"}
.device-card tbody td:nth-child(4)::before{content:"Function"}
.device-card tbody td:nth-child(5)::before{content:"Unit"}
.device-card tbody td:nth-child(6)::before{content:"Address"}
.device-card tbody td:nth-child(7)::before{content:"Quantity"}
.device-card tbody td:nth-child(8)::before{content:"Data type"}
.device-card tbody td:nth-child(9)::before{content:"Value"}
.device-card tbody td:nth-child(10)::before{content:none}
.device-card tbody td:nth-child(9) input{font-weight:600;color:var(--accent-color)}
.device-meta select{min-width:96px}
.device-header-row,.batch-settings-row{flex-wrap:wrap;gap:8px}
.device-meta{margin-left:0;flex-wrap:wrap}
.btn-group{flex-wrap:wrap}
.btn{min-height:38px}
.table-wrapper,.disc-table-wrap{overflow-x:auto}
.modal-content{width:96vw;max-width:96vw}
.modal-filter-bar{display:flex;flex-wrap:wrap;gap:8px}
.modal-filter-bar select{flex:1 1 40%;width:auto;min-width:0}
.modal-filter-bar .refresh-btn{flex:1 1 100%;margin-left:0;height:40px;font-size:13px}
.modal-content{max-height:90vh}
}`;
  const css = purge(new CleanCSS({ level: 2 }).minify(d.querySelector('style').textContent).styles);
  d.querySelector('style').textContent = css;
  const sc = d.createElement('script'); d.body.appendChild(sc);
  const min = await Terser.minify(js, { compress: { passes: 2 }, mangle: { toplevel: false }, format: { comments: false } });
  if (min.error) throw min.error;
  sc.textContent = min.code;
  d.title = 'USR-W610';
  const html = await HM.minify('<!DOCTYPE html>' + d.documentElement.outerHTML, { collapseWhitespace: true, conservativeCollapse: false, removeComments: true, minifyCSS: false, minifyJS: false });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out.replace(/\.html$/, '_raw.html'), html);
  const min2 = await Terser.minify(lazyJs, { compress: { passes: 2 }, mangle: { toplevel: false }, format: { comments: false } });
  if (min2.error) throw min2.error;
  // The shipped files hold the page and the second script as base64 of gzip, unpacked by the browser (DecompressionStream): the board's server cannot send gzip,
  // so this takes the 150 KB page to about 52 KB on the wire. Why gzip and not raw deflate: the stock Wi-Fi driver of the board sometimes writes the Ethernet/IP/TCP
  // header of a segment over the first 66 bytes of that segment's data (seen 2026-12-16: 4 of 25 loads of a 52 KB page over Wi-Fi, never wired, stock pages too),
  // TCP cannot notice it, and gzip has a CRC32 that DecompressionStream checks. A bad copy is dropped and fetched again.
  const zlib = require('zlib'), b64 = t => zlib.gzipSync(Buffer.from(t, 'utf8'), { level: 9 }).toString('base64');
  // The data sits in a <textarea> (bytes the driver damaged are only text there; in a JS string a damaged quote or line break would stop the script from parsing at all),
  // a watchdog before it reloads the page if the script below never got to run, and a failed unpack reloads too. At most 6 reloads, then a message.
  const stub = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>USR-W610</title></head><body style="background:#121212;color:#999;font:14px sans-serif">Loading...'
    + '<script>function rl(m){var n=+sessionStorage.n||0;if(n<6){sessionStorage.n=n+1;location.reload()}else document.body.textContent=m}setTimeout(function(){window.ok||rl("The page did not load, reload it.")},15000)</script>'
    + '<textarea id="z" hidden>' + b64(html) + '</textarea>'
    + '<script>(async function(){var u=Uint8Array.from(atob(document.getElementById("z").value),function(c){return c.charCodeAt(0)});'
    + 'return await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).text()})().then(function(t){ok=1;sessionStorage.n=0;document.open();document.write(t);document.close()},function(e){rl("This page needs a current browser or a better connection: "+e)})</script></body></html>';
  fs.writeFileSync(out, stub);
  // the second script: the base64 text alone (lazy.js fetches it, unpacks it and retries when the check fails)
  const out2 = path.join(path.dirname(out), 'usr_ui2.js'), out2raw = path.join(path.dirname(out), 'usr_ui2_raw.js');
  fs.writeFileSync(out2raw, min2.code);
  fs.writeFileSync(out2, b64(min2.code));
  console.log('wrote', out, stub.length, 'bytes (page', html.length, 'css', css.length, 'js', min.code.length, ') and', out2, fs.statSync(out2).size, 'bytes (script', min2.code.length, ')');
})().catch(e => { console.error(e); process.exit(1); });
