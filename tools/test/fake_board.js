// Fake W610 web server for the single-page UI: /EN/<page>.html prints addCfg lines (names and ids from src/webui/ids.json),
// POST /EN/do_cmd.html applies CMD/GO/SETn=<id>=<value>. Serves the built page at "/".
// usage: node fake_board.js [port] [page.html]    state is printed at GET /_state, requests at /_log
let cmN = 0;
const http = require('http'), fs = require('fs'), path = require('path');
const ids = require('../../src/webui/ids.json');
let bootAt = Date.now() - 100000, blockedLive = false;
const port = +process.argv[2] || 8080, pagef = process.argv[3] || path.join(__dirname, '../../build/usr_ui_raw.html');
const def = {
  ssid_name: 'SAT', ssid_name3: 'SAT', S_SecurityMode: 'WPA3SAE', S_SecurityMode3: 'WPA3SAE', S_EncryptionType: 'AES', S_EncryptionType3: 'AES',
  S_EnTy_Pass_P: '12341234', S_EnTy_Pass_P3: '12341234', WAN_TYPE: '2', SWANIP: '172.16.6.231', SWANMSK: '255.255.248.0', SWANGW: '172.16.0.254',
  HN: 'USR-W610_80D0', hd_ver: 'A', apsta_en: 'off', apcli_enable: '1', sys_opmode: '2', NK_ssid_name: 'USR-W610', AP_SecurityMode: 'WPA2PSK',
  AP_EnTy_Pass_P: 'apapap123', AP_entcy_input: 'AES', Frequency_name: '6', dhcp_name: '1', LANIP: '10.10.100.254', LANMSK: '255.255.255.0',
  RMIP: '0.0.0.0', RMPORT: '80', uart_baudrate: '16', uart_bits: '3', uart_parity: '0', uart_stop: '0', uart_fc: '0', net_mode: 'client', net_protocol: 'TCP', net_port: '8899', net_ip: '192.168.2.10',
  tcp_ms: '10', tcp_to: '300', tcp_pass: '0', modbuspoll_en: 'off', ModbusPoll_Time: '200 1,3,0,1,5,1;1,3,2,2,9,10;2,4,10,4,3,5;L2,3', phy_en: 'on', phy_mode: 'disable', LAN_DHCPD_START: '10.10.100.100', LAN_DHCPD_END: '10.10.100.200', SYSPS: 'admin', admuser: 'admin'
};
const S = {}, log = []; let pm = 0, engine = true;     // pm = last Power Meter result word the fake engine reports (seq << 16 | unit << 8 | result)
for (const p in ids) for (const [n, i] of ids[p]) if (!S[n]) S[n] = { i: parseInt(i, 16), v: def[n] != null ? def[n] : '' };
S.UDPACL = { i: 0x11310200, v: 'A,S' }; S.KICK = { i: -1, v: '0' }; const kicked = new Set();   // M2M_REMOTE_HRTPAT (access control text) and SYS_RM_EN (KICK), not printed by any page
S.httpd_head = { i: 0x122d0200, v: '' };     // a stock setting that its page does not print (write only)
// The job image (src/jobs.h): the page's own builder and parser. S.ModbusPoll_Time is only a text view of the image for the tests (old text jobs written to it are turned into an image).
const wsrc = fs.readFileSync(path.join(__dirname, '../../src/webui/w610.js'), 'utf8');
const grab = n => { const a = wsrc.indexOf('function ' + n + '('); let d = 0, i = wsrc.indexOf('{', a); for (let k = i; ; k++) { if (wsrc[k] == '{') d++; if (wsrc[k] == '}' && !--d) return wsrc.slice(a, k + 1); } };
const win = {}, J = new Function('window', 'var JOBS_MAX=900,JIMG_MAX=4096;' + ['mbCrc', 'packJobsBinary', 'unpackJobsBinary', 'jimgBuild', 'jimgParse'].map(grab).join('\n') + 'return {jimgBuild,jimgParse}')(win);
let img = null, jobsFail = false;
function textJobs(t) {      // "<ms>[s][t][b][d] slave,func,addr,count,type[,every[,value]];...  L<job>,<slave>[,every]  G<first>,<count>,<every>,<slave>,...  F<job>,<slave>,<every>"
  const p = (t || '200').split(' '), ms = parseInt(p[0]) || 200, out = [], pv = [];
  for (const j of (p[1] || '').split(';')) {
    const x = j.split(','); if (x.length < 2) continue;
    if (!/^[GLF]/.test(x[0])) for (const c of [0, 1, 3, 4]) { if (x[c] === undefined || x[c] === '') x[c] = pv[c]; else pv[c] = x[c]; }
    if (x[0][0] == 'L' || x[0][0] == 'F') { const o = out[+x[0].slice(1)]; if (o && o.fc <= 4) out.push({ uid: +x[1], fc: o.fc, addr: o.addr, qty: o.qty, type: o.type, interval: x[2] ? x[2] * 10 : ms, src: x[0][0] == 'F' ? +x[0].slice(1) : undefined }); continue; }
    if (x[0][0] == 'G') { const f = +x[0].slice(1), n = +x[1]; for (const u of x.slice(3).map(Number)) for (let k = f; k < f + n; k++) { const o = out[k]; if (o && o.fc <= 4 && o.src == null) out.push({ uid: u, fc: o.fc, addr: o.addr, qty: o.qty, type: o.type, interval: x[2] ? x[2] * 10 : o.interval, src: k }); } continue; }
    const w = x[1] > 4; out.push({ uid: +x[0], fc: +x[1], addr: +x[2], qty: +x[3], type: +x[4], interval: x[5] && x[5] != '0' ? x[5] * 10 : ms, val: w ? x[6] : undefined });
  }
  return { ms, o: { ms, single: /s/.test(p[0]), tr: /t/.test(p[0]), gw: /g/.test(p[0]), blk: /b/.test(p[0]), dbg: /d/.test(p[0]) }, jobs: out };
}
function viewText(p) {
  return p.ms + (p.single ? 's' : '') + (p.tr ? 't' : '') + (p.gw ? 'g' : '') + (p.blk ? 'b' : '') + (p.dbg ? 'd' : '') + (p.jobs.length ? ' ' + p.jobs.map(j => j.src != null ? 'F' + j.src + ',' + j.uid + ',' + Math.round(j.interval / 10) : [j.uid, j.fc, j.addr, j.qty, j.type, j.interval == p.ms ? '' : Math.round(j.interval / 10), j.fc > 4 ? j.val : ''].join(',').replace(/,+$/, '')).join(';') : '');
}
function setImage(i) { img = i; const p = J.jimgParse(new Uint8Array(i)); if (p) S.ModbusPoll_Time.v = viewText(p); }
function setText(t) { const x = textJobs(t); const jobs = x.jobs; try { setImage(Buffer.from(J.jimgBuild(jobs, x.o).img)); } catch (e) { S.ModbusPoll_Time.v = t; } }
const byId = {}; for (const n in S) byId[S[n].i] = n;
setText(S.ModbusPoll_Time.v);
const survey = '<tr><td><input type=radio name=selectedSSID value="Cafe" onClick="selectedSSIDChange(this.value,\'aa:bb:cc:dd:ee:01\',\'In\',6,\'AES\',\'WPA2PSK\')"></td><td>Cafe</td><td>aa:bb:cc:dd:ee:01</td><td>70</td><td>6</td><td>AES</td><td>WPA2PSK</td><td>In</td></tr>'
  + '<tr><td><input type=radio name=selectedSSID value="Lab-5" onClick="selectedSSIDChange(this.value,\'aa:bb:cc:dd:ee:02\',\'In\',11,\'AES\',\'WPA3SAE\')"></td><td>Lab-5</td><td>aa:bb:cc:dd:ee:02</td><td>40</td><td>11</td><td>AES</td><td>WPA3SAE</td><td>In</td></tr>';
