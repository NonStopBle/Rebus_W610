// Discovery page, taken from the real Rebus UI (canvas graph + table). Only the data source (valsGet D lines, see w610.js) and the click (opens the peer) differ.
let _discData       = [];
let _discSelf       = null;
let _discRAF        = null;
let _discTimer      = null;
let _discRadar      = 0;
let _discTarget     = null;
let _discCanvas     = null;
let _discCtx        = null;
let _discZoom       = 1;
let _discZoomTarget = 1;
let _discOffX       = 0;
let _discOffY       = 0;
let _discOffXTarget = 0;
let _discOffYTarget = 0;
let _discDrag       = null;
let _discMode       = 'graph';
let _discPinch      = null;
function _discStart() {
    _discCanvas = document.getElementById('disc_canvas');
    if (!_discCanvas) return;
    _discCtx = _discCanvas.getContext('2d');
    _discResize();
    _discZoom = 1; _discZoomTarget = 1; 
    _discOffX = 0; _discOffY = 0;
    _discOffXTarget = 0; _discOffYTarget = 0;
    // Zoom via mouse wheel
    _discCanvas._onWheel = e => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.1 : 0.92;
        _discZoomTarget = Math.min(8, Math.max(0.2, _discZoomTarget * factor));
    };
    _discCanvas.addEventListener('wheel', _discCanvas._onWheel, { passive: false });
    // Mouse pan
    _discCanvas._onMD = e => { _discDrag = { sx: e.clientX, sy: e.clientY, ox: _discOffXTarget, oy: _discOffYTarget }; };
    _discCanvas._onMM = e => {
        if (!_discDrag) return;
        _discOffXTarget = _discDrag.ox + (e.clientX - _discDrag.sx);
        _discOffYTarget = _discDrag.oy + (e.clientY - _discDrag.sy);
    };
    _discCanvas._onMU = () => { _discDrag = null; };
    _discCanvas.addEventListener('mousedown', _discCanvas._onMD);
    window.addEventListener('mousemove', _discCanvas._onMM);
    window.addEventListener('mouseup',   _discCanvas._onMU);

    // Touch: single finger = pan, two fingers = pinch zoom, tap = click
    _discCanvas._onTStart = e => {
        e.preventDefault();
        if (e.touches.length === 1) {
            const t0 = e.touches[0];
            _discDrag  = { sx: t0.clientX, sy: t0.clientY, ox: _discOffXTarget, oy: _discOffYTarget };
            _discPinch = null;
        } else if (e.touches.length === 2) {
            _discDrag  = null;
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            _discPinch = { dist: Math.hypot(dx, dy), zoom0: _discZoomTarget };
        }
    };
    _discCanvas._onTMove = e => {
        e.preventDefault();
        if (e.touches.length === 1 && _discDrag) {
            _discOffXTarget = _discDrag.ox + (e.touches[0].clientX - _discDrag.sx);
            _discOffYTarget = _discDrag.oy + (e.touches[0].clientY - _discDrag.sy);
        } else if (e.touches.length === 2 && _discPinch) {
            const dx   = e.touches[0].clientX - e.touches[1].clientX;
            const dy   = e.touches[0].clientY - e.touches[1].clientY;
            const dist = Math.hypot(dx, dy);
            _discZoomTarget = Math.min(8, Math.max(0.2, _discPinch.zoom0 * (dist / _discPinch.dist)));
        }
    };
    _discCanvas._onTEnd = e => {
        e.preventDefault();
        // Single tap on lift: treat as click if finger barely moved
        if (e.changedTouches.length === 1 && _discDrag) {
            const t0 = e.changedTouches[0];
            const dx = t0.clientX - _discDrag.sx, dy = t0.clientY - _discDrag.sy;
            const clickPos = { clientX: t0.clientX, clientY: t0.clientY };
            _discDrag = null; _discPinch = null; // Clear drag state BEFORE clicking
            if (Math.hypot(dx, dy) < 10) _discClick(clickPos);
        } else {
            _discDrag = null; _discPinch = null;
        }
    };
    _discCanvas.addEventListener('touchstart', _discCanvas._onTStart, { passive: false });
    _discCanvas.addEventListener('touchmove',  _discCanvas._onTMove,  { passive: false });
    _discCanvas.addEventListener('touchend',   _discCanvas._onTEnd,   { passive: false });
    _discRefresh();
    if (!_discTimer) _discTimer = setInterval(_discRefresh, 5000);
    if (!_discRAF) _discLoop();
}
function _discStop() {
    if (_discTimer) { clearInterval(_discTimer); _discTimer = null; }
    if (_discRescanTimer) {
        clearInterval(_discRescanTimer);
        _discRescanTimer = null;
        const btn = document.getElementById('disc_rescan_btn');
        if (btn) { btn.disabled = false; btn.textContent = '⟳ Rescan'; }
    }
    if (_discRAF) { cancelAnimationFrame(_discRAF); _discRAF = null; }
    if (_discCanvas) {
        if (_discCanvas._onWheel)  _discCanvas.removeEventListener('wheel',      _discCanvas._onWheel);
        if (_discCanvas._onMD)     _discCanvas.removeEventListener('mousedown',  _discCanvas._onMD);
        if (_discCanvas._onMM)     window.removeEventListener('mousemove',       _discCanvas._onMM);
        if (_discCanvas._onMU)     window.removeEventListener('mouseup',         _discCanvas._onMU);
        if (_discCanvas._onTStart) _discCanvas.removeEventListener('touchstart', _discCanvas._onTStart);
        if (_discCanvas._onTMove)  _discCanvas.removeEventListener('touchmove',  _discCanvas._onTMove);
        if (_discCanvas._onTEnd)   _discCanvas.removeEventListener('touchend',   _discCanvas._onTEnd);
    }
    _discDrag = null; _discPinch = null;
}
function _discResize() {
    if (!_discCanvas) return;
    _discCanvas.width  = _discCanvas.offsetWidth  || 800;
    _discCanvas.height = _discCanvas.offsetHeight || 520;
}
let _discRescanTimer = null;
function _discRescan() {
    const btn = document.getElementById('disc_rescan_btn');
    if (btn) { btn.disabled = true; btn.textContent = '⟳ Scanning...'; }

    if (_discRescanTimer) clearInterval(_discRescanTimer);
    _discRefresh();
    let ticks = 0;
    _discRescanTimer = setInterval(() => {
        _discRefresh();
        ticks++;
        if (ticks >= 5) { // ~5s of rapid polling at 1s intervals
            clearInterval(_discRescanTimer);
            _discRescanTimer = null;
            if (btn) { btn.disabled = false; btn.textContent = '⟳ Rescan'; }
        }
    }, 1000);
}
function _discRenderTable(devs) {
    const tbody = document.getElementById('disc_tbody');
    if (!tbody) return;
    const selfRow = _discSelf ? `
        <tr style="background:rgba(58,142,186,0.08)">
            <td><span class="disc-status online"></span>Online</td>
            <td style="font-weight:600">${_discSelf.name} <span style="color:var(--accent-color);font-size:10px">(THIS DEVICE)</span></td>
            <td style="font-family:monospace">${_discSelf.ip}:${_discSelf.port}</td>
            <td style="font-family:monospace;font-size:11px;color:var(--text-secondary)">${_discSelf.mac}</td>
            <td style="color:var(--text-secondary)">v${_discSelf.fw}</td>
            <td style="color:var(--text-secondary);font-size:11px">–</td>
            <td><span style="color:var(--text-secondary);font-size:11px">–</span></td>
        </tr>` : '';
    tbody.innerHTML = selfRow + devs.map(n => `
        <tr style="cursor:pointer" onclick="_discShowAuth(${JSON.stringify(n).replace(/"/g,'&quot;')})">
            <td><span class="disc-status ${n.reachable ? 'online' : 'offline'}"></span>${n.reachable ? 'Online' : 'Offline'}</td>
            <td style="font-weight:600">${n.name}</td>
            <td style="font-family:monospace">${n.ip}:${n.port}</td>
            <td style="font-family:monospace;font-size:11px;color:var(--text-secondary)">${n.mac}</td>
            <td style="color:var(--text-secondary)">v${n.fw}</td>
            <td style="color:var(--text-secondary);font-size:11px">${_fmtLastSeen(n)}</td>
            <td>${n.reachable
                ? `<button class="btn btn-primary" style="padding:4px 10px;font-size:11px" onclick="event.stopPropagation();_discShowAuth(${JSON.stringify(n).replace(/"/g,'&quot;')})">CONNECT</button>`
                : `<span style="color:var(--text-secondary);font-size:11px">–</span>`
            }</td>
        </tr>`).join('');
}
function _discShowGraph() {
    _discMode = 'graph';
    _toggleDiscoveryElements();
    _discStart();
}
function _toggleDiscoveryElements() {
    const graphEl = document.getElementById('disc_graph_view');
    const tableEl = document.getElementById('disc_table_view');
    const hintEl  = document.getElementById('disc_hint');
    const navEl   = document.getElementById('disc_nav_overlay');

    if (graphEl) graphEl.style.display = (_discMode === 'graph') ? '' : 'none';
    if (tableEl) tableEl.style.display = (_discMode === 'table') ? '' : 'none';
    if (hintEl)  hintEl.style.display  = (_discMode === 'graph') ? '' : 'none';
    if (navEl)   navEl.style.display   = (_discMode === 'graph') ? '' : 'none';
}
function _discLayout(devs) {
    const cx = _discCanvas.width / 2, cy = _discCanvas.height / 2;
    const n  = devs.length;
    // Golden Spiral Layout for "Galaxy" effect
    // baseDistance controls how far nodes are from each other (Spacious)
    const baseDistance = n > 150 ? 115 : n > 50 ? 100 : 85;
    
    let placed = [];
    // Sort by ping so they look organized even in the spiral
    const sorted = [...devs].sort((a,b) => (a.ping || 999) - (b.ping || 999));

    for (let i = 0; i < n; i++) {
        const d = sorted[i];
        // Golden angle distribution for natural organic growth
        const angle = i * 137.508 * (Math.PI / 180); 
        
        // Radius is now a combination of SPIRAL position (for spacing) 
        // and PING (for technical distance).
        // Ping 0-500ms maps to a range.
        const pingFactor = d.reachable ? ((d.ping || 0) / 500) : 1.0;
        const spiralR    = baseDistance * Math.sqrt(i + 2);
        
        // Final radius: mostly spiral-based but pushed/pulled by ping
        const r = spiralR * (0.8 + 0.4 * pingFactor) * (1 + (Math.random() * 0.03));
        
        placed.push({
            ...d,
            x: cx + r * Math.cos(angle),
            y: cy + r * Math.sin(angle),
            pulse: Math.random() * Math.PI * 2
        });
    }
    _discData = placed;
    _discPopulateNav(placed);
}
function _discPopulateNav(devs) {
    const list = document.getElementById('disc_nav_list');
    if (!list) return;
    const sorted = [...devs].sort((a,b) => a.name.localeCompare(b.name));
    const selfItem = _discSelf ? `
        <div class="disc-nav-item" onclick="_discCenterDevice('${_discSelf.mac}')">
            <span class="dot"></span> ${_discSelf.name} <span style="color:var(--accent-color);font-size:9px">(YOU)</span>
        </div>` : '';
    list.innerHTML = selfItem + sorted.map(d => `
        <div class="disc-nav-item ${d.reachable ? '' : 'offline'}" onclick="_discCenterDevice('${d.mac}')">
            <span class="dot"></span> ${d.name}
        </div>
    `).join('');
}
function _discCenterDevice(mac) {
    const isSelf = _discSelf && _discSelf.mac === mac;
    const node = isSelf ? _discSelf : _discData.find(d => d.mac === mac);
    if (!node) return;

    if (_discMode === 'graph') {
        if (isSelf) return; // self isn't plotted on the graph layout
        const cx = _discCanvas.width / 2, cy = _discCanvas.height / 2;
        const targetZoom = 2.5;
        _discZoomTarget = targetZoom;
        _discOffXTarget = -(node.x - cx) * targetZoom;
        _discOffYTarget = -(node.y - cy) * targetZoom;
    }
}
function _discLoop() {
    _discRAF = requestAnimationFrame(_discLoop);
    if (!_discCtx) return;
    const ctx = _discCtx, W = _discCanvas.width, H = _discCanvas.height;
    const cx = W / 2, cy = H / 2;
    const t  = performance.now() * 0.001;

    // Smooth zoom and pan easing (lerp toward target)
    _discZoom += (_discZoomTarget - _discZoom) * 0.08;
    _discOffX += (_discOffXTarget - _discOffX) * 0.08;
    _discOffY += (_discOffYTarget - _discOffY) * 0.08;

    // Background — match website panel color (#252525)
    ctx.fillStyle = '#1e1e1e';
    ctx.fillRect(0, 0, W, H);

    // Dot grid (subtle, site-tone)
    ctx.fillStyle = 'rgba(58,142,186,0.09)';
    for (let gx = 0; gx < W; gx += 32)
        for (let gy = 0; gy < H; gy += 32) {
            ctx.beginPath(); ctx.arc(gx, gy, 1, 0, 6.283); ctx.fill();
        }

    // Apply viewport transform (zoom + pan) — background already drawn above
    ctx.save();
    ctx.translate(cx + _discOffX, cy + _discOffY);
    ctx.scale(_discZoom, _discZoom);
    ctx.translate(-cx, -cy);

    // Adaptive node size based on device count
    const count = _discData.length;
    const nr    = count > 150 ? 5 : count > 60 ? 7 : count > 20 ? 10 : 15;
    // Zoom-dependent label visibility
    const showName = _discZoom >= 0.8;
    const showIP   = _discZoom >= 1.6;
    // Dynamic label size: compensated for zoom to stay 10-13px on user's screen
    const labelSize = (9 + Math.min(4, _discZoom)) / _discZoom;

    // Dynamic Universe Radius calculation
    let universeR = Math.min(cx, cy) * 0.9;
    if (count > 0) {
        _discData.forEach(n => {
            const d = Math.hypot(n.x - cx, n.y - cy);
            if (d > universeR) universeR = d;
        });
    }
    const maxR = universeR + 40;

    // Rings — draw subtle orbits throughout the galaxy
    const numRings = Math.max(3, Math.ceil(maxR / 120));
    ctx.lineWidth = 1;
    for (let i = 1; i <= numRings; i++) {
        ctx.beginPath();
        ctx.arc(cx, cy, (maxR / numRings) * i, 0, 6.283);
        ctx.strokeStyle = 'rgba(58,142,186,0.12)';
        ctx.stroke();
    }

    // Radar sweep — matches the expanded universe
    _discRadar = (t * 0.18) % (Math.PI * 2);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, maxR, _discRadar, _discRadar + 0.75);
    ctx.closePath();
    ctx.fillStyle = 'rgba(58,142,186,0.06)';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(maxR * Math.cos(_discRadar), maxR * Math.sin(_discRadar));
    ctx.strokeStyle = 'rgba(58,142,186,0.5)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    // Connection lines
    ctx.lineWidth = 0.5;
    ctx.setLineDash(count > 100 ? [] : [4, 8]);
    _discData.forEach(n => {
        const alpha = count > 100 ? 0.18 : 0.12 + 0.10 * (0.5 + 0.5 * Math.sin(t * 0.4 + n.pulse));
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(n.x, n.y);
        ctx.strokeStyle = n.reachable ? `rgba(58,142,186,${alpha})` : `rgba(200,80,80,${alpha * 0.6})`;
        ctx.stroke();
    });
    ctx.setLineDash([]);

    // Center node
    const sp = 0.5 + 0.5 * Math.sin(t * 0.6);
    ctx.beginPath(); ctx.arc(cx, cy, 18 + sp * 3, 0, 6.283);
    ctx.fillStyle = `rgba(58,142,186,${0.08 + 0.06 * sp})`; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, 13, 0, 6.283);
    ctx.fillStyle = '#2c2c2c'; ctx.fill();
    ctx.strokeStyle = '#3a8eba'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, 13, 0, 6.283); ctx.stroke();
    ctx.fillStyle = '#e0e0e0'; ctx.font = 'bold 7px monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('THIS', cx, cy - 3); ctx.fillText('DEV', cx, cy + 5);
    if (_discSelf) {
        ctx.fillStyle = '#3a8eba'; ctx.font = '8px monospace';
        ctx.fillText(_discSelf.name, cx, cy + 22);
        ctx.fillStyle = '#b0b0b0'; ctx.font = '7px monospace';
        ctx.fillText(_discSelf.ip, cx, cy + 31);
    }

    // Device nodes
    _discData.forEach(n => {
        const p      = count > 100 ? 0.5 : 0.5 + 0.5 * Math.sin(t * 0.5 + n.pulse);
        const online = n.reachable;

        if (online && nr >= 8) {
            ctx.beginPath(); ctx.arc(n.x, n.y, nr + 4 + p * 3, 0, 6.283);
            ctx.fillStyle = `rgba(58,142,186,${0.06 + 0.04 * p})`; ctx.fill();
        }
        ctx.beginPath(); ctx.arc(n.x, n.y, nr, 0, 6.283);
        ctx.fillStyle = online ? '#2c2c2c' : '#2a1a1a'; ctx.fill();
        ctx.strokeStyle = online ? '#3a8eba' : '#cc4444';
        ctx.lineWidth = nr > 8 ? 2 : 1;
        ctx.beginPath(); ctx.arc(n.x, n.y, nr, 0, 6.283); ctx.stroke();

        if (nr >= 8) {
            ctx.fillStyle = online ? '#e0e0e0' : '#cc4444';
            ctx.font = `bold ${nr > 10 ? 7 : 6}px monospace`;
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(online ? '32' : 'X', n.x, n.y);
        }

        if (showName) {
            ctx.font = `${labelSize}px monospace`;
            ctx.fillStyle = online ? '#e0e0e0' : 'rgba(200,80,80,0.75)';
            ctx.fillText(n.name, n.x, n.y + nr + labelSize + 2);
        }
        if (showIP) {
            ctx.font = `${labelSize - 1}px monospace`;
            ctx.fillStyle = '#b0b0b0';
            let label = n.ip;
            if (n.reachable && n.ping > 0) label += ` (${n.ping}ms)`;
            ctx.fillText(label, n.x, n.y + nr + labelSize * 2 + 4);
        }
    });

    ctx.restore(); // end viewport transform (zoom + pan)
}
function _discClick(e) {
    if (!_discCanvas || !_discData.length || _discDrag) return;
    const rect = _discCanvas.getBoundingClientRect();
    const cx   = _discCanvas.width / 2, cy = _discCanvas.height / 2;
    // Canvas pixel coords
    const cpx  = (e.clientX - rect.left) * (_discCanvas.width  / rect.width);
    const cpy  = (e.clientY - rect.top)  * (_discCanvas.height / rect.height);
    // Invert viewport transform: world = (canvas - center - offset) / zoom + center
    const mx   = (cpx - cx - _discOffX) / _discZoom + cx;
    const my   = (cpy - cy - _discOffY) / _discZoom + cy;
    // Hit radius: larger on mobile/small screens for easier clicking
    let hitR = _discData.length > 150 ? 8 : _discData.length > 60 ? 11 : _discData.length > 20 ? 14 : 18;
    if (window.innerWidth < 768) hitR += 6; // +6px boost for fingers
    for (const n of _discData) {
        if ((mx - n.x) ** 2 + (my - n.y) ** 2 < hitR * hitR) {
            _discShowAuth(n);
            return;
        }
    }
}
function _fmtLastSeen(node) {
    const s = node.last_seen_ago_s;
    if (s === undefined || s === null) return 'Last seen: unknown';
    let ago;
    if (s < 2) ago = 'just now';
    else if (s < 60) ago = s + 's ago';
    else if (s < 3600) ago = Math.floor(s / 60) + 'm ago';
    else ago = Math.floor(s / 3600) + 'h ago';
    if (node.last_seen) {
        const d = new Date(node.last_seen * 1000);
        return 'Last seen: ' + ago + ' (' + d.toLocaleTimeString() + ')';
    }
    return 'Last seen: ' + ago;
}
// ---- data and click, for the W610: the peers come from vals.html (D lines, see w610.js valsParse), a click opens the peer ----
var _discName;
function _discShowAuth(n) { if (n.ip) window.open('http://' + n.ip + (n.port && n.port != 80 ? ':' + n.port : '') + '/', '_blank'); }
function _discCloseAuth() {}
var _discBusy;
function _discRefresh() {
  if (_discBusy) return;
  _discBusy = Promise.all([valsGet(), _discName == null ? R('sta_config.html').then(function (m) { _discName = V(m, 'HN'); }) : 0]).then(function (a) {
    var v = a[0], now = Math.floor(Date.now() / 1000);
    _discSelf = { ip: location.hostname, port: 80, mac: v.mac || '', name: _discName || 'USR-W610', fw: v.fw || '', lat: 0, lon: 0 };
    var devs = v.peers.map(function (p) { p.reachable = !!p.ip; p.last_seen_ago_s = p.age; p.last_seen = now - p.age; return p; });
    if (_discCanvas) _discLayout(devs);
    _discRenderTable(devs);
  }).catch(function () {}).then(function () { _discBusy = 0; });
}
