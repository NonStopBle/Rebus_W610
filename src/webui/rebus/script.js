// ============================================================
// AEI Adapter – script.js
// REST API (configuration) + Binary WebSocket (real-time)
// WS Frame: '#'(0x23) | CMD:1B | LEN:2B(LE) | PAYLOAD | '\n'(0x0A)
// ============================================================

// ============================================================
// WS COMMAND CODES  (must match WebServer.h)
// ============================================================
const WS_C_PING        = 0x01;
const WS_C_WIFI_SCAN   = 0x10;
const WS_C_MODBUS_TEST = 0x11;
const WS_C_UART_SEND   = 0x12;
const WS_C_FLIPBIT     = 0x13;

const WS_S_PONG        = 0x81;
const WS_S_STATUS      = 0x82;
const WS_S_WIFI_SCAN   = 0x83;
const WS_S_MODBUS_DATA = 0x84;
const WS_S_LOG         = 0x85;
const WS_S_UART_DATA   = 0x86;
const WS_S_FLIPBIT_ECHO= 0x87;
const WS_S_TEST_RESULT = 0x88;
const WS_S_SPIFFS_STAT = 0x89;
const WS_S_SAVE_RESULT = 0x8A;

// ============================================================
// PASSWORD XOR CIPHER  (must match PASS_XOR_KEY in webserver.h)
// ============================================================
const PASS_XOR_KEY = "AEI_KEY_2025XYZ!";
function decryptPassword(hex) {
    if (!hex || hex.length === 0) return '';
    const bytes = [];
    for (let i = 0; i < hex.length; i += 2)
        bytes.push(parseInt(hex.substr(i, 2), 16));
    return bytes.map((b, i) =>
        String.fromCharCode(b ^ PASS_XOR_KEY.charCodeAt(i % PASS_XOR_KEY.length))
    ).join('');
}

// Toggle password field visibility — uses CSS class, no emoji
function togglePassVis(inputId, btn) {
    const el = document.getElementById(inputId);
    if (!el) return;
    const show = el.type === 'password';
    el.type = show ? 'text' : 'password';
    btn.classList.toggle('eye-open', show);
    btn.title = show ? 'Hide password' : 'Show password';
}

// ============================================================
// STATE
// ============================================================
let _authToken   = localStorage.getItem('aei_token') || '';
let _authUser    = '';
let _authRole    = 0;
let _ws          = null;
let _wsConnected = false;
let _wsScanNets  = [];   // last WiFi scan results
let _flipSeq     = 0;
let _flipTime    = 0;
let currentScanSource = 'quick';
let _scanTimeout = null; // timeout handle for WiFi scan

// ── Dirty-tracking: which panels have unsaved changes ─────────────
const _dirty = new Set();
function markDirty(panelKey) {
    _dirty.add(panelKey);
    const el = document.getElementById('dirty_' + panelKey);
    if (el) el.style.opacity = '1';
}
function clearDirty(panelKey) {
    _dirty.delete(panelKey);
    const el = document.getElementById('dirty_' + panelKey);
    if (el) el.style.opacity = '0';
}

// ============================================================
// API HELPER
// ============================================================
async function api(path, method = 'GET', body = null) {
    const opts = {
        method,
        headers: { 'Content-Type': 'application/json' }
    };
    if (_authToken) opts.headers['Authorization'] = 'Bearer ' + _authToken;
    if (body !== null) opts.body = JSON.stringify(body);
    try {
        const r = await fetch(path, opts);
        const text = await r.text();
        try { return { status: r.status, data: JSON.parse(text) }; }
        catch { return { status: r.status, data: { ok: false, raw: text } }; }
    } catch (e) {
        return { status: 0, data: { ok: false, error: String(e) } };
    }
}

// ============================================================
// AUTH SYSTEM
// ============================================================
function authHideApp() {
    const sidebar = document.querySelector('.sidebar');
    const main    = document.querySelector('.main-content');
    if (sidebar) sidebar.style.display = 'none';
    if (main)    main.style.display    = 'none';
    document.getElementById('auth-overlay').style.display = 'flex';
}

function authShowApp() {
    document.getElementById('auth-overlay').style.display = 'none';
    const sidebar = document.querySelector('.sidebar');
    const main    = document.querySelector('.main-content');
    if (sidebar) sidebar.style.display = 'flex';
    if (main)    main.style.display    = 'block';
    if (_authUser) {
        const uField = document.getElementById('user_username');
        if (uField) uField.value = _authUser;
    }
}

async function authLogin() {
    const u   = document.getElementById('auth-user').value.trim();
    const p   = document.getElementById('auth-pass').value.trim();
    const err = document.getElementById('auth-error');
    err.textContent = 'Connecting…';

    const res = await api('/api/login', 'POST', { username: u, password: p });
    if (res.status === 200 && res.data.ok) {
        _authToken = res.data.token;
        _authUser  = res.data.username || u;
        _authRole  = res.data.role || 0;
        localStorage.setItem('aei_token', _authToken);
        err.textContent = '';
        authShowApp();
        initWebSocket();
        loadAllConfigs();
    } else {
        err.textContent = (res.data && res.data.error) ? res.data.error : 'Invalid credentials';
    }
}

async function authCheck() {
    if (!_authToken) { authHideApp(); return; }
    // Validate token with a lightweight status call
    const res = await api('/api/device/status');
    if (res.status === 200) {
        authShowApp();
        initWebSocket();
        loadAllConfigs();
    } else {
        _authToken = '';
        localStorage.removeItem('aei_token');
        authHideApp();
    }
}

function logout() {
    if (!confirm('Confirm Logout?')) return;
    api('/api/logout', 'POST');
    _authToken = '';
    localStorage.removeItem('aei_token');
    if (_ws) { _ws.close(); _ws = null; }
    authHideApp();
}

// Enter key on login form
document.addEventListener('DOMContentLoaded', () => {
    const passInput = document.getElementById('auth-pass');
    if (passInput) {
        passInput.addEventListener('keydown', e => { if (e.key === 'Enter') authLogin(); });
    }
    const userInput = document.getElementById('auth-user');
    if (userInput) {
        userInput.addEventListener('keydown', e => { if (e.key === 'Enter') authLogin(); });
    }
});

// ============================================================
// BINARY WEBSOCKET
// ============================================================
function buildWsFrame(cmd, payload) {
    const len = payload ? payload.length : 0;
    const buf = new Uint8Array(5 + len);
    buf[0] = 0x23; // '#'
    buf[1] = cmd;
    buf[2] = len & 0xFF;
    buf[3] = (len >> 8) & 0xFF;
    if (payload) buf.set(payload, 4);
    buf[4 + len] = 0x0A; // '\n'
    return buf.buffer;
}

function wsSend(cmd, payload) {
    if (!_ws || _ws.readyState !== WebSocket.OPEN) return false;
    _ws.send(buildWsFrame(cmd, payload));
    return true;
}

function initWebSocket() {
    if (_ws && _ws.readyState <= WebSocket.OPEN) return;

    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    _ws = new WebSocket(`${proto}://${location.host}/ws`);
    _ws.binaryType = 'arraybuffer';

    _ws.onopen = () => {
        _wsConnected = true;
        updateWsIndicator(true);
        // kick flipbit
        scheduleFlipbit();
    };

    _ws.onclose = () => {
        _wsConnected = false;
        updateWsIndicator(false);
        // Reconnect after 3 s
        setTimeout(initWebSocket, 3000);
    };

    _ws.onerror = () => {
        _wsConnected = false;
        updateWsIndicator(false);
    };

    _ws.onmessage = e => handleWsMessage(e.data);
}

function handleWsMessage(raw) {
    const data = new Uint8Array(raw);
    if (data.length < 5)            return;
    if (data[0] !== 0x23)           return; // '#'
    const cmd  = data[1];
    const len  = data[2] | (data[3] << 8);
    if (data.length < 5 + len)      return;
    if (data[4 + len] !== 0x0A)     return; // '\n'
    const pay  = data.slice(4, 4 + len);

    switch (cmd) {
    case WS_S_PONG:        break;
    case WS_S_STATUS:      handleStatus(pay);    break;
    case WS_S_WIFI_SCAN:   handleScanResult(pay);break;
    case WS_S_MODBUS_DATA: handleModbusData(pay);break;
    case WS_S_UART_DATA:   handleUartData(pay);  break;
    case WS_S_FLIPBIT_ECHO:handleFlipEcho(pay);  break;
    case WS_S_TEST_RESULT: handleTestResult(pay);break;
    case WS_S_LOG:         handleWsLog(pay);     break;
    default: break;
    }
}

// ---- Status handler ----
// [wifi_rssi:1][wifi_conn:1][lora_rssi:1][lora_conn:1][heap:4LE][uptime:4LE][spiffs_pct:1][ws_clients:1]
function handleStatus(p) {
    if (p.length < 14) return;
    const rssi     = new Int8Array([p[0]])[0];
    const wifiConn = p[1];
    const heap     = p[4] | (p[5]<<8) | (p[6]<<16) | (p[7]<<24);
    const uptime   = p[8] | (p[9]<<8) | (p[10]<<16) | (p[11]<<24);
    const spiffsPct= p[12];

    // Update diagnostics panel
    const rssiEl = document.getElementById('d-rssi');
    if (rssiEl) rssiEl.innerText = rssi + ' dBm';

    const heapEl = document.getElementById('d-heap');
    if (heapEl) heapEl.innerText = (heap / 1024).toFixed(1) + ' KB';

    const upEl = document.getElementById('d-uptime');
    if (upEl) upEl.innerText = fmtUptime(uptime);

    const spEl = document.getElementById('d-spiffs');
    if (spEl) spEl.innerText = spiffsPct + '%';

    const wifiEl = document.getElementById('d-wifi');
    if (wifiEl) {
        wifiEl.innerText = wifiConn ? 'Connected' : 'Disconnected';
        wifiEl.style.color = wifiConn ? 'var(--success-color)' : 'var(--danger-color)';
    }
    // Also update network section status fields
    const staStat = document.getElementById('q_sta_status');
    if (staStat) {
        staStat.value = wifiConn ? 'Connected' : 'Disconnected';
        staStat.style.color = wifiConn ? 'var(--success-color)' : 'var(--danger-color)';
    }
    const nStaStat = document.getElementById('n_sta_status');
    if (nStaStat) {
        nStaStat.value = wifiConn ? 'Connected' : 'Disconnected';
        nStaStat.style.color = wifiConn ? 'var(--success-color)' : 'var(--danger-color)';
    }
}

