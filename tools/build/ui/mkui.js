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
  rm('#auth-overlay'); d.querySelector('.brand').textContent = '/ REBUS W610'; rm('.diagnostics-panel');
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
  cont.insertAdjacentHTML('beforebegin', '<div class="form-group"><div class="label">Live Values :</div><select id="lv_every" onchange="liveValues()"><option value="0">Off</option><option value="5">Every 5 s</option><option value="10">Every 10 s</option><option value="30">Every 30 s</option></select> <button class="btn btn-secondary" onclick="loadVals()">RELOAD</button> <span id="lv_msg" class="field-desc"></span></div>');
  cont.closest('.panel').insertAdjacentHTML('afterend', '<div class="panel" id="grp_power_meter"><div class="panel-header">Modbus Power Meter <span id="status_pm" class="status-indicator"></span><span id="badge_pm" class="effect-badge badge-restart">Restart Required</span></div>'
    + '<div class="form-group"><div class="label">Unit ID :</div><input type="number" id="pm_unit" value="1" min="1" max="247"></div>'
    + '<div class="form-group"><div class="label">Brand :</div><select id="pm_brand"><option value="0">Schneider</option><option value="1">Accuenergy</option></select></div>'
    + '<div class="form-group"><div class="label">Model :</div><select id="pm_model"><option value="0">PM2200</option><option value="1">PM5500</option></select></div>'
    + '<div class="form-group"><div class="label">Reset Value :</div><select id="pm_value"><option value="0">Wh (all accumulated energy)</option></select></div>'
    + '<div class="form-group"><div class="label">Allow External Reset :</div><input type="checkbox" id="pm_allow" onchange="togglePmApi()"><div class="field-desc">A reset is refused while this is off, from this page and from outside.</div></div>'
    + '<div id="grp_pm_api_info" class="field-desc" style="display:none;white-space:pre-wrap"></div>'
    + '<div class="btn-group"><button class="btn btn-secondary" onclick="pmLoad()">RELOAD</button><button class="btn btn-primary" onclick="pmSave()">SAVE</button><button class="btn btn-primary" id="pm_reset_btn" onclick="pmReset()">RESET Wh</button></div>'
    + '<div class="field-desc" id="pm_msg"></div><div class="field-desc">Reads the meter semaphore (register 5680) and writes [2021, semaphore] to the command register 5000. It runs in the polling queue between two polls, or at once when polling is off.</div></div>');
  // Low Level: "Protocol Bridge" is the Data Transfor Mode of the stock page (transparent / Modbus RTU <-> TCP / polling application), under a sub-header
  const dtm = d.getElementById('c_proto'); dtm.closest('.form-group').querySelector('.label').textContent = 'Data Transfor Mode :'; dtm.setAttribute('onchange', "markDirty('comm_low');togglePowerMeterVisibility()");
  dtm.innerHTML = '<option value="TRANSPARENT">Transparent</option><option value="MODBUS_RTU_TCP">Modbus RTU &lt;-&gt; Modbus TCP</option><option value="APPLICATION">Application (Modbus Polling)</option>';
  dtm.closest('.form-group').insertAdjacentHTML('beforebegin', '<div class="sub-header" style="border-top: 1px dashed #444; margin-top: 25px; padding-top: 15px;">Data Transfor Mode</div>');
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
  js += '\nwindow.UIVER=' + JSON.stringify(ver) + ';\n' + fs.readFileSync(W + '/w610.js', 'utf8') + '\n' + fs.readFileSync(W + '/nodered.js', 'utf8') + '\n' + fs.readFileSync(W + '/extras.js', 'utf8') + '\n' + fs.readFileSync(W + '/disc.js', 'utf8');

  // ---------- one file ----------
  // drop CSS rules whose classes / ids appear nowhere in the page or the script (the raw page is kept in scarce flash)
  const words = new Set((d.body.outerHTML + js).match(/[A-Za-z_][\w-]*/g));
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
  const css = purge(new CleanCSS({ level: 2 }).minify(d.querySelector('style').textContent).styles);
  d.querySelector('style').textContent = css;
  const sc = d.createElement('script'); d.body.appendChild(sc);
  const min = await Terser.minify(js, { compress: { passes: 2 }, mangle: { toplevel: false }, format: { comments: false } });
  if (min.error) throw min.error;
  sc.textContent = min.code;
  d.title = 'USR-W610';
  const html = await HM.minify('<!DOCTYPE html>' + d.documentElement.outerHTML, { collapseWhitespace: true, conservativeCollapse: false, removeComments: true, minifyCSS: false, minifyJS: false });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  console.log('wrote', out, html.length, 'bytes (css', css.length, 'js', min.code.length, ')');
})().catch(e => { console.error(e); process.exit(1); });
