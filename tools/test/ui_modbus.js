// Real Chrome + real board + simulated slaves (tools/test/rtu_sim14.py on the TTL adapter, 57600 8N1): builds Modbus devices in the UI, copies them
// to more slave IDs (Copy Registers: same registers, other UID), saves, restarts the board with the Reboot button, then checks that every slave was
// polled and that /EN/vals.html and the Live Values table show the values the slaves hold. Everything is put back at the end.
// usage: node ui_modbus.js [host] [slaves=11] [sim_log]
const path = require('path'), http = require('http'), fs = require('fs');
const puppeteer = require(path.join(__dirname, '../build/ui/node_modules/puppeteer-core'));
const H = process.argv[2] || '192.168.2.100', N = +(process.argv[3] || 11), SIMLOG = process.argv[4] || '/tmp/claude-1000/s/821311782409/scratchpad/rtu_sim14.log';
const AUTH = 'Basic ' + Buffer.from('admin:admin').toString('base64'), fails = [], sleep = ms => new Promise(r => setTimeout(r, ms));
const say = (ok, w) => { console.log((ok ? 'PASS ' : 'FAIL ') + w); if (!ok) fails.push(w); };
const raw = (p, to = 15000) => new Promise((res, rej) => { const q = http.get({ host: H, path: p, headers: { Authorization: AUTH }, timeout: to }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => res(b)); }); q.on('error', rej); q.on('timeout', () => { q.destroy(); rej(new Error('timeout')); }); });
const cfg = async page => { const o = {}; for (const m of (await raw('/EN/' + page)).matchAll(/addCfg\('(\w+)',(0x[0-9a-fA-F]+),'((?:[^'\\]|\\.)*)'\)/g)) o[m[1]] = m[3]; return o; };
const up = () => raw('/EN/sta_config.html', 4000).then(() => true, () => false);
async function waitUp(t = 150000) { const e = Date.now() + t; while (Date.now() < e) { if (await up()) return true; await sleep(2000); } return false; }
const simCount = () => { const l = fs.readFileSync(SIMLOG, 'utf8').trim().split('\n').filter(x => / requests /.test(x)).pop() || ''; const m = {}; for (const x of (l.split('per slave ')[1] || '').split(' ')) { const [s, c] = x.split(':'); if (s) m[+s] = +c; } return m; };
let br, pg; const dialogs = [], errs = [];
async function open() {
  if (pg) await pg.close().catch(() => {});
  pg = await br.newPage(); await pg.setExtraHTTPHeaders({ Authorization: AUTH }); await pg.setViewport({ width: 1400, height: 1000 });
  pg.on('dialog', d => { dialogs.push(d.message()); d.accept(); }); pg.on('pageerror', e => errs.push(String(e)));
  await pg.goto('http://' + H + '/', { waitUntil: 'load', timeout: 60000 }); await sleep(2500);
  await pg.evaluate(() => showSection('application')); await sleep(1500);
}
async function save() { await pg.$eval('[onclick="saveModbus()"]', e => e.click()); await sleep(6000); return (await pg.$eval('#status_app_modbus', e => e.innerText).catch(() => '')).trim(); }
async function restart() { await pg.evaluate(() => reboot()); await sleep(10000); const ok = await waitUp(150000); await sleep(25000); return ok; }
const expect = s => s == 1 ? 0x3fc0 : s == 2 ? 0xffff : s * 100;      // register 0 of slave s, read as UINT16
(async () => {
  br = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const start = await cfg('app_config.html');
  try {
    await open();
    // 1. build: one device (slave 1, holding registers 0-13 as UINT16), copy it to slaves 2..N through DUP and a new UID
    await pg.evaluate(() => { document.querySelectorAll('.device-card').forEach(c => c.remove()); });
    await pg.evaluate(() => createNewDevice({ id: 1, name: 'Slave 1', mode: 'SINGLE', interval: 100, regs: [{ id: 1, name: 'R', func: 3, uid: 1, addr: 0, qty: 14, type: 'UINT16' }] }));
    for (let s = 2; s <= N; s++) {
      await pg.evaluate(s => { const c = document.querySelector('.device-card:last-child'); duplicateDevice(c.id.replace('dev-', '')); const n = document.querySelector('.device-card:last-child'); n.querySelectorAll('tbody tr').forEach(r => { const i = r.querySelectorAll('input'); i[2].value = s; i[2].dispatchEvent(new Event('input', { bubbles: true })); }); }, s);
    }
    const cards = await pg.$$eval('.device-card', c => c.length); say(cards == N, 'UI shows ' + N + ' devices (' + cards + ')');
    await pg.evaluate(() => { const p = document.getElementById('a_polling'); if (p) { p.value = 'YES'; p.dispatchEvent(new Event('change', { bubbles: true })); } const iv = document.getElementById('a_interval'); });
    const st = await save(); say(/Saved/i.test(st), 'Save button: "' + st + '"');
    const c1 = await cfg('app_config.html'), t = c1.ModbusPoll_Time; console.log('job text (' + t.length + ' chars): ' + t);
    const want = N > 1 ? new RegExp('^\\d+s? 1,3,0,14,5;(L0,\\d+;?){' + (N - 1) + '}$') : /./;
    say(want.test(t) && c1.modbuspoll_en == 'on', 'job text = unit 1 job + ' + (N - 1) + ' links, polling on');
    // 2. three more slaves than fit (IDs 12-14 would make the text 85 characters, the stock setting holds 80): the UI must refuse and the board keeps the old text
    for (let s = N + 1; s <= N + 3; s++)
      await pg.evaluate(s => { duplicateDevice(document.querySelector('.device-card:last-child').id.replace('dev-', '')); const n = document.querySelector('.device-card:last-child'); n.querySelectorAll('tbody tr').forEach(r => { const i = r.querySelectorAll('input'); i[2].value = s; i[2].dispatchEvent(new Event('input', { bubbles: true })); }); }, s);
    await pg.evaluate(() => { JOBTEXT_MAX = 80; });   // the page limit is 255 (the stock setting); 80 makes three more slaves too many
    const over = await save(); const t2 = (await cfg('app_config.html')).ModbusPoll_Time;
    say(/of 80 characters/i.test(over) && t2 == t, 'too many slaves refused: "' + over + '", board text unchanged');
    // 3. restart so the engine reads the new job list, then poll
    await open(); const before = simCount();
    say(await restart(), 'board restarted from the Reboot button');
    await sleep(20000);
    const after = simCount(); let polled = 0; for (let s = 1; s <= N; s++) if ((after[s] || 0) > (before[s] || 0)) polled++;
    say(polled == N, 'every simulated slave 1-' + N + ' was polled (' + polled + ' of ' + N + '): ' + JSON.stringify(after));
    for (let s = N + 1; s <= 14; s++) say(!((after[s] || 0) > (before[s] || 0)), 'slave ' + s + ' (not configured) is not polled');
    // 4. values: from /EN/vals.html and from the Live Values table
    const vals = (await raw('/EN/vals.html')).trim().split('\n').filter(l => l[0] == 'J').map(l => l.split(','));
    say(vals.length == N, 'vals.html lists ' + N + ' read jobs (' + vals.length + ')');
    let good = 0; for (const j of vals) { const s = +j[2], v = parseInt(j[5].slice(0, 4).replace(/(..)(..)/, '$2$1'), 16); if (j[4] == '1' && v == expect(s)) good++; else console.log('  slave', s, 'got', j.join(','), 'want', expect(s)); }
    say(good == N, 'vals.html values match the slaves (' + good + ' of ' + N + ')');
    await open(); await pg.evaluate(() => loadVals()); await sleep(5000);
    const shown = await pg.$$eval('.device-card tbody tr td:nth-last-child(2) input', i => i.map(x => x.value));
    say(shown.length == N && shown.every((v, i) => +v == expect(i + 1)), 'Live Values table shows the slave values: ' + shown.join(' '));
    say(errs.length == 0, 'no JavaScript errors' + (errs.length ? ': ' + errs[0] : ''));
  } catch (e) { say(false, 'test threw: ' + (e.message || e)); }
  finally {
    try {                                     // put the job list back, restart so the engine runs it
      await open(); await pg.evaluate(t => { }, 0);
      const r = await raw('/EN/do_cmd.html', 3000).catch(() => '');
    } catch (e) { }
    await br.close();
    const { execSync } = require('child_process');
    const ids = { modbuspoll_en: '0x123e0200', ModbusPoll_Time: '0x123f0200' };
    const body = 'CMD=' + encodeURIComponent(' Application Setting') + '&GO=app_config.html&SET0=' + parseInt(ids.modbuspoll_en) + '=' + encodeURIComponent(start.modbuspoll_en) + '&SET1=' + parseInt(ids.ModbusPoll_Time) + '=' + encodeURIComponent(start.ModbusPoll_Time);
    try { execSync(`curl -s -m 20 -o /dev/null -u admin:admin -d '${body}' http://${H}/EN/do_cmd.html`); } catch (e) { }
    const back = await cfg('app_config.html'); say(back.ModbusPoll_Time == start.ModbusPoll_Time && back.modbuspoll_en == start.modbuspoll_en, 'original job text and polling switch restored');
    console.log(fails.length ? 'FAILED: ' + fails.length : 'ALL PASSED'); process.exit(fails.length ? 1 : 0);
  }
})();