function fmtUptime(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${h}h ${m}m ${s}s`;
}

// ---- WiFi scan result handler ----
// [count:1] per: [rssi:int8][auth:1][ch:1][ssid_len:1][ssid:N]
function handleScanResult(p) {
    // Always cancel timeout and reset buttons regardless of result count
    if (_scanTimeout) { clearTimeout(_scanTimeout); _scanTimeout = null; }
    document.querySelectorAll('.scan-btn').forEach(btn => {
        btn.innerText = 'SCAN'; btn.disabled = false;
    });

    // Frame: [count:1] per-net: [rssi:i8][auth:1][ch:1][bssid:6][ssid_len:1][ssid:N]
    _wsScanNets = [];
    if (p.length >= 1) {
        const count = p[0];
        let pos = 1;
        // Maps ESP32 wifi_auth_mode_t index → <select> option value
        const AUTH_TO_SEC = [
            'OPEN',             // 0 WIFI_AUTH_OPEN
            'WPA_PSK',          // 1 WIFI_AUTH_WEP  (nearest match)
            'WPA_PSK',          // 2 WIFI_AUTH_WPA_PSK
            'WPA2_PSK',         // 3 WIFI_AUTH_WPA2_PSK
            'WPA2_PSK',         // 4 WIFI_AUTH_WPA_WPA2_PSK
            'WPA2_PSK',         // 5 WIFI_AUTH_WPA2_ENTERPRISE
            'WPA3_SAE',         // 6 WIFI_AUTH_WPA3_PSK
            'WPA3_WPA2_MIXED',  // 7 WIFI_AUTH_WPA2_WPA3_PSK
            'WPA2_PSK',         // 8 WIFI_AUTH_WAPI_PSK
        ];
        for (let i = 0; i < count; i++) {
            if (pos + 10 > p.length) break;          // rssi+auth+ch+bssid(6)+ssid_len = 10 minimum
            const rssi  = new Int8Array([p[pos]])[0]; pos++;
            const auth  = p[pos++];
            const ch    = p[pos++];
            // BSSID: 6 raw bytes → "AA:BB:CC:DD:EE:FF"
            const bssid = Array.from(p.slice(pos, pos + 6))
                .map(b => b.toString(16).padStart(2, '0').toUpperCase())
                .join(':');
            pos += 6;
            const sl    = p[pos++];
            if (pos + sl > p.length) break;          // guard: ssid bytes in bounds
            const ssid  = new TextDecoder().decode(p.slice(pos, pos + sl)); pos += sl;
            const sec   = AUTH_TO_SEC[auth] || 'WPA2_PSK';
            _wsScanNets.push({ ssid, bssid, rssi, auth, ch, sec });
        }
    }
    openWifiModal();
    renderWifiList();
}

// ---- Modbus data handler ----
// [count:2LE] per: [uniqueId:2LE][uid:1][type:1][val:8]
function handleModbusData(p) {
    if (p.length < 2) return;
    const count = p[0] | (p[1] << 8);
    for (let i = 0; i < count; i++) {
        const off = 2 + i * 12;
        if (off + 12 > p.length) break;
        const uid_val = p[off] | (p[off+1]<<8);
        // const uid  = p[off+2];
        const type = p[off+3];
        const valBytes = p.slice(off+4, off+12);
        const decoded  = decodeModbusValue(type, valBytes);
        // Update Value column in modbus table rows with matching reg id
        updateRegValue(uid_val, decoded);
    }
}

function decodeModbusValue(type, bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    try {
        switch (type) {
        case 0: return dv.getInt8(0);
        case 1: return dv.getInt16(0, true);
        case 2: return dv.getInt32(0, true);
        case 3: return dv.getBigInt64(0, true).toString();
        case 4: return dv.getUint8(0);
        case 5: return dv.getUint16(0, true);
        case 6: return dv.getUint32(0, true);
        case 7: return dv.getBigUint64(0, true).toString();
        case 9: return dv.getFloat32(0, true).toFixed(4);
        case 10:return dv.getFloat64(0, true).toFixed(6);
        default:return '--';
        }
    } catch { return '--'; }
}

function updateRegValue(uniqueId, value) {
    document.querySelectorAll('.reg-id-input').forEach(inp => {
        if (parseInt(inp.value) === uniqueId) {
            const row = inp.closest('tr');
            if (!row) return;
            const valInput = row.querySelector('td:nth-last-child(2) input');
            if (valInput) valInput.value = value;
        }
    });
}

// ---- UART data handler ----
function handleUartData(p) {
    const mode = document.getElementById('q_t_decode_mode')?.value || 'ASCII';
    let text = '';
    if (mode === 'HEX') {
        text = Array.from(p).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
    } else if (mode === 'DECIMAL') {
        text = Array.from(p).join(' ');
    } else {
        text = new TextDecoder().decode(p);
    }
    const ts   = new Date().toLocaleTimeString();
    const line = `[${ts}] RX: ${text}\n`;
    ['q_t_monitor','c_t_monitor'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.value += line; el.scrollTop = el.scrollHeight; }
    });
}

// ---- Flipbit latency ----
function scheduleFlipbit() {
    setTimeout(doFlipbit, 1000);
}
function doFlipbit() {
    if (!_wsConnected) { scheduleFlipbit(); return; }
    _flipSeq = (Math.random() * 0xFFFFFFFF) >>> 0;
    _flipTime = performance.now();
    const seq = new Uint8Array(4);
    new DataView(seq.buffer).setUint32(0, _flipSeq, true);
    wsSend(WS_C_FLIPBIT, seq);
    scheduleFlipbit();
}
function handleFlipEcho(p) {
    if (p.length < 4) return;
    const seq = new DataView(p.buffer, p.byteOffset, 4).getUint32(0, true);
    if (seq !== _flipSeq) return;
    const rtt = Math.round(performance.now() - _flipTime);
    const el  = document.getElementById('d-rtt');
    if (el) el.innerText = rtt + ' ms';
}

// ---- Test result ----
// Payload from ESP32:
//   Short  (1 byte):  [0x00] → frame build failed or no response
//   Full   (N bytes): [ok:1][raw_len:2LE][raw:N][dtype:1][val:8]
//     ok=0x01 → parsed OK + decoded value in val[8] (little-endian)
//     ok=0x02 → got bytes but could not parse valid RTU frame
function handleTestResult(p) {
    if (p.length < 1) return;
    const ok = p[0];

    if (ok === 0x00 || p.length < 4) {
        // No response from slave or frame build failed
        const msg = (ok === 0x00 && p.length === 1) ? 'No response / Frame failed' : 'No response';
        ['q_t_decode','c_t_decode'].forEach(id => {
            const el = document.getElementById(id); if (el) el.value = msg;
        });
        ['q_t_raw','c_t_raw'].forEach(id => {
            const el = document.getElementById(id); if (el) el.value = '';
        });
        return;
    }

    const rawLen  = p[1] | (p[2] << 8);
    if (p.length < 3 + rawLen + 1 + 8) return;

    const rawBytes = p.slice(3, 3 + rawLen);
    const dtype    = p[3 + rawLen];
    const valBytes = p.slice(4 + rawLen, 12 + rawLen);

    // Show raw bytes as hex string
    const rawHex = Array.from(rawBytes)
        .map(b => b.toString(16).padStart(2, '0').toUpperCase())
        .join(' ');
    ['q_t_raw','c_t_raw'].forEach(id => {
        const el = document.getElementById(id); if (el) el.value = rawHex;
    });

    // Show decoded value (val[8] bytes are already little-endian from ESP32)
    const decoded = (ok === 0x01) ? decodeModbusValue(dtype, valBytes) : 'Bad frame';
    ['q_t_decode','c_t_decode'].forEach(id => {
        const el = document.getElementById(id); if (el) el.value = decoded;
    });
}

// ---- Log handler ----
function handleWsLog(p) {
    if (p.length < 2) return;
    const msg = new TextDecoder().decode(p.slice(1));
    console.log('[WS LOG]', msg);
}

// ---- WS indicator ----
function updateWsIndicator(connected) {
    const el = document.getElementById('d-ws');
    if (!el) return;
    el.innerText = connected ? 'Connected' : 'Disconnected';
    el.style.color = connected ? 'var(--success-color)' : 'var(--danger-color)';
}

// ============================================================
// LOAD ALL CONFIGS  (called after successful login)
// ============================================================
async function loadAllConfigs() {
    await Promise.all([
        loadNetConfig(),
        loadUartConfig(),
        loadSocketConfig(),
        loadAppConfig(),
        loadDeviceInfo(),
        loadJobs()
    ]);
}

// ---- Network Config ----
async function loadNetConfig() {
    const res = await api('/api/config/network');
    if (res.status !== 200 || !res.data) return;
    const d = res.data;
    // wifi mode: 1=STA 2=AP 3=AP_STA
    const modeMap = {1:'STA', 2:'AP', 3:'AP_STA', 0:'STA'};
    const mode = modeMap[d.wifi_mode] || 'STA';
    ['q_mode','n_mode'].forEach(id => setVal(id, mode));

    // wifi_auth_mode_t: 0=OPEN,1=WEP,2=WPA_PSK,3=WPA2_PSK,
    //                   4=WPA/WPA2,5=WPA2_ENT,6=WPA3_PSK,7=WPA2/WPA3
    const secMap = {0:'OPEN',1:'WEP',2:'WPA_PSK',3:'WPA2_PSK',
                    4:'WPA2_PSK',5:'WPA2_PSK',6:'WPA3_SAE',7:'WPA3_WPA2_MIXED'};
    ['q_sta_ssid','n_sta_ssid'].forEach(id => setVal(id, d.sta_ssid || ''));
    ['q_sta_bssid','n_sta_bssid'].forEach(id => setVal(id, d.sta_bssid || ''));
    ['q_sta_pass','n_sta_pass'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.value = decryptPassword(d.sta_password_enc || '');
        el.type = 'password';
        el.placeholder = d.sta_has_password ? '●●●●●●●● (leave blank to keep)' : 'Enter password';
        el.classList.toggle('pass-is-saved', !!d.sta_has_password);
        // Reset eye button to closed state
        const btn = el.parentElement && el.parentElement.querySelector('.eye-btn');
        if (btn) { btn.classList.remove('eye-open'); btn.title = 'Show password'; }
    });
    ['q_ap_pass','n_ap_pass'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.value = decryptPassword(d.ap_password_enc || '');
        el.type = 'password';
        el.placeholder = d.ap_has_password ? '●●●●●●●● (leave blank to keep)' : 'Enter password';
        el.classList.toggle('pass-is-saved', !!d.ap_has_password);
        const btn = el.parentElement && el.parentElement.querySelector('.eye-btn');
        if (btn) { btn.classList.remove('eye-open'); btn.title = 'Show password'; }
    });
    // Password indicator badges
    ['q_sta_pass_ind','n_sta_pass_ind'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = d.sta_has_password ? 'inline' : 'none';
    });
    ['q_ap_pass_ind','n_ap_pass_ind'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = d.ap_has_password ? 'inline' : 'none';
    });
    ['q_sta_sec', 'n_sta_sec' ].forEach(id => setVal(id, secMap[d.sta_security] || 'WPA2_PSK'));
    ['q_sta_dhcp','n_sta_dhcp'].forEach(id => setVal(id, d.sta_dhcp ? 'DYNAMIC' : 'STATIC'));
    ['q_sta_ip',  'n_sta_ip'  ].forEach(id => setVal(id, d.sta_ip   || ''));
    ['q_sta_mask','n_sta_mask'].forEach(id => setVal(id, d.sta_mask  || ''));
    ['q_sta_gate','n_sta_gate'].forEach(id => setVal(id, d.sta_gw    || ''));
    ['q_sta_dns', 'n_sta_dns' ].forEach(id => setVal(id, d.sta_dns   || ''));
    ['q_ap_ssid', 'n_ap_ssid' ].forEach(id => setVal(id, d.ap_ssid  || ''));
    ['q_ap_sec',  'n_ap_sec'  ].forEach(id => setVal(id, secMap[d.ap_security] || 'WPA2_PSK'));
    ['q_ap_dhcp', 'n_ap_dhcp' ].forEach(id => setVal(id, d.ap_dhcp  ? 'DYNAMIC' : 'STATIC'));
    ['q_ap_ip',   'n_ap_ip'   ].forEach(id => setVal(id, d.ap_ip    || ''));
    ['q_ap_mask', 'n_ap_mask' ].forEach(id => setVal(id, d.ap_mask  || ''));
    ['q_ap_gate', 'n_ap_gate' ].forEach(id => setVal(id, d.ap_gw    || ''));
    ['q_ap_dns',  'n_ap_dns'  ].forEach(id => setVal(id, d.ap_dns   || ''));
    ['q_power_save','n_power_save'].forEach(id => setVal(id, d.power_save ? 'YES' : 'NO'));

    const chVal = String(d.ap_channel || 6);
    ['q_ap_channel','n_ap_channel'].forEach(id => setVal(id, chVal));

    // Live address: what the Wi-Fi client really has now (the DHCP lease), read by the board from its network stack; never the stored static value
    const curIp = d.cur_ip || '';
    const stTxt = curIp ? 'Connected  ' + curIp + (d.sta_dhcp ? '  (DHCP)' : '  (static)') : 'Not connected (no IP address)';
    ['q_sta_status','n_sta_status'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.value = stTxt; el.style.color = curIp ? 'var(--success-color)' : 'var(--danger-color)'; }
    });
    const dw = document.getElementById('d-wifi');
    if (dw) { dw.innerText = curIp ? 'Connected  ' + curIp : 'Not connected'; dw.style.color = curIp ? 'var(--success-color)' : 'var(--danger-color)'; }

    updateNetworkModeUI();
    toggleDHCP();
    togglePassword();
}

// ---- UART Config ----
async function loadUartConfig() {
    const res = await api('/api/config/uart');
    if (res.status !== 200 || !res.data) return;
    const d = res.data;
    const baudStr = String(d.baudrate || 115200);
    ['c_baud','q_c_baud'].forEach(id => setVal(id, baudStr));
    const dataStr = String(d.databits || 8);
    ['c_data','q_c_data'].forEach(id => setVal(id, dataStr));
    const parMap = {0:'NONE',1:'EVEN',2:'ODD'};
    const parVal = parMap[d.parity] || 'NONE';
    ['c_parity','q_c_parity'].forEach(id => setVal(id, parVal));
    const stopStr = String(d.stopbits || 1);
    ['c_stop','q_c_stop'].forEach(id => setVal(id, stopStr));
    const rs485Val = d.rs485 ? 'YES' : 'NO';
    ['c_rs485','q_c_rs485'].forEach(id => setVal(id, rs485Val));
    const rs485AutoVal = d.rs485_auto ? 'YES' : 'NO';
    ['c_rs485_auto','q_c_rs485_auto'].forEach(id => setVal(id, rs485AutoVal));
    const flowMap = {0:'NONE',1:'RTS_CTS'};
    const flowVal = flowMap[d.flow_control] || 'NONE';
    ['c_flow','q_c_flow'].forEach(id => setVal(id, flowVal));

    // Also load App Config for Protocol Bridge and Polling
    const resApp = await api('/api/config/app');
    if (resApp.status === 200 && resApp.data) {
        const da = resApp.data;
        const appModeMap = {0:'TRANSPARENT', 1:'MODBUS_RTU_TCP', 2:'APPLICATION'};
        const appModeVal = appModeMap[da.app_mode] || 'TRANSPARENT';
        ['c_proto','q_c_proto'].forEach(id => setVal(id, appModeVal));
        const pollVal = da.polling ? 'YES' : 'NO';
        ['c_polling','q_c_polling'].forEach(id => setVal(id, pollVal));
    }
}

// ---- Socket Config ----
async function loadSocketConfig() {
    const res = await api('/api/config/socket');
    if (res.status !== 200 || !res.data) return;
    const d = res.data;
    // protocol: 0=TCP 1=UDP 2=MQTT
    // mode:     0=CLIENT 1=SERVER
    const protoMap = {0:'TCP',1:'UDP',2:'MQTT'};
    const modeMap  = {0:'CLIENT',1:'SERVER'};

    if (d.protocol === 2) {
        setVal('mqtt_state', 'ENABLE');
        setVal('mqtt_ip', d.mqtt_broker || '');
        const mqttPortEl = document.getElementById('mqtt_port');
        if (mqttPortEl) mqttPortEl.value = d.mqtt_port || 1883;
        setVal('mqtt_client_id',    d.mqtt_client_id   || '');
        setVal('mqtt_pub_topic',    d.mqtt_pub_topic   || '/rebus/');
        setVal('mqtt_sub_topic',    d.mqtt_sub_topic   || '/rebus/sub/data/');
        setVal('mqtt_merge_topic',  d.mqtt_merge_topic || '/rebus/pack/');
        const qosEl = document.getElementById('mqtt_qos');
        if (qosEl) qosEl.value = d.mqtt_qos || 0;
    } else {
        setVal('out_proto', protoMap[d.protocol] || 'TCP');
        setVal('out_mode',  modeMap[d.mode]  || 'CLIENT');
        setVal('out_port', d.port); setVal('out_addr', d.addr || '');
        setVal('out_backup', d.backup ? 'YES' : 'NO'); setVal('out_max', d.max); setVal('out_timeout', d.timeout); setVal('out_auth', d.auth ? 'YES' : 'NO');
        setVal('sd_state', d.dist ? 'YES' : 'NO');
        setVal('out_acl', d.acl_mode ? 'SPECIFY' : 'AUTO'); setVal('out_reply', d.acl_dev ? 'DEV' : 'SRC'); aclFill(d.acl_ips || []);
        setVal('reg_type', d.reg_type || 'off'); setVal('reg_manner', d.reg_every ? 'every' : 'first'); setVal('reg_cloud_id', d.reg_cloud_id || '');
        setVal('reg_cloud_psw', d.reg_cloud_psw || ''); setVal('reg_usr', d.reg_usr || '');
        setVal('hb_state', d.hb_on ? 'on' : 'off'); setVal('hb_dir', d.hb_dir || 'NET'); setVal('hb_data', d.hb_data || ''); setVal('hb_time', d.hb_time || 30);
        setVal('af_state', d.af_on ? 'enable' : 'disable'); setVal('af_time', d.af_time || 500); setVal('af_len', d.af_len || 1024);
    }
    toggleTcpUdpUI();
    toggleMqttUI();
    toggleOutboundFields();
}

// ---- App Config ----
async function loadAppConfig() {
    const res = await api('/api/config/app');
    if (res.status !== 200 || !res.data) return;
    const d = res.data;
    const modeMap = {0:'TRANSPARENT',1:'MODBUS_RTU_TCP',2:'APPLICATION'};
    setVal('a_proto',  modeMap[d.app_mode] || 'TRANSPARENT');
    setVal('a_polling', d.polling ? 'YES' : 'NO'); hbNotice();
    const sendMap  = {0:'AGGREGATED',1:'TRANSPARENT'};
    setVal('a_package', sendMap[d.send_method] || 'AGGREGATED');
    setVal('a_interval', d.interval || 1000); setVal('a_same', d.same_interval === 0 ? 'NO' : 'YES');
    applyGlobalInterval();
}

// Same Interval = YES: every device card shows and uses the Pulling Interval
function applyGlobalInterval() {
    const same = document.getElementById('a_same')?.value !== 'NO', ms = document.getElementById('a_interval')?.value || 1000;
    document.querySelectorAll('.d-interval').forEach(e => { if (same) e.value = ms; e.disabled = same; });
}

// ---- Device Info ----
async function loadDeviceInfo() {
    const res = await api('/api/device/info');
    if (res.status !== 200 || !res.data) return;
    const d = res.data;
    setVal('d_name', d.device_name || '');
    const fwEl = document.querySelector('#device input[readonly][placeholder]');
    // Find readonly inputs by value pattern (firmware, hardware, mac)
    const allReadonly = document.querySelectorAll('#device input[readonly]');
    allReadonly.forEach(el => {
        if (el.id === 'd_name') return;
    });
    // Set specific readonly fields if they have IDs
    const fw = document.getElementById('d_fw_ver');
    if (fw) fw.value = d.fw_version || '';
    const hw = document.getElementById('d_hw_ver');
    if (hw) hw.value = d.hw_version || '';
    const mac = document.getElementById('d_mac');
    if (mac) mac.value = d.mac || '';
    const heap = document.getElementById('d_heap');
    if (heap) heap.value = ((d.heap||0)/1024).toFixed(1) + ' KB';
}

// ---- Jobs ----
async function loadJobs() {
    const res = await api('/api/config/jobs');
    if (res.status !== 200 || !Array.isArray(res.data)) return;
    if (res.data.length === 0) return;

    // Clear existing device cards and rebuild from API data
    const container = document.getElementById('modbusDevicesContainer');
    if (!container) return;
    container.innerHTML = '';
    deviceCount = 0;
    globalRegisterIdCounter = 1000;

    const typeNames = {
        0:'INT8',  1:'INT16',  2:'INT32',  3:'INT64',
        4:'UINT8', 5:'UINT16', 6:'UINT32', 7:'UINT64',
        8:'FLOAT16', 9:'FLOAT32', 10:'FLOAT64'
    };

    // One device card per Modbus slave. A job with `src` was made by a "Copy Registers From" (G token): its slave is a follower of the
    // slave that has job `src`; the followers are made after the devices they follow.
    const groups = {}, fol = {}, byIndex = {};
    res.data.forEach(job => {
        byIndex[job.id] = job;
        const g = job.src != null ? fol : groups;
        if (!g[job.uid]) g[job.uid] = { uid: job.uid, interval: job.interval, jobs: [] };
        g[job.uid].jobs.push(job);
    });
    const cardOf = {};                                   // slave id -> device id of its card
    Object.values(groups).forEach(group => {
        const regs = group.jobs.map(job => ({
            id:   job.id,
            name: `Reg_${job.addr}`,
            func: job.fc,
            uid:  job.uid,
            addr: job.addr,
            qty:  job.qty,
            type: typeNames[job.type] || 'FLOAT32',
            val:  '--'
        }));
        cardOf[group.uid] = createNewDevice({
            name:     `Device UID ${group.uid}`,
            mode:     'SINGLE',
            interval: group.interval || 1000,
            regs
        });
    });
    Object.values(fol).forEach(group => {
        const src = byIndex[group.jobs[0].src], source = src && cardOf[src.uid];
        if (!source) return;                             // cannot happen with a text this page saved
        createNewDevice({
            name:     `Device UID ${group.uid}`,
            mode:     'SINGLE',
            interval: group.interval || 1000,
            uid:      group.uid,
            linkedTo: source
        });
    });
    updateCopyFromDropdowns();
}

// ---- Helper ----
function setVal(id, val) {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = val;
}

// ============================================================
// ============================================================
// SAVE STATUS + EFFECT BADGE SYSTEM
// ============================================================
//
// The backend returns {"ok":true,"effect":"live"|"reconnect"|"restart"}
// with every config POST. The frontend reads that and shows the
// appropriate coloured badge so the user knows when their change
// takes effect.
//
//   live      → 🟢 active immediately, no restart/reconnect needed
//   reconnect → 🟡 active after WiFi reconnects (~5 s); webserver stays up via AP
//   restart   → 🔴 saved to flash, only active after full device reboot
//
// Badge elements live next to every status-indicator span:
//   <span id="badge_<key>" class="effect-badge …">…</span>
// ============================================================

// Effect-type → CSS class + human label
const EFFECT_TYPE = {
    live:      { cls: 'badge-live',      label: '● Active Now'            },
    reconnect: { cls: 'badge-reconnect', label: '⟳ Active After Reconnect' },
    restart:   { cls: 'badge-restart',   label: '↺ Restart Required'      },
};

// Frontend fallback classification (used if backend doesn't return effect)
const EFFECT_FALLBACK = {   // the W610 reads every setting at boot (stock pages, Modbus engine), so all of them need a restart
    net_wifi: 'restart', quick: 'restart', net_eth: 'restart', comm_low: 'restart', quick_comm_low: 'restart',
    comm_high: 'restart', app_modbus: 'restart', device_info: 'restart',
};

// Show the effect badge for a given statusId using an explicit effect string
function showEffectBadgeForStatus(statusId, effectType) {
    const key  = statusId.replace(/^status_/, '');
    const el   = document.getElementById('badge_' + key);
    if (!el) return;
    const info = EFFECT_TYPE[effectType];
    if (!info) return;
    el.className    = 'effect-badge ' + info.cls + ' show';
    el.textContent  = info.label;
    if (effectType === 'restart') setRestartPending(true);
}

// A saved change stays "restart required" after a page reload, until the board is restarted from this page
// (the Rebus firmware sends this as a status flag; the stock W610 has no such flag, so the browser keeps it).
function setRestartPending(on, keep) {
    try { if (!on) localStorage.removeItem('usr_restart_pending'); } catch (e) {}
    if (on && !keep) rememberUptime();
    document.querySelectorAll('.effect-badge').forEach(el => {
        if (on) { el.className = 'effect-badge badge-restart show'; el.textContent = EFFECT_TYPE.restart.label; }
        else el.classList.remove('show');
    });
}
// The board's uptime (U line of vals.html) is kept with the flag. A power cycle or a reset button restarts the uptime, so the
// page sees "the board restarted since the save" and drops the flag, however the board was restarted.
function boardUp() { return fetch('/EN/vals.html', { cache: 'no-store' }).then(r => r.text()).then(t => { const m = /^U,(\d+)/m.exec(t); return m ? +m[1] : null; }).catch(() => null); }
function rememberUptime() {
    boardUp().then(up => { try { localStorage.setItem('usr_restart_pending', JSON.stringify({ up: up, t: Date.now() })); } catch (e) {} });
}
function checkRestarted() {
    let v; try { v = localStorage.getItem('usr_restart_pending'); } catch (e) { return; }
    if (!v) return;
    let o; try { o = JSON.parse(v); } catch (e) { o = null; }
    if (!o || typeof o.up !== 'number') return;           // no uptime was known at the save: keep the flag until Reboot from this page
    boardUp().then(up => {
        if (up === null) return;
        const el = (Date.now() - o.t) / 1000, du = up - o.up;
        if (du < 0 || Math.abs(du - el) > 15 + 0.1 * el) setRestartPending(false);   // the uptime did not grow like the clock: restarted
    });
}
document.addEventListener('DOMContentLoaded', () => { try { if (localStorage.getItem('usr_restart_pending')) { setRestartPending(true, true); checkRestarted(); } } catch (e) {} setInterval(checkRestarted, 15000); });

// Legacy helper (used by dual-panel comm_low path)
function showEffectBadge(badgeKey, effectOverride) {
    const effectType = effectOverride || EFFECT_FALLBACK[badgeKey];
    const el = document.getElementById('badge_' + badgeKey);
    if (!el) return;
    const info = EFFECT_TYPE[effectType];
    if (!info) return;
    el.className   = 'effect-badge ' + info.cls + ' show';
    el.textContent = info.label;
}

// Main status display — effect param comes from res.data.effect
function showSaveStatus(statusId, state, msg, effect) {
    const el = document.getElementById(statusId);
    if (!el) return;

    if (state === 'saving') {
        el.innerText = 'Saving…';
        el.className = 'status-indicator status-saving';
        // Hide any stale badge while saving
        const badgeEl = document.getElementById('badge_' + statusId.replace(/^status_/, ''));
        if (badgeEl) badgeEl.classList.remove('show');

    } else if (state === 'ok') {
        el.innerText = msg || 'Saved!';
        el.className = 'status-indicator status-saved';
        // Show badge — prefer backend-supplied effect, fall back to frontend map
        const resolvedEffect = effect || EFFECT_FALLBACK[statusId.replace(/^status_/, '')];
        showEffectBadgeForStatus(statusId, resolvedEffect);
        setTimeout(() => { el.className = 'status-indicator'; }, 2500);

    } else {
        el.innerText = msg ? 'Error: ' + msg : 'Error';          // the reason, so the user knows what to fix
        el.className = 'status-indicator';
        el.style.color = 'var(--danger-color)';
        setTimeout(() => { el.className = 'status-indicator'; el.style.color = ''; }, msg ? 8000 : 3000);
    }
}

async function saveConfig(type) {
    if (type === 'net_wifi' || type === 'quick') {
        const statusId = (type === 'quick') ? 'status_quick' : 'status_net_wifi';
        showSaveStatus(statusId, 'saving');
        // wifi_auth_mode_t: OPEN=0,WEP=1,WPA_PSK=2,WPA2_PSK=3,WPA3/WPA2=7,WPA3=6
        const secMapRev = {'OPEN':0,'WEP':1,'WPA_PSK':2,'WPA2_PSK':3,'WPA3_WPA2_MIXED':7,'WPA3_SAE':6};
        const modeMapRev = {'STA':1,'AP':2,'AP_STA':3};
        const staPwd = getVal('q_sta_pass','n_sta_pass');
        const apPwd  = getVal('q_ap_pass', 'n_ap_pass');
        const body = {
            wifi_mode:    modeMapRev[getVal('q_mode','n_mode')] || 1,
            sta_ssid:     getVal('q_sta_ssid','n_sta_ssid'),
            sta_bssid:    getVal('q_sta_bssid','n_sta_bssid'),
            sta_dhcp:     (getVal('q_sta_dhcp','n_sta_dhcp') === 'DYNAMIC'),
            sta_ip:       getVal('q_sta_ip','n_sta_ip'),
            sta_mask:     getVal('q_sta_mask','n_sta_mask'),
            sta_gw:       getVal('q_sta_gate','n_sta_gate'),
            sta_dns:      getVal('q_sta_dns','n_sta_dns'),
            sta_security: secMapRev[getVal('q_sta_sec','n_sta_sec')] ?? 3,
            ap_ssid:      getVal('q_ap_ssid','n_ap_ssid'),
            ap_security:  secMapRev[getVal('q_ap_sec','n_ap_sec')] ?? 3,
            ap_dhcp:      (getVal('q_ap_dhcp','n_ap_dhcp') === 'DYNAMIC'),
            ap_channel:   parseInt(getVal('q_ap_channel','n_ap_channel')) || 6,
            ap_ip:        getVal('q_ap_ip','n_ap_ip'),
            ap_mask:      getVal('q_ap_mask','n_ap_mask'),
            ap_gw:        getVal('q_ap_gate','n_ap_gate'),
            ap_dns:       getVal('q_ap_dns','n_ap_dns'),
            power_save:   (getVal('q_power_save','n_power_save') === 'YES')
        };
        // Only include passwords if user typed something (blank = keep existing)
        if (staPwd) body.sta_password = staPwd;
        if (apPwd)  body.ap_password  = apPwd;
        const res = await api('/api/config/network', 'POST', body);
        const ok = res.data && res.data.ok;
        showSaveStatus(statusId, ok ? 'ok' : 'err', ok ? 'Saved! Reconnecting…' : 'Save Failed', res.data?.effect);
        if (ok) { clearDirty('net_wifi'); clearDirty('net_quick'); }

    } else if (type === 'comm_low') {
        showSaveStatus('status_comm_low', 'saving');
        showSaveStatus('status_quick_comm_low', 'saving');
        const parMap = {'NONE':0,'EVEN':1,'ODD':2};
        const flowMapRev = {'NONE':0,'RTS_CTS':1};
        const body = {
            baudrate:     parseInt(getVal('c_baud','q_c_baud') || 115200),
            databits:     parseInt(getVal('c_data','q_c_data') || 8),
            parity:       parMap[getVal('c_parity','q_c_parity')] ?? 0,
            stopbits:     parseInt(getVal('c_stop','q_c_stop') || 1),
            rs485:        (getVal('c_rs485','q_c_rs485') === 'YES'),
            rs485_auto:   (getVal('c_rs485_auto','q_c_rs485_auto') === 'YES'),
            flow_control: flowMapRev[getVal('c_flow','q_c_flow')] ?? 0
        };
        const res = await api('/api/config/uart', 'POST', body);

        // polling belongs to Application Settings, not to this panel

        const uartStat = res.data && res.data.ok ? 'ok' : 'err';
        showSaveStatus('status_comm_low',       uartStat, 'UART/App Saved', res.data?.effect);
        showSaveStatus('status_quick_comm_low', uartStat, 'UART/App Saved', res.data?.effect);
        if (uartStat === 'ok') {
            clearDirty('comm_low');
            showEffectBadge('comm_low',       res.data?.effect);
            showEffectBadge('quick_comm_low', res.data?.effect);
        }

    } else if (type === 'comm_high') {
        showSaveStatus('status_comm_high', 'saving');
        const mqttEnabled = document.getElementById('mqtt_state')?.value === 'ENABLE';
        let body = {};
        if (mqttEnabled) {
            body = {
                protocol: 2, mode: 0,
                tcp_port: 0, tcp_server: '0.0.0.0',
                udp_port: 0, udp_server: '0.0.0.0',
                mqtt_broker:      document.getElementById('mqtt_ip')?.value || '',
                mqtt_port:        parseInt(document.getElementById('mqtt_port')?.value || 1883),
                mqtt_client_id:   document.getElementById('mqtt_client_id')?.value || '',
                mqtt_username:    document.getElementById('mqtt_user')?.value || '',
                mqtt_password:    document.getElementById('mqtt_pass')?.value || '',
                mqtt_pub_topic:   document.getElementById('mqtt_pub_topic')?.value || '/rebus/',
                mqtt_sub_topic:   document.getElementById('mqtt_sub_topic')?.value || '/rebus/sub/',
                mqtt_merge_topic: document.getElementById('mqtt_merge_topic')?.value || '/rebus/pack/',
                mqtt_qos:         parseInt(document.getElementById('mqtt_qos')?.value || 0)
            };
        } else {
            const v = id => document.getElementById(id)?.value;
            body = {
                protocol: v('out_proto') === 'UDP' ? 1 : 0, mode: v('out_mode') === 'SERVER' ? 1 : 0,
                port: parseInt(v('out_port')), addr: v('out_addr'), backup: v('out_backup') === 'YES',
                max: parseInt(v('out_max')), timeout: parseInt(v('out_timeout')), auth: v('out_auth') === 'YES',
                dist: v('sd_state') === 'YES',
                acl_mode: v('out_acl') === 'SPECIFY', acl_dev: v('out_reply') === 'DEV', acl_ips: aclRead(),
                reg_type: v('reg_type'), reg_every: v('reg_manner') === 'every', reg_cloud_id: v('reg_cloud_id'), reg_cloud_psw: v('reg_cloud_psw'), reg_usr: v('reg_usr'),
                hb_on: v('hb_state') === 'on', hb_dir: v('hb_dir'), hb_data: v('hb_data'), hb_time: parseInt(v('hb_time')),
                af_on: v('af_state') === 'enable', af_time: parseInt(v('af_time')), af_len: parseInt(v('af_len'))
            };
        }
        const res = await api('/api/config/socket', 'POST', body);
        showSaveStatus('status_comm_high', res.data && res.data.ok ? 'ok' : 'err', 'Socket Saved', res.data?.effect);
        if (res.data && res.data.ok) clearDirty('comm_high');

    } else if (type === 'net_eth') {
        showSaveStatus('status_net_eth', 'ok', 'ETH N/A (WiFi only)');
    }
}

async function saveModbus() {
    showSaveStatus('status_app_modbus', 'saving');

    // Collect app settings
    const appModeMap = {'TRANSPARENT':0,'MODBUS_RTU_TCP':1,'APPLICATION':2};
    const sendMap    = {'AGGREGATED':0,'TRANSPARENT':1};
    const appBody = {
        app_mode:    appModeMap[document.getElementById('a_proto')?.value] || 0,
        polling:     (document.getElementById('a_polling')?.value === 'YES'),
        send_method: sendMap[document.getElementById('a_package')?.value] || 0
    };
    await api('/api/config/app', 'POST', appBody);

    // Clear existing jobs on device then re-upload all
    await api('/api/config/jobs/clear', 'POST');

    // Walk all device cards
    const cards = document.querySelectorAll('.device-card');
    let success = true;
    for (const card of cards) {
        const mode     = card.querySelector('.d-mode')?.value || 'SINGLE';
        const interval = parseInt(card.querySelector('.d-interval')?.value || 1000);
        const rows     = card.querySelectorAll('tbody tr');

        for (const row of rows) {
            const inputs = row.querySelectorAll('input, select');
            const regId  = parseInt(inputs[0]?.value || 0);
            const fc     = parseInt(inputs[2]?.value || 3);
            const uid    = parseInt(inputs[3]?.value || 1);
            const addr   = parseInt(inputs[4]?.value || 0);
            const qty    = parseInt(inputs[5]?.value || 1);
            const typeMap= {'INT8':0,'INT16':1,'INT32':2,'INT64':3,'UINT8':4,'UINT16':5,'UINT32':6,'UINT64':7,'FLOAT16':8,'FLOAT32':9,'FLOAT64':10};
            const dtype  = typeMap[inputs[6]?.value] ?? 9;

            const res = await api('/api/config/jobs/add', 'POST', {
                id: regId, uid, fc, addr, qty, type: dtype, interval
            });
            if (!res.data || !res.data.ok) success = false;
        }
    }
    showSaveStatus('status_app_modbus', success ? 'ok' : 'err', 'Jobs Saved', 'live');
    if (success) clearDirty('app_modbus');
}

// Helper: read from first existing element among multiple ids
function getVal(...ids) {
    for (const id of ids) {
        const el = document.getElementById(id);
        if (el) return el.value;
    }
    return '';
}

// ============================================================
// DEVICE PAGE
// ============================================================
async function saveDevice() {
    showSaveStatus('status_device_info', 'saving');
    const name = document.getElementById('d_name')?.value || '';
    const res  = await api('/api/device/info', 'POST', { device_name: name });
    showSaveStatus('status_device_info', res.data && res.data.ok ? 'ok' : 'err', 'Device Info Saved', res.data?.effect);
}

async function factoryReset() {
    if (!confirm('Factory Reset — this will clear ALL settings and reboot. Continue?')) return;
    await api('/api/device/reset', 'POST');
}

async function reboot() {
    if (!confirm('Reboot Device?')) return;
    const r = await api('/api/device/reboot', 'POST');
    if (r && r.data && r.data.ok) setRestartPending(false);
}

async function changePassword() {
    const currentPass = document.getElementById('user_current_pass')?.value || '';
    const newPass     = document.getElementById('user_new_pass')?.value     || '';
    const confirmPass = document.getElementById('user_confirm_pass')?.value || '';
    const errorDiv    = document.getElementById('password_error');
    if (errorDiv) errorDiv.textContent = '';

    if (!currentPass || !newPass || !confirmPass) {
        if (errorDiv) errorDiv.textContent = 'All fields are required';
        return;
    }
    if (newPass !== confirmPass) {
        if (errorDiv) errorDiv.textContent = 'Passwords do not match';
        return;
    }
    if (newPass.length < 4) {
        if (errorDiv) errorDiv.textContent = 'Password must be at least 4 characters';
        return;
    }
    const res = await api('/api/users/password', 'POST', { current: currentPass, new: newPass });
    if (res.data && res.data.ok) {
        showSaveStatus('status_user_mgmt', 'ok', 'Password Changed');
        clearPasswordFields();
    } else {
        if (errorDiv) errorDiv.textContent = (res.data && res.data.error) || 'Failed';
    }
}

function clearPasswordFields() {
    ['user_current_pass','user_new_pass','user_confirm_pass'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    const err = document.getElementById('password_error');
    if (err) err.textContent = '';
}

async function uploadFirmware() {
    const fileEl = document.getElementById('fw_file');
    if (!fileEl || !fileEl.files.length) { alert('Select a .bin file first'); return; }
    const file = fileEl.files[0];

    const wrapper = document.getElementById('fw_progress_wrapper');
    const bar     = document.getElementById('fw_progress_bar');
    const pct     = document.getElementById('fw_progress_percent');
    if (wrapper) wrapper.style.display = 'flex';

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/ota/update');
    xhr.setRequestHeader('Authorization', 'Bearer ' + _authToken);

    xhr.upload.onprogress = e => {
        if (!e.lengthComputable) return;
        const p = Math.round(e.loaded * 100 / e.total);
        if (bar) bar.style.width = p + '%';
        if (pct) pct.innerText  = p + '%';
    };
    xhr.onload = () => {
        if (xhr.status === 200) {
            alert('Firmware uploaded! Device is rebooting…');
        } else {
            alert('Upload failed: ' + xhr.responseText);
        }
        if (wrapper) wrapper.style.display = 'none';
    };
    xhr.onerror = () => {
        alert('Upload error');
        if (wrapper) wrapper.style.display = 'none';
    };

    const fd = new FormData();
    fd.append('firmware', file);
    xhr.send(fd);
}

// ============================================================
// WIFI SCAN  (via WebSocket)
// ============================================================
function scanWifi(source) {
    if (!_wsConnected) {
        alert('WebSocket not connected. Cannot scan.');
        return;
    }
    currentScanSource = source;
    document.querySelectorAll('.scan-btn').forEach(b => {
        b.innerText = 'SCANNING…'; b.disabled = true;
    });
    wsSend(WS_C_WIFI_SCAN, null);

    // Timeout: if no result in 10 s, reset buttons and show modal with error
    if (_scanTimeout) clearTimeout(_scanTimeout);
    _scanTimeout = setTimeout(() => {
        _scanTimeout = null;
        document.querySelectorAll('.scan-btn').forEach(b => {
            b.innerText = 'SCAN'; b.disabled = false;
        });
        _wsScanNets = [];
        openWifiModal('timeout');
        renderWifiList('timeout');
    }, 10000);
}

function openWifiModal(reason)  {
    document.getElementById('wifiScanModal').style.display = 'flex';
    renderWifiList(reason);
}
function closeWifiModal() { document.getElementById('wifiScanModal').style.display = 'none'; }

function refreshWifiList() {
    const listBody = document.getElementById('wifiListBody');
    if (listBody) listBody.innerHTML = '<div style="padding:20px;text-align:center;color:#888;">Scanning…</div>';
    if (!_wsConnected) { listBody.innerHTML = '<div style="padding:20px;text-align:center;color:var(--danger-color);">WebSocket disconnected</div>'; return; }
    wsSend(WS_C_WIFI_SCAN, null);
    if (_scanTimeout) clearTimeout(_scanTimeout);
    _scanTimeout = setTimeout(() => {
        _scanTimeout = null;
        renderWifiList('timeout');
    }, 10000);
}

function selectWifiNetwork(ssid, bssid, sec) {
    syncConfig('sta_ssid', ssid);
    syncConfig('sta_bssid', bssid || '');
    if (sec) {
        syncConfig('sta_sec', sec);   // auto-select matching security type
        togglePassword();             // update password field enabled/disabled
    }
    closeWifiModal();
}

function renderWifiList(reason) {
    const listBody = document.getElementById('wifiListBody');
    if (!listBody) return;
    listBody.innerHTML = '';
    const filterSec  = document.getElementById('wifiFilterSecurity')?.value || 'ALL';
    const filterRssi = parseInt(document.getElementById('wifiFilterRssi')?.value || -100);

    _wsScanNets.forEach(net => {
        if (filterSec !== 'ALL' && !net.sec.includes(filterSec)) return;
        if (net.rssi < filterRssi) return;
        const item = document.createElement('div');
        item.className = 'wifi-item';
        item.onclick   = () => selectWifiNetwork(net.ssid, net.bssid, net.sec);
        const lock  = net.auth === 0 ? '&#128275;' : '&#128274;';
        const color = net.rssi > -60 ? '#4CAF50' : net.rssi > -80 ? '#FFC107' : '#F44336';
        const bars  = net.rssi > -60 ? '&#9602;&#9604;&#9606;&#9608;' : net.rssi > -75 ? '&#9602;&#9604;&#9606;_' : net.rssi > -85 ? '&#9602;&#9604;__' : '&#9602;___';
        item.innerHTML = `
            <div>
                <div class="wifi-name">${escHtml(net.ssid)}</div>
                ${net.bssid ? `<div style="font-size:10px;color:#666;margin-top:2px;font-family:monospace;">${escHtml(net.bssid)}</div>` : ''}
            </div>
            <div class="wifi-details">
                <span class="wifi-icon">${lock} ${net.sec}</span>
                <span>ch${net.ch}</span>
                <span style="color:${color}">${bars} ${net.rssi}dBm</span>
            </div>`;
        listBody.appendChild(item);
    });

    if (!listBody.children.length) {
        if (reason === 'timeout') {
            listBody.innerHTML = '<div style="padding:20px;text-align:center;color:var(--warning-color);">&#9888; Scan timed out — try Refresh or check WiFi.</div>';
        } else {
            listBody.innerHTML = '<div style="padding:20px;text-align:center;color:#888;">No networks found. Press Refresh.</div>';
        }
    }
}

function escHtml(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ============================================================
// UART SEND  (via WebSocket)
// ============================================================
function sendUartMessage() {
    const msg    = document.getElementById('q_t_msg')?.value || '';
    const ending = document.getElementById('q_t_end')?.value || 'NONE';
    if (!msg.trim()) return;

    let suffix = '';
    if (ending === 'LF')   suffix = '\n';
    if (ending === 'CR')   suffix = '\r';
    if (ending === 'CRLF') suffix = '\r\n';

    const full = msg + suffix;
    const enc  = new TextEncoder().encode(full);
    wsSend(WS_C_UART_SEND, enc);

    const ts   = new Date().toLocaleTimeString();
    const line = `[${ts}] TX: ${full}\n`;
    ['q_t_monitor','c_t_monitor'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.value += line; el.scrollTop = el.scrollHeight; }
    });
    syncTest('msg', '');
}

// ============================================================
// MODBUS TEST  (via WebSocket)
// ============================================================
function sendModbusRequest() {
    const uid  = parseInt(document.getElementById('q_t_uid')?.value  || 1);
    const fc   = parseInt(document.getElementById('q_t_func')?.value || 3);
    const addr = parseInt(document.getElementById('q_t_addr')?.value || 0);
    const qty  = parseInt(document.getElementById('q_t_qty')?.value  || 1);
    const dtypeMap = {'INT8':0,'INT16':1,'INT32':2,'INT64':3,'UINT8':4,'UINT16':5,'UINT32':6,'UINT64':7,'FLOAT16':8,'FLOAT32':9,'FLOAT64':10};
    const dtype = dtypeMap[document.getElementById('q_t_dtype')?.value] ?? 9;

    const pay = new Uint8Array(7);
    pay[0] = uid & 0xFF;
    pay[1] = fc  & 0xFF;
    pay[2] = addr & 0xFF; pay[3] = (addr >> 8) & 0xFF;
    pay[4] = qty  & 0xFF; pay[5] = (qty  >> 8) & 0xFF;
    pay[6] = dtype;
    wsSend(WS_C_MODBUS_TEST, pay);
}

// ============================================================
// NAVIGATION LOGIC (unchanged from original)
// ============================================================
function showSection(sectionId) {
    document.querySelectorAll('.section').forEach(sec => sec.classList.remove('active'));
    document.getElementById(sectionId).classList.add('active');
    document.querySelectorAll('.nav-item').forEach(item => {
        item.classList.remove('active');
        const oc = item.getAttribute('onclick') || '';
        if (oc.includes(sectionId)) item.classList.add('active');
    });
    if (sectionId === 'network' || sectionId === 'quick') {
        updateNetworkModeUI();
        toggleDHCP();
        togglePassword();
    }
    if (sectionId === 'discovery') _discStart(); else _discStop();
    if (sectionId === 'communication') _cmStart(); else _cmStop();
}

// ============================================================
// SYNC HELPERS (unchanged)
// ============================================================
function syncConfig(key, value) {
    const prefixes = ['q_', 'n_'];
    prefixes.forEach(prefix => {
        const el = document.getElementById(prefix + key);
        if (el && el.value !== value) el.value = value;
    });
    if (key === 'mode') updateNetworkModeUI();
    if (key === 'sta_dhcp' || key === 'ap_dhcp' || key === 'sta_sec' || key === 'ap_sec') {
        toggleDHCP(); togglePassword();
    }
}

function syncTest(suffix, value) {
    const prefixes = ['q_t_', 'c_t_'];
    prefixes.forEach(p => {
        const el = document.getElementById(p + suffix);
        if (el && el.value !== value) el.value = value;
    });
    if (suffix === 'proto') updateTestProtocolUI();
    if (suffix === 'mode')  updateTestProtocolUI();
}

function syncLowLevel(suffix, value) {
    // Sync between quick panel (q_c_) and communication panel (c_)
    const map = { 'q_c_': 'c_', 'c_': 'q_c_' };
    const triggerId = event?.target?.id || '';
    Object.entries(map).forEach(([src, dst]) => {
        if (triggerId.startsWith(src)) {
            const dstId = dst + suffix;
            const el = document.getElementById(dstId);
            if (el && el.value !== value) el.value = value;
        }
    });
}

// ============================================================
// UI TOGGLE FUNCTIONS (unchanged)
// ============================================================
function updateNetworkModeUI() {
    const mode = document.getElementById('q_mode')?.value || 'STA';
    const showSTA = (mode === 'STA' || mode === 'AP_STA');
    const showAP  = (mode === 'AP'  || mode === 'AP_STA');
    ['q_block_sta','n_block_sta'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = showSTA ? 'block' : 'none';
    });
    ['q_block_ap','n_block_ap'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = showAP ? 'block' : 'none';
    });
}

async function updateTestProtocolUI() {
    const proto   = document.getElementById('q_t_proto')?.value || 'MODBUS_RTU';
    const isModbus = (proto === 'MODBUS_RTU');

    if (proto === 'UART_RAW') {
        // Automatically ensure polling is OFF to allow raw UART forwarding
        const resApp = await api('/api/config/app');
        if (resApp.status === 200 && resApp.data && resApp.data.polling) {
            console.log('[Test] Disabling polling for UART RAW mode...');
            await api('/api/config/app', 'POST', {
                app_mode:    resApp.data.app_mode,
                polling:     false,
                send_method: resApp.data.send_method
            });
            // Update UI
            ['c_polling','q_c_polling'].forEach(id => setVal(id, 'NO'));
        }
    }

    ['q_t_interval_group','c_t_interval_group'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = isModbus ? 'flex' : 'none';
    });
    ['q_test_modbus_ui','c_test_modbus_ui'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = isModbus ? 'block' : 'none';
    });
    ['q_test_uart_ui','c_test_uart_ui'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = (proto === 'UART_RAW') ? 'block' : 'none';
    });
    if (isModbus) {
        const mode = document.getElementById('q_t_mode')?.value || 'READ';
        const isWrite = (mode === 'WRITE');
        ['q_t_val_group','c_t_val_group'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = isWrite ? 'flex' : 'none';
        });
    }
}

function toggleDHCP(type) {
    if (type === 'eth') {
        const mode = document.getElementById('e_dhcp')?.value;
        const dis  = (mode === 'DYNAMIC');
        ['e_ip','e_mask','e_gate','e_dns'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.disabled = dis;
        });
        return;
    }
    const mode = document.getElementById('q_sta_dhcp')?.value || 'DYNAMIC';
    const dis  = (mode === 'DYNAMIC');
    ['sta_ip','sta_mask','sta_gate','sta_dns'].forEach(suf => {
        ['q_','n_'].forEach(pre => {
            const el = document.getElementById(pre + suf);
            if (el) el.disabled = dis;
        });
    });
}

function togglePassword() {
    ['q_','n_'].forEach(pre => {
        const staSec  = document.getElementById(pre+'sta_sec');
        const staPass = document.getElementById(pre+'sta_pass');
        if (staSec && staPass) {
            const open = staSec.value === 'OPEN';
            staPass.disabled = open;
            if (open) staPass.value = '';
        }
        const apSec  = document.getElementById(pre+'ap_sec');
        const apPass = document.getElementById(pre+'ap_pass');
        if (apSec && apPass) {
            const open = apSec.value === 'OPEN';
            apPass.disabled = open;
            if (open) apPass.value = '';
        }
    });
}

// the TCP/UDP settings are always shown (the W610 has no State switch for Socket A)
function toggleTcpUdpUI() {
    const el = document.getElementById('grp_tcp_udp_settings');
    if (el) el.style.display = 'block';
}

function toggleOutboundFields() {
    const v = id => document.getElementById(id)?.value;
    const udp = v('out_proto') === 'UDP', srv = v('out_mode') === 'SERVER', show = (id, on) => { const e = document.getElementById(id); if (e) e.style.display = on ? 'block' : 'none'; };
    show('grp_out_addr', !srv); show('grp_out_backup', !srv);   // stock: no address for a server (TCP or UDP)
    show('grp_out_acl', udp && srv); show('grp_out_reply', udp && srv); show('grp_out_allow', udp && srv && v('out_acl') === 'SPECIFY');
    show('grp_out_max', !udp && srv); show('grp_out_timeout', !udp); show('grp_out_auth', !udp && srv);
    const rt = v('reg_type'), hb = v('hb_state') === 'on', af = v('af_state') === 'enable';
    show('grp_reg_manner', rt && rt !== 'off' && rt !== 'cloud'); show('grp_reg_cloud_id', rt === 'cloud'); show('grp_reg_cloud_psw', rt === 'cloud'); show('grp_reg_usr', rt === 'usr');
    show('grp_hb_dir', hb); show('grp_hb_data', hb); show('grp_hb_time', hb);
    show('grp_af_time', af); show('grp_af_len', af);
    hbNotice();
}

// Modbus Polling wins over the heartbeat (src/init.c): say so on both pages and grey out the heartbeat fields
function hbNotice() {
    const g = id => document.getElementById(id), poll = g('a_polling')?.value === 'YES', hb = g('hb_state')?.value === 'on';
    const a = g('mb_hb_note'), b = g('hb_mb_note');
    if (a) a.style.display = poll && hb ? 'block' : 'none';
    if (b) b.style.display = poll ? 'block' : 'none';
    ['hb_dir', 'hb_data', 'hb_time'].forEach(id => { const e = g(id); if (e) e.style.opacity = poll ? '0.5' : ''; });
}

function toggleMqttUI() {
    const state = document.getElementById('mqtt_state')?.value;
    const el    = document.getElementById('grp_mqtt_settings');
    if (el) el.style.display = (state === 'ENABLE') ? 'block' : 'none';
    if (state === 'ENABLE') toggleMqttSslUI();
}

function toggleMqttSslUI() {
    const ssl = document.getElementById('mqtt_ssl')?.value;
    const el  = document.getElementById('grp_mqtt_cert');
    if (el) el.style.display = (ssl === 'ENABLE') ? 'flex' : 'none';
}

function toggleMqttTopicConfig() {
    const output = document.getElementById('a_output')?.value;
    const pkg    = document.getElementById('a_package')?.value;
    const el     = document.getElementById('grp_mqtt_topic_config');
    if (!el) return;
    if ((output === 'MQTT' || output === 'ALL') && pkg === 'AGGREGATED') {
        el.style.display = 'block';
        toggleMqttTopicTable();
    } else {
        el.style.display = 'none';
    }
}

function toggleMqttTopicTable() {
    const mode = document.getElementById('mqtt_topic_mode')?.value;
    const el   = document.getElementById('mqtt_custom_topic_ui');
    if (el) el.style.display = (mode === 'SPECIFY') ? 'block' : 'none';
}

// ============================================================
// MODBUS TABLE LOGIC (unchanged from original)
// ============================================================
let deviceCount = 0;
let globalRegisterIdCounter = 1000;

function getFuncOptions(selectedVal) {
    const opts = [
        { v: 1,  t: "READ_COIL (0x01)" },
        { v: 2,  t: "READ_DI_REG (0x02)" },
        { v: 3,  t: "READ_HOLD_REG (0x03)" },
        { v: 4,  t: "READ_RI_REG (0x04)" },
        { v: 5,  t: "WRITE_SINGLE_COIL (0x05)" },
        { v: 6,  t: "WRITE_SINGLE_REG (0x06)" },
        { v: 15, t: "WRITE_MULTI_COIL (0x0F)" },
        { v: 16, t: "WRITE_MULTI_REG (0x10)" }
    ];
    return opts.map(o => `<option value="${o.v}" ${selectedVal == o.v ? 'selected' : ''}>${o.t}</option>`).join('');
}

function getTypeOptions(selectedType) {
    const types = ['INT16','UINT16','INT32','UINT32','INT64','UINT64','FLOAT16','FLOAT32','FLOAT64'];
    return types.map(t => `<option value="${t}" ${selectedType === t ? 'selected' : ''}>${t}</option>`).join('');
}

function getNextRegisterId() { return ++globalRegisterIdCounter; }

function getNextUniqueId(startId = 101) {
    const existing = Array.from(document.querySelectorAll('.device-id-input'))
        .map(i => parseInt(i.value)).filter(n => !isNaN(n));
    let id = startId;
    while (existing.includes(id)) id++;
    return id;
}

function validateRegisterId(input) {
    const val = parseInt(input.value);
    if (isNaN(val)) return;
    if (val > globalRegisterIdCounter) globalRegisterIdCounter = val;
    const all = document.querySelectorAll('.reg-id-input');
    let count = 0;
    all.forEach(i => { if (parseInt(i.value) === val) count++; });
    all.forEach(i => {
        if (parseInt(i.value) === val)
            i.classList.toggle('input-error', count > 1);
    });
}

function revalidateAllRegisterIds() {
    document.querySelectorAll('.reg-id-input').forEach(i => {
        i.classList.remove('input-error');
        validateRegisterId(i);
    });
}

function validateDeviceId(input) {
    const val = parseInt(input.value);
    if (isNaN(val)) return;
    const all = document.querySelectorAll('.device-id-input');
    let count = 0;
    all.forEach(i => { if (parseInt(i.value) === val) count++; });
    all.forEach(i => {
        if (parseInt(i.value) === val) i.classList.toggle('input-error', count > 1);
    });
}

function toggleDeviceMode(dId, mode) {
    const card = document.getElementById(`dev-${dId}`);
    if (!card) return;
    const batchRow = card.querySelector('.batch-settings-row');
    const isBatch  = (mode === 'BATCH');
    if (batchRow) batchRow.style.display = isBatch ? 'flex' : 'none';
    const colFunc = card.querySelectorAll('.col-func');
    const colUid  = card.querySelectorAll('.col-uid');
    const hFunc   = card.querySelector('.col-func-header');
    const hUid    = card.querySelector('.col-uid-header');
    colFunc.forEach(c => c.style.display = isBatch ? 'none' : '');
    colUid.forEach(c  => c.style.display = isBatch ? 'none' : '');
    if (hFunc) hFunc.style.display = isBatch ? 'none' : '';
    if (hUid)  hUid.style.display  = isBatch ? 'none' : '';
}

function getDeviceOptionsHtml() {
    const cards = document.querySelectorAll('.device-card');
    let html = '';
    cards.forEach(card => {
        const id   = card.querySelector('.device-id-input')?.value;
        const name = card.querySelector('.device-name-input')?.value;
        html += `<option value="${id}">${escHtml(name)} (ID: ${id})</option>`;
    });
    return html;
}

function updateMqttDeviceDropdowns() {
    document.querySelectorAll('.mqtt-device-select').forEach(sel => {
        const cur = sel.value;
        sel.innerHTML = getDeviceOptionsHtml();
        sel.value = cur;
    });
}

function addTopicRow() {
    const tbody = document.querySelector('#table_mqtt_topics tbody');
    if (!tbody) return;
    const tr = document.createElement('tr');
    tr.innerHTML = `
        <td><select class="mqtt-device-select" style="width:100%;">${getDeviceOptionsHtml()}</select></td>
        <td><input type="text" placeholder="/device/topic" style="width:100%;"></td>
        <td><button class="action-btn del" onclick="this.closest('tr').remove()">REM</button></td>`;
    tbody.appendChild(tr);
}

function createNewDevice(data = null) {
    deviceCount++;
    const container = document.getElementById('modbusDevicesContainer');
    const dId    = data?.id    ?? getNextUniqueId(deviceCount * 100 + 1);
    const name   = data?.name  ?? `Device ${deviceCount}`;
    const mode   = data?.mode  ?? 'SINGLE';
    const interval = data?.interval ?? 1000;
    const bUnit  = data?.batch?.unit  ?? 1;
    const bFunc  = data?.batch?.func  ?? 3;
    const bStart = data?.batch?.start ?? 0;
    const bQty   = data?.batch?.qty   ?? 10;

    const card = document.createElement('div');
    card.className = 'device-card';
    card.id = `dev-${dId}`;
    card.innerHTML = `
        <div class="device-header-row">
            <input type="text" class="device-name-input" value="${escHtml(name)}" placeholder="Device Name">
            <span style="font-size:11px;color:#888;margin-right:5px;">ID:</span>
            <input type="number" class="device-id-input" value="${dId}"
                oninput="validateDeviceId(this)" style="width:70px;">
            <div class="device-meta">
                <span style="font-size:11px;color:#888;">Mode:</span>
                <select class="d-mode" onchange="toggleDeviceMode(${dId},this.value);updateMqttDeviceDropdowns()">
                    <option value="SINGLE" ${mode==='SINGLE'?'selected':''}>SINGLE</option>
                    <option value="BATCH"  ${mode==='BATCH' ?'selected':''}>BATCH</option>
                </select>
                <span style="font-size:11px;color:#888;">Interval(ms):</span>
                <input type="number" class="d-interval" value="${interval}" style="width:80px;">
                <span class="d-uid-label" style="font-size:11px;color:#888;">Unit ID:</span>
                <input type="number" class="d-uid" value="${data?.uid ?? data?.regs?.[0]?.uid ?? 1}" min="1" max="247" style="width:55px;" title="Modbus Unit ID of this device (shared by all its registers)" oninput="devUnitChanged(${dId})">
                <span style="font-size:11px;color:#888;" title="Follow another device's registers: this device polls the same register map under its own Unit ID, and stores no registers of its own">Copy Registers From:</span>
                <select class="copy-from-select" data-dev-id="${dId}" onchange="copyDeviceRegisters(${dId}, this.value)">${getCopyFromOptionsHtml(dId)}</select>
                <button class="action-btn" onclick="duplicateDevice(${dId})" title="Duplicate Device">DUP</button>
                <button class="action-btn del" onclick="delDevice(${dId})" title="Remove Device">REM</button>
            </div>
        </div>
        <div class="batch-settings-row" style="display:none;">
            <div class="batch-input-group">
                <label>Unit ID</label>
                <input type="number" class="b-unit" value="${bUnit}" style="width:60px;">
            </div>
            <div class="batch-input-group">
                <label>Function</label>
                <select class="b-func">${getFuncOptions(bFunc)}</select>
            </div>
            <div class="batch-input-group">
                <label>Start Addr</label>
                <input type="number" class="b-start" value="${bStart}" style="width:80px;">
            </div>
            <div class="batch-input-group">
                <label>Total Qty</label>
                <input type="number" class="b-qty" value="${bQty}" style="width:60px;">
            </div>
        </div>
        <div class="link-follow-label" style="display:none; padding:10px; font-size:12px; color:#888; font-style:italic;"></div>
        <div class="table-wrapper">
            <table id="table-${dId}">
                <thead>
                    <tr>
                        <th style="width:40px;">No</th>
                        <th style="width:90px;">ID</th>
                        <th>Register Name</th>
                        <th class="col-func-header" style="width:160px;">Function</th>
                        <th class="col-uid-header" style="width:60px;">UID</th>
                        <th style="width:100px;">Addr</th>
                        <th style="width:50px;">Qty</th>
                        <th style="width:140px;">Type</th>
                        <th>Value</th>
                        <th style="width:70px;"></th>
                    </tr>
                </thead>
                <tbody></tbody>
            </table>
        </div>`;
    container.appendChild(card);
    validateDeviceId(card.querySelector('.device-id-input'));
    if (data?.linkedTo) { /* the rows are a read-only mirror of the followed device, made by setDeviceLinkState */ }
    else if (data?.regs) data.regs.forEach(r => addRegRow(dId, r));
    else addRegRow(dId);
    toggleDeviceMode(dId, mode); applyGlobalInterval();
    if (data?.linkedTo) setDeviceLinkState(dId, data.linkedTo, /*skipConfirm=*/true);
    updateMqttDeviceDropdowns();
    updateCopyFromDropdowns();
    return dId;
}

function delDevice(id) {
    const followers = [];
    document.querySelectorAll('.device-card').forEach(card => {
        if (String(card.dataset.linkedTo) === String(id)) followers.push(card.querySelector('.device-name-input')?.value || card.id);
    });
    if (followers.length > 0) {
        alert(`Can't delete: ${followers.length} device(s) follow this one's registers: ${followers.join(', ')}. Unlink them first (set their "Copy Registers From" back to NONE).`);
        return;
    }
    if (!confirm('Delete this device?')) return;
    const card = document.getElementById(`dev-${id}`);
    const val  = card?.querySelector('.device-id-input')?.value;
    card?.remove();
    document.querySelectorAll('.device-id-input').forEach(inp => {
        if (inp.value === val) validateDeviceId(inp);
    });
    revalidateAllRegisterIds();
    updateMqttDeviceDropdowns();
    updateCopyFromDropdowns();
}

function duplicateDevice(id) {
    const card = document.getElementById(`dev-${id}`);
    if (!card) return;
    const name     = card.querySelector('.device-name-input')?.value;
    const currentId= parseInt(card.querySelector('.device-id-input')?.value);
    const newId    = getNextUniqueId(currentId + 1);
    if (card.dataset.linkedTo) {
        createNewDevice({ id: newId, name: name+' (Copy)', mode: card.querySelector('.d-mode')?.value, interval: card.querySelector('.d-interval')?.value,
            linkedTo: card.dataset.linkedTo, uid: freeUnitId(parseInt(card.querySelector('.d-uid')?.value) + 1) });
        return;
    }
    const mode     = card.querySelector('.d-mode')?.value;
    const interval = card.querySelector('.d-interval')?.value;
    const bUnit    = card.querySelector('.b-unit')?.value;
    const bFunc    = card.querySelector('.b-func')?.value;
    const bStart   = card.querySelector('.b-start')?.value;
    const bQty     = card.querySelector('.b-qty')?.value;
    const rows     = card.querySelectorAll('tbody tr');
    const regs     = [];
    const newUid   = freeUnitId((parseInt(card.querySelector('.d-uid')?.value) || 0) + 1);
    rows.forEach(row => {
        const inp = row.querySelectorAll('input, select');
        regs.push({ name: inp[1]?.value, func: inp[2]?.value, uid: newUid,
            addr: inp[4]?.value, qty: inp[5]?.value, type: inp[6]?.value, val: inp[7]?.value });
    });
    createNewDevice({ id: newId, name: name+' (Copy)', mode, interval, uid: newUid,
        batch: { unit: bUnit, func: bFunc, start: bStart, qty: bQty }, regs });
}

// ============================================================
// "Copy Registers From" (the Rebus feature, same behaviour): a device FOLLOWS another device's registers. It is not a copy.
// The follower is saved with no registers of its own (one G token of the job text, see jobsText in w610.js); the board keeps the
// definitions once and gives the follower its own values, and its packets carry the source's register ids under its own Unit ID.
// Same rules as Rebus: no chains (a follower cannot be followed), the followed device cannot be deleted while it has followers,
// unlinking leaves the device empty. One difference: the board's job text refers back to earlier jobs, so a device can only follow
// a device above it.
// ============================================================
function getCopyFromOptionsHtml(excludeId, selectedId) {
    let html = '<option value="">NONE</option>';
    for (const card of document.querySelectorAll('.device-card')) {
        const id = card.querySelector('.device-id-input')?.value;
        if (String(id) === String(excludeId)) break;                       // only the devices above this one
        if (card.dataset.linkedTo) continue;                                 // no chains
        const name = card.querySelector('.device-name-input')?.value;
        html += `<option value="${id}" ${String(selectedId) === String(id) ? 'selected' : ''}>${escHtml(name)} (ID: ${id})</option>`;
    }
    return html;
}

function updateCopyFromDropdowns() {
    document.querySelectorAll('.copy-from-select').forEach(sel => {
        const card = document.getElementById(`dev-${sel.dataset.devId}`);
        sel.innerHTML = getCopyFromOptionsHtml(sel.dataset.devId, card?.dataset.linkedTo);
    });
}

// the smallest Unit ID from `from` up that no device card uses (a follower must not share the unit of the device it follows)
function freeUnitId(from) {
    const used = new Set();
    document.querySelectorAll('.device-card').forEach(c => {
        used.add(parseInt(c.querySelector('.d-uid')?.value));
    });
    let u = Math.max(1, from || 1);
    while (used.has(u) && u < 247) u++;
    return u;
}

// read-only copy of the followed device's read rows (writes are not followed), showing the follower's own Unit ID and its own values
function mirrorRegistersFromSource(targetCard, sourceCard) {
    const tbody = targetCard.querySelector('tbody');
    if (!tbody) return;
    const unit = targetCard.querySelector('.d-uid')?.value ?? '';
    tbody.innerHTML = '';
    let n = 0;
    sourceCard.querySelectorAll('tbody tr').forEach(srcRow => {
        const inp = srcRow.querySelectorAll('input, select');
        if (!(+inp[2].value <= 4)) return;
        const sel = (i) => inp[i].tagName === 'SELECT' ? inp[i].options[inp[i].selectedIndex]?.text ?? inp[i].value : inp[i].value;
        // (the value cell has `readonly` after the style on purpose: tools/build/ui/mkui.js removes `readonly style=...` from the normal rows)
        const tr = document.createElement('tr');
        tr.className = 'linked-mirror-row';
        tr.style.cssText = 'font-style:italic;opacity:0.8;background:rgba(128,128,128,0.08);';
        tr.innerHTML = `
            <td style="color:#666;">${++n}</td>
            <td><input type="number" class="reg-id-input linked-mirror-id" value="${inp[0].value}" readonly disabled></td>
            <td><input type="text" value="${escHtml(inp[1].value)}" readonly disabled></td>
            <td class="col-func"><input type="text" value="${escHtml(sel(2))}" data-fc="${inp[2].value}" readonly disabled></td>
            <td class="col-uid"><input type="number" class="mirror-uid" value="${unit}" readonly disabled></td>
            <td><input type="number" value="${inp[4].value}" readonly disabled></td>
            <td><input type="number" value="${inp[5].value}" readonly disabled></td>
            <td><input type="text" value="${escHtml(sel(6))}" readonly disabled></td>
            <td><input type="text" value="--" style="color:var(--accent-color);" readonly></td>
            <td></td>`;
        tbody.appendChild(tr);
    });
    const mode = targetCard.querySelector('.d-mode')?.value;
    if (mode) toggleDeviceMode(targetCard.id.replace('dev-', ''), mode);
}

// the Unit ID in the header is the device's unit: every register row (hidden UID column) and every mirror row takes it
function devUnitChanged(devId) {
    const card = document.getElementById(`dev-${devId}`);
    if (!card) return;
    const u = card.querySelector('.d-uid').value;
    if (card.dataset.linkedTo) card.querySelectorAll('.mirror-uid').forEach(i => i.value = u);
    else card.querySelectorAll('tbody tr').forEach(tr => { const i = tr.querySelectorAll('input, select')[3]; if (i) i.value = u; });
    markDirty('app_modbus');
}
function syncMirrorUnit(devId) { devUnitChanged(devId); }

// the followed device changed (a row added, removed, edited): show it again in every device that follows it
function refreshFollowers(sourceId) {
    document.querySelectorAll('.device-card').forEach(card => {
        if (String(card.dataset.linkedTo) !== String(sourceId)) return;
        const src = document.getElementById(`dev-${sourceId}`);
        if (src) mirrorRegistersFromSource(card, src);
    });
}

// skipConfirm: restoring a saved link when the page loads; only a click asks, because it discards the device's own registers
function setDeviceLinkState(targetId, sourceIdStr, skipConfirm = false) {
    const targetCard = document.getElementById(`dev-${targetId}`);
    if (!targetCard) return;
    const sel = targetCard.querySelector('.copy-from-select');
    const label = targetCard.querySelector('.link-follow-label');
    const uidIn = targetCard.querySelector('.d-uid'), uidLb = targetCard.querySelector('.d-uid-label');

    if (!sourceIdStr) {                                                      // unlink: an independent, empty device again
        delete targetCard.dataset.linkedTo;
        if (label) label.style.display = 'none';
        const tb = targetCard.querySelector('tbody'); if (tb) tb.innerHTML = '';
        addRegRow(targetId, { uid: uidIn?.value });
        if (sel) sel.value = '';
        markDirty('app_modbus');
        updateCopyFromDropdowns();
        return;
    }
    const sourceCard = document.getElementById(`dev-${sourceIdStr}`);
    if (!sourceCard || sourceCard.dataset.linkedTo || sourceCard === targetCard) { if (sel) sel.value = targetCard.dataset.linkedTo || ''; return; }
    const sourceName = sourceCard.querySelector('.device-name-input')?.value || sourceIdStr;
    if (!skipConfirm && !confirm(`Follow "${sourceName}"'s registers? This device will use the SAME stored registers as "${sourceName}" (not a copy). Any registers on this device are discarded, and editing "${sourceName}"'s registers later changes this device too.`)) {
        if (sel) sel.value = targetCard.dataset.linkedTo || '';
        return;
    }
    if (!targetCard.dataset.linkedTo && uidIn && !skipConfirm) {              // a new follower: its own Unit ID, different from every other device
        const own = parseInt(uidIn.value);
        const srcUnit = parseInt(sourceCard.querySelector('.d-uid')?.value);
        uidIn.value = own && own !== srcUnit ? own : freeUnitId((srcUnit || 0) + 1);
    }
    if (!skipConfirm) { const iv = sourceCard.querySelector('.d-interval'), mine = targetCard.querySelector('.d-interval'); if (iv && mine) mine.value = iv.value; }   // a new follower starts at the rate of the device it follows
    targetCard.dataset.linkedTo = sourceIdStr;
    if (sel) sel.value = sourceIdStr;
    const mode = sourceCard.querySelector('.d-mode')?.value || 'SINGLE';
    const modeSel = targetCard.querySelector('.d-mode');
    if (modeSel) modeSel.value = mode;
    mirrorRegistersFromSource(targetCard, sourceCard);
    if (label) {
        label.textContent = `Register Compact: following "${sourceName}". The registers below are a read-only preview, edit them on "${sourceName}". This device has its own Unit ID and its own values.`;
        label.style.display = 'block';
    }
    markDirty('app_modbus');
    updateCopyFromDropdowns();
}

function copyDeviceRegisters(targetId, sourceIdStr) { setDeviceLinkState(targetId, sourceIdStr, false); }
// an edit in a followed device shows in its followers at once (typing, a select, ADD/REM go through here or refreshFollowers)
['input', 'change'].forEach(ev => document.addEventListener(ev, e => {
    const card = e.target.closest && e.target.closest('.device-card');
    if (card && !card.dataset.linkedTo && e.target.closest('tbody')) refreshFollowers(card.id.replace('dev-', ''));
}));

function deleteRegRow(btn) {
    const card = btn.closest('.device-card');
    btn.closest('tr')?.remove();
    revalidateAllRegisterIds();
    if (card) refreshFollowers(card.id.replace('dev-', ''));
}

function addRegRow(devId, rData = null) {
    const tbody  = document.querySelector(`#table-${devId} tbody`);
    if (!tbody) return;
    const rowIdx = tbody.rows.length + 1;
    const rId    = (rData?.id != null) ? parseInt(rData.id) : getNextRegisterId();
    if (rId >= globalRegisterIdCounter) globalRegisterIdCounter = rId;
    const rName = rData?.name ?? `Reg ${rowIdx}`;
    const rFunc = rData?.func ?? 3;
    const rUid  = rData?.uid  ?? document.querySelector(`#dev-${devId} .d-uid`)?.value ?? 1;
    const rAddr = rData?.addr ?? 3000;
    const rQty  = rData?.qty  ?? 2;
    const rType = rData?.type ?? 'FLOAT32';
    const rVal  = rData?.val  ?? '--';

    const tr = document.createElement('tr');
    tr.innerHTML = `
        <td style="color:#666;">${rowIdx}</td>
        <td><input type="number" class="reg-id-input" value="${rId}" oninput="validateRegisterId(this)"></td>
        <td><input type="text" value="${escHtml(String(rName))}"></td>
        <td class="col-func"><select>${getFuncOptions(rFunc)}</select></td>
        <td class="col-uid"><input type="number" value="${rUid}"></td>
        <td><input type="number" value="${rAddr}"></td>
        <td><input type="number" value="${rQty}"></td>
        <td><select>${getTypeOptions(rType)}</select></td>
        <td><input type="text" value="${escHtml(String(rVal))}" readonly style="color:var(--accent-color);"></td>
        <td>
            <button class="action-btn" title="Duplicate Row" onclick="duplicateReg(this)">DUP</button>
            <button class="action-btn del" title="Delete Row" onclick="deleteRegRow(this)">REM</button>
        </td>`;
    tbody.appendChild(tr);
    validateRegisterId(tr.querySelector('.reg-id-input'));
    const card = document.getElementById(`dev-${devId}`);
    const mode = card?.querySelector('.d-mode')?.value;
    if (mode) toggleDeviceMode(devId, mode);
    refreshFollowers(devId);
}

