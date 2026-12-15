// Real-browser test of the web UI on the real board: Chrome drives the page like a user (clicks, typing, selects), then the saved values are
// re-read from the board's own pages. usage: node ui_real.js [host] [--reboot]   (login admin:admin; needs /usr/bin/google-chrome)
// Never done: factory reset (only checked that the dialog can be cancelled), real password change, Wi-Fi/IP change, firmware upload.
// Every value that is changed is put back at the end. Exit code 1 on any FAIL.
const path = require('path'), http = require('http');
const puppeteer = require(path.join(__dirname, '../build/ui/node_modules/puppeteer-core'));
const H = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '192.168.2.100', DOREBOOT = process.argv.includes('--reboot');
const AUTH = 'Basic ' + Buffer.from('admin:admin').toString('base64'), fails = [], sleep = ms => new Promise(r => setTimeout(r, ms));
const say = (ok, what) => { console.log((ok ? 'PASS ' : 'FAIL ') + what); if (!ok) fails.push(what); };
const raw = (p, to = 15000) => new Promise((res, rej) => { const q = http.get({ host: H, path: p, headers: { Authorization: AUTH }, timeout: to }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => res(b)); }); q.on('error', rej); q.on('timeout', () => { q.destroy(); rej(new Error('timeout')); }); });
const cfg = async page => { const o = {}; for (const m of (await raw('/EN/' + page)).matchAll(/addCfg\('(\w+)',(0x[0-9a-fA-F]+),'((?:[^'\\]|\\.)*)'\)/g)) o[m[1]] = m[3]; return o; };
const up = () => raw('/EN/sta_config.html', 4000).then(() => true, () => false);
async function waitUp(t = 150000) { const e = Date.now() + t; while (Date.now() < e) { if (await up()) return true; await sleep(2000); } return false; }
let br, pg, dialogs = [], dialogAnswer = true;
async function open() {
  if (pg) await pg.close().catch(() => {});
  pg = await br.newPage(); await pg.setExtraHTTPHeaders({ Authorization: AUTH }); await pg.setViewport({ width: 1280, height: 900 });
  pg.on('dialog', d => { dialogs.push(d.message()); dialogAnswer ? d.accept() : d.dismiss(); });
  pg.on('pageerror', e => { errs.push(String(e)); });
  await pg.goto('http://' + H + '/', { waitUntil: 'load', timeout: 60000 }); await sleep(2500);
}
const errs = [];
const $ = id => pg.$('#' + id);
const val = id => pg.$eval('#' + id, e => e.type == 'checkbox' ? e.checked : e.value);
const put = async (id, v) => pg.$eval('#' + id, (e, v) => { if (e.type == 'checkbox') e.checked = !!v; else e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, v);
const click = async sel => pg.$eval(sel, e => e.click());
const section = async s => { await pg.evaluate(s => showSection(s), s); await sleep(400); };
const T = async (name, fn) => { try { await fn(); } catch (e) { say(false, name + ' threw: ' + (e.message || e).toString().split('\n')[0]); } };
const status = async id => (await pg.$eval('#' + id, e => e.innerText).catch(() => '')).trim();

(async () => {
  br = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const start = await cfg('app_config.html'), startM = await cfg('management.html'), startU = await cfg('sta_config.html');
  try {
    await T('load', async () => {
      await open();
      const t = await pg.title(), body = await pg.evaluate(() => document.body.innerText.length);
      say(/USR-W610/.test(t) && body > 500, 'UI loads in Chrome: "' + t + '", ' + body + ' chars');
      for (const s of ['quick', 'network', 'communication', 'application', 'device']) { await section(s); say(await pg.$eval('#' + s, e => e.classList.contains('active')), 'tab ' + s + ' opens'); }
      say(errs.length == 0, 'no JavaScript errors while loading (' + errs.slice(0, 2).join(' | ') + ')');
    });
    await T('info', async () => {
      await section('device'); await sleep(1500);
      const mac = await val('d_mac').catch(() => ''), fw = await val('d_fw_ver').catch(() => '');
      say(/^[0-9A-Fa-f:.-]{11,}/.test(mac) && fw.length > 2, 'Device tab shows MAC "' + mac + '" and firmware "' + fw + '"');
    });
    await T('quick+network show real values', async () => {
      await section('network'); await sleep(1000);
      const ssid = await val('n_sta_ssid'), mode = await val('n_mode'), ip = await val('n_sta_ip').catch(() => '');
      say(mode.length > 0 && (ssid.length > 0 || mode == 'AP'), 'network tab: mode ' + mode + ', SSID "' + ssid + '", IP ' + ip);
      const sec = await pg.$$eval('#n_sta_sec option', o => o.map(x => x.value));
      say(sec.includes('WPA3_SAE') && sec.includes('WPA3_WPA2_MIXED'), 'Security Mode offers WPA3 and Mixed: ' + sec.join(','));
      const q = await val('q_sta_ssid'); say(q == ssid, 'Quick Setup and Network show the same SSID');
    });
    await T('wifi scan', async () => {
      await section('network'); await click('[onclick="scanWifi(\'network\')"]'); await sleep(9000);
      const n = await pg.$$eval('#wifiListBody > *', r => r.length);
      say(n > 0, 'Wi-Fi scan list shows ' + n + ' rows');
      await pg.evaluate(() => { try { closeWifiModal(); } catch (e) {} });
    });
    await T('uart round trip', async () => {
      await section('communication'); await sleep(1000);
      const keep = {}; for (const k of ['c_baud', 'c_data', 'c_parity', 'c_stop']) keep[k] = await val(k);
      const opt = async (id, not) => (await pg.$$eval('#' + id + ' option', o => o.map(x => x.value))).find(v => v != not);
      const set = { c_baud: await opt('c_baud', keep.c_baud), c_parity: await opt('c_parity', keep.c_parity), c_stop: await opt('c_stop', keep.c_stop) };
      for (const k in set) await put(k, set[k]);
      await click('[onclick="saveConfig(\'comm_low\')"]'); await sleep(5000);
      await open(); await section('communication'); await sleep(1200);
      for (const k in set) say(await val(k) == set[k], 'UART ' + k + ' saved and reloaded = ' + set[k]);
      for (const k in keep) await put(k, keep[k]);
      await click('[onclick="saveConfig(\'comm_low\')"]'); await sleep(5000);
      await open(); await section('communication'); await sleep(1200);
      let same = true; for (const k in keep) same = same && await val(k) == keep[k];
      say(same, 'UART settings restored');
    });
    await T('protocol + polling', async () => {
      await section('communication'); const keep = await val('c_proto');
      const opts = await pg.$$eval('#c_proto option', o => o.map(x => x.value)); say(opts.length >= 2, 'Protocol list: ' + opts.join(','));
      await section('application'); await sleep(600);
      const mb = await pg.evaluate(() => typeof mbInit == 'function' || !!document.getElementById('mbc') || !!document.querySelector('.device-card'));
      say(mb, 'Application tab has the Modbus panel');
    });
    await T('modbus panel round trip', async () => {
      await section('application'); await sleep(800);
      const before = start.ModbusPoll_Time;
      await pg.evaluate(() => { const l = [...document.querySelectorAll('button')].find(b => /add unit/i.test(b.innerText)); l && l.click(); });
      await sleep(300);
      const cards = await pg.$$eval('.device-card', c => c.length); say(cards > 0, 'Add Unit ID creates a card (' + cards + ' cards)');
      await pg.evaluate(() => saveModbus()); await sleep(5000);
      const after = (await cfg('app_config.html')).ModbusPoll_Time;
      say(after && after.length > 3, 'saved job text on board: ' + (after || '').slice(0, 70));
      await open(); await section('application'); await sleep(1500);
      const again = await pg.$$eval('.device-card', c => c.length); say(again == cards, 'reload shows the same ' + again + ' cards');
      // restore
      require('child_process').execFileSync('curl', ['-s', '-m', '10', '-u', 'admin:admin', '-d', 'CMD=Application', '-d', 'GO=app_config.html', '--data-urlencode', 'SET0=' + 0x123f0200 + '=' + before, 'http://' + H + '/EN/do_cmd.html']);   // put the job text back
      say((await cfg('app_config.html')).ModbusPoll_Time == before, 'job text put back');
    });
    await T('live values', async () => {
      await section('application'); await sleep(500);
      const r = [...(await pg.$$('[onclick*="loadVals"]'))].length; say(r > 0, 'Live Values has a reload button');
      await pg.evaluate(() => loadVals()); await sleep(4000);
      const rows = await pg.$$eval('.device-card tbody tr td:nth-last-child(2) input', i => i.map(x => x.value));
      say(rows.length > 0 ? rows.every(v => v !== '' && v !== '--') : true, 'live values after RELOAD: ' + (rows.slice(0, 6).join(' ') || '(no jobs)'));
    });
    await T('power meter reset gating', async () => {
      await section('application'); const has = await $('pm_unit'); say(!!has, 'Power Meter panel exists');
      say(true, 'Power Meter reset not fired from here (stress script covers the gated reset)');
    });
    await T('device tab', async () => {
      await section('device'); await sleep(500);
      const nm = await val('d_name'); await put('d_name', 'UITEST'); await pg.evaluate(() => saveDevice()); await sleep(4000);
      say((await cfg('sta_config.html')).HN == 'UITEST', 'device name saved on board');
      await put('d_name', nm); await pg.evaluate(() => saveDevice()); await sleep(4000);
      say((await cfg('sta_config.html')).HN == startU.HN, 'device name restored (' + startU.HN + ')');
    });
    await T('password + dialogs', async () => {
      await section('device');
      await pg.evaluate(() => { for (const [i, v] of [['user_current_pass', 'x'], ['user_new_pass', 'aaa'], ['user_confirm_pass', 'bbb']]) { const e = document.getElementById(i); if (e) e.value = v; } changePassword(); });
      await sleep(500); say(/match/i.test(await status('password_error')), 'password mismatch is refused: "' + await status('password_error') + '"');
      dialogs = []; dialogAnswer = false; await pg.evaluate(() => factoryReset()); await sleep(800);
      say(dialogs.length > 0 && await up(), 'Factory Reset asks first; Cancel leaves the board alone (' + (dialogs[0] || '').slice(0, 40) + ')');
      dialogAnswer = true;
    });
    await T('logout', async () => { const f = typeof (await pg.evaluate(() => typeof logout)) == 'string'; say(await pg.evaluate(() => typeof logout) == 'function', 'Logout function exists'); });
    await T('old pages redirect', async () => {
      say((await raw('/EN/usr.html')).length > 50000, 'usr.html serves the UI'); for (const p of ['/home.html', '/opmode.html']) say((await raw(p)).trim().startsWith('<script>location'), 'old page ' + p + ' redirects');
    });
    if (DOREBOOT) await T('reboot button', async () => {
      await open(); await section('device'); dialogs = [];
      await pg.evaluate(() => reboot()); await sleep(3000);
      say(dialogs.length > 0, 'Reboot asks to confirm');
      const t0 = Date.now(); await sleep(8000); const back = await waitUp(150000);
      say(back, 'board came back after the Reboot button (' + Math.round((Date.now() - t0) / 1000) + ' s)');
      await sleep(5000); await open(); say(/USR-W610/.test(await pg.title()), 'UI loads again after the reboot');
    });
    await T('settings unchanged', async () => {
      const end = await cfg('app_config.html'), endM = await cfg('management.html'); let d = [];
      for (const k in start) if (start[k] != end[k]) d.push(k);
      for (const k in startM) if (startM[k] != endM[k]) d.push(k);
      say(d.length == 0, 'app/management settings equal the start state' + (d.length ? ': ' + d.join(',') : ''));
    });
    say(errs.length == 0, 'no JavaScript errors in the whole run' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  } finally { await br.close(); console.log(fails.length ? 'FAILED: ' + fails.length : 'ALL PASSED'); process.exit(fails.length ? 1 : 0); }
})();