http.createServer((q, r) => {
  const ch = []; q.on('data', c => ch.push(c)); q.on('end', () => {
    const raw = Buffer.concat(ch); let b = raw.toString('latin1');
    const u = q.url.split('?')[0]; log.push(q.method + ' ' + u + (q.method == 'POST' ? ' ' + b.slice(0, 300) : ''));
    if (u == '/EN/usr2.html') { r.setHeader('Content-Type', 'text/html'); return r.end(fs.readFileSync(pagef.replace('usr_ui', 'usr_ui2').replace(/\.html$/, '.js'))); }   // the script loaded on first use
    if (u == '/' || u == '/index.htm') { r.setHeader('Content-Type', 'text/html'); return r.end(fs.readFileSync(pagef)); }
    if (u == '/_state') return r.end(JSON.stringify(Object.fromEntries(Object.entries(S).map(([k, v]) => [k, v.v]))));
    if (u == '/_jobsfail') { jobsFail = q.url.indexOf('off') < 0; return r.end('ok'); }
    if (u == '/_log') return r.end(log.join('\n'));
    if (u == '/_restart') { bootAt = Date.now() + 1000 * (+q.url.split('=')[1] || 0); return r.end('ok'); }
    if (u == '/_engine') { engine = b != 'off' && q.url.indexOf('off') < 0; return r.end('ok'); }
    if (u == '/EN/vals.html') {
      const conns = () => { cmN += 1; return 'C,s,9,192.168.2.77,51234,' + 100 * cmN + ',' + 2000 * cmN + ',' + cmN + '\nC,b,12,0,0,50,60,0\n'; };        // like vals_page in src/uipage.c: E | R,seq,unit,res | J,id,unit,type,ok,hex (every read job: value = its id as little-endian bytes)
      if (!engine) return r.end('M,9ca525d480d1\nI,172.16.3.35\nV,7.03T.07\nE\n');
      let o = 'M,9ca525d480d1\nI,172.16.3.35\nV,7.03T.07\nU,' + Math.floor((Date.now() - bootAt) / 1000) + '\n' + (blockedLive ? 'P\n' : '') + 'D,3,USR-W610_80AA|9ca525d48099|7.03T.07|0|0|80|192.168.2.55\n' + (S.net_protocol.v == 'UDP' && S.net_mode.v == 'server' ? 'A,' + S.UDPACL.v + '\n' + S.UDPACL.v.split(',').slice(2).map((ip, i) => 'Q,' + (i + 1) + ',' + ip + ',' + (kicked.has(i + 1) ? 0 : 5000 + i) + ',' + 100 * (i + 1) + ',' + 200 * (i + 1) + ',3,' + (kicked.has(i + 1) ? 1 : 0) + '\n').join('') : '') + conns() + (pm ? 'R,' + (pm >> 16 & 255) + ',' + (pm >> 8 & 255) + ',' + (pm & 255) + '\n' : '');
      const SZ = [1, 2, 4, 8, 1, 2, 4, 8, 2, 4, 8], txt = (S.ModbusPoll_Time.v.split(' ')[1] || '').split(';').filter(x => x), jobs = [];
      // the engine's loader (src/modbus.c load + src/jobs.h job_copy_dev): plain jobs, L<job>,<slave> and G<first>,<count>,<every>,<slave>...
      const pv = [];
      txt.forEach(j => {
        const x = j.split(',');
        if (!/^[GLF]/.test(x[0])) for (const c of [0, 1, 3, 4]) { if (x[c] === undefined || x[c] === '') x[c] = pv[c]; else pv[c] = x[c]; }   // an empty slave, function, count or type repeats the job before
        if (x[0][0] == 'L' || x[0][0] == 'F') { const s0 = jobs[+x[0].slice(1)]; if (s0 && s0.fc <= 4) jobs.push({ slave: +x[1], fc: s0.fc, type: s0.type, src: x[0][0] == 'F' ? +x[0].slice(1) + 1 : undefined }); return; }
        if (x[0][0] == 'G') {
          const f = +x[0].slice(1), n = +x[1];
          for (const u of x.slice(3).map(Number)) {
            const rs = []; for (let k = f; k < f + n; k++) if (jobs[k] && jobs[k].fc <= 4) rs.push(k);
            if (!rs.length || u < 1 || u > 247 || rs.some(k => jobs[k].src != null || jobs[k].slave == u || jobs.some(q => q.src == k + 1 && q.slave == u))) continue;
            rs.forEach(k => jobs.push({ slave: u, fc: jobs[k].fc, type: jobs[k].type, src: k + 1 }));
          }
          return;
        }
        jobs.push({ slave: +x[0], fc: +x[1], type: +x[4] });
      });
      jobs.forEach((j, i) => { if (j.fc > 4) return; const id = j.src || i + 1, n = SZ[j.type] || 1; o += 'J,' + id + ',' + j.slave + ',' + j.type + ',1,' + ((id + (j.src ? 10 * j.slave : 0)) & 255).toString(16).padStart(2, '0') + '00'.repeat(n - 1) + '\n'; });
      return r.end(o);
    }
    if (u == '/EN/jobs.html') { r.setHeader('Content-Type', 'text/html'); return r.end(img && J.jimgParse(new Uint8Array(img)) ? img : 'NONE'); }
    if (q.method == 'POST' && u == '/EN/do_cmd.html' && /multipart/.test(q.headers['content-type'] || '')) {      // CMD=JOBS_BIN, field "jobs" (src/jobs_up.c): checked, stored, read back by the page
      const bd = Buffer.from('--' + /boundary=(.+)$/.exec(q.headers['content-type'])[1]), at = raw.indexOf('name="jobs"');
      if (at < 0 || !/(^|&)CMD=JOBS_BIN(&|$)/.test(q.url.split('?')[1] || '')) { r.statusCode = 400; return r.end('no jobs'); }
      const st = raw.indexOf('\r\n\r\n', at) + 4, en = raw.indexOf(bd, st) - 2, im = raw.subarray(st, en);
      if (J.jimgParse(new Uint8Array(im)) && !(jobsFail)) { setImage(Buffer.from(im)); if (blockedLive && false) blockedLive = true; }
      return r.end('ok');
    }
    const m = /^\/EN\/(\w+)\.html$/.exec(u);
    if (m && q.method == 'GET' && m[1] == 'site_survey') return r.end('<table>' + survey + '</table>');
    if (m && q.method == 'GET' && ids[m[1] + '.html']) return r.end('<script>' + ids[m[1] + '.html'].map(([n]) => `addCfg('${n}',0x${S[n].i.toString(16).padStart(8, '0')},'${S[n].v.replace(/'/g, "\\'")}');`).join('\n') + '</script>');
    if (m && q.method == 'POST') {
      const f = new URLSearchParams(b);
      if (/^do_cmd/.test(m[1] + '.html')) for (const [k, v] of f) { const x = /^SET\d+$/.test(k) && /^(\d+)=([\s\S]*)$/.exec(v); if (x && byId[x[1]]) { S[byId[x[1]]].v = x[2]; if (byId[x[1]] == 'ModbusPoll_Time') setText(x[2]); if (byId[x[1]] == 'UDPACL') { const [txt, kk] = x[2].split(';'); S.UDPACL.v = txt; if (kk === undefined) kicked.clear(); else { S.KICK.v = kk; const sl = +kk & 255; if (sl == 255) for (let q = 1; q <= 10; q++) kicked.add(q); else kicked.add(sl); } } if (byId[x[1]] == 'RMPORT') setTimeout(() => { pm = (+x[2] >> 8) << 16 | (+x[2] & 255) << 8 | (S.RMIP.v.split('.')[3] == '1' ? 1 : 5); }, 1200); } else if (/^SET/.test(k)) { r.statusCode = 400; return r.end('bad id'); } }
      return r.end('ok');
    }
    r.statusCode = 404; r.end('404');
  });
}).listen(port, () => console.log('fake board on', port));