function duplicateReg(btn) {
    const row     = btn.closest('tr');
    const inputs  = row.querySelectorAll('input, select');
    const tableId = row.closest('table').id;
    const devId   = tableId.replace('table-', '');
    addRegRow(devId, {
        name: inputs[1]?.value+' (Copy)',
        func: inputs[2]?.value,
        uid:  inputs[3]?.value,
        addr: inputs[4]?.value,
        qty:  inputs[5]?.value,
        type: inputs[6]?.value,
        val:  inputs[7]?.value
    });
}

// ============================================================
// DOMContentLoaded  –  init
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
    // UI state
    updateNetworkModeUI();
    toggleDHCP();
    togglePassword();
    updateTestProtocolUI();
    toggleOutboundFields();
    toggleTcpUdpUI();
    toggleMqttUI();
    toggleMqttTopicConfig();

    // ── Dirty-change tracking ─────────────────────────────────────────────
    // When any input/select inside a config panel changes, mark that panel dirty
    const _dirtyWire = [
        ['#quick   .panel:first-child',       'net_quick'],
        ['#network .panel:first-child',        'net_wifi'],
        ['#quick   .panel:nth-child(2)',       'comm_low'],
        ['#communication .panel:first-child',  'comm_low'],
        ['#communication .panel:nth-child(2)', 'comm_high'],
        ['#application',                       'app_modbus'],
    ];
    _dirtyWire.forEach(([sel, key]) => {
        const el = document.querySelector(sel);
        if (!el) return;
        const clearBadge = () => {
            markDirty(key);
            // Hide the effect badge — value is now unsaved again
            const b = document.getElementById('badge_' + key);
            if (b) { b.classList.remove('show'); }
        };
        el.addEventListener('input',  clearBadge);
        el.addEventListener('change', clearBadge);
    });

    globalRegisterIdCounter = 2005;

    // Auth check
    authCheck();
});