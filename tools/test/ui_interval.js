// Sweep of the MAIN polling interval (Pulling Interval field) in the real UI on the real board, with the simulated slaves (rtu_sim14.py running).
// For each value: set the field, Save, restart the board with the Reboot button, then count the requests the simulator receives for 20 s and compare
// with the expected rate. 3 slaves, one job each, SINGLE or BATCH as given. usage: node ui_interval.js [host] [SINGLE|BATCH] [list of ms]
const path = require('path'), http = require('http'), fs = require('fs'), { execSync } = require('child_process');
const jobsImg = require('./jobs_img.js');
const puppeteer = require(path.join(__dirname, '../build/ui/node_modules/puppeteer-core'));
const H = process.argv[2] || '192.168.2.100', MODE = process.argv[3] || 'SINGLE', LIST = (process.argv[4] || '1,10,20,50,100,250,500,1000').split(',').map(Number);
const SIMLOG = '/tmp/claude-1000/s/821311782409/scratchpad/rtu_sim14.log', AUTH = 'Basic ' + Buffer.from('admin:admin').toString('base64'), sleep = ms => new Promise(r => setTimeout(r, ms));
const raw = (p, to = 15000) => new Promise((res, rej) => { const q = http.get({ host: H, path: p, headers: { Authorization: AUTH }, timeout: to }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => res(b)); }); q.on('error', rej); q.on('timeout', () => { q.destroy(); rej(new Error('timeout')); }); });
const cfg = async page => { const o = {}; for (const m of (await raw('/EN/' + page)).matchAll(/addCfg\('(\w+)',(0x[0-9a-fA-F]+),'((?:[^'\\]|\\.)*)'\)/g)) o[m[1]] = m[3]; return o; };
const up = () => raw('/EN/sta_config.html', 4000).then(() => true, () => false);
async function waitUp(t = 150000) { const e = Date.now() + t; while (Date.now() < e) { if (await up()) return true; await sleep(2000); } return false; }
const total = () => { const l = fs.readFileSync(SIMLOG, 'utf8').trim().split('\n').filter(x => / requests /.test(x)).pop() || ''; return +(/requests (\d+)/.exec(l) || [0, 0])[1]; };
let br, pg;
async function open() {
  if (pg) await pg.close().catch(() => {});
  pg = await br.newPage(); await pg.setExtraHTTPHeaders({ Authorization: AUTH }); await pg.setViewport({ width: 1400, height: 1000 }); pg.on('dialog', d => d.accept());
  await pg.goto('http://' + H + '/', { waitUntil: 'load', timeout: 60000 }); await sleep(2500); await pg.evaluate(() => showSection('application')); await sleep(1500);
}
(async () => {
  br = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const start = await cfg('app_config.html'), startImg = await jobsImg.get(H); console.log('job image before: ' + jobsImg.describe(startImg)); console.log('mode ' + MODE + ' | ms | saved text | requests/s seen | expected/s | board');
  try {
    for (const ms of LIST) {
      await open();
      await pg.evaluate((m) => { document.querySelectorAll('.device-card').forEach(c => c.remove()); for (let s = 1; s <= 3; s++) createNewDevice({ id: s, name: 'S' + s, mode: m, interval: 1000, regs: [{ id: s, name: 'R', func: 3, uid: s, addr: 0, qty: 2, type: 'UINT32' }] }); }, MODE);
      await pg.evaluate(ms => { const i = document.getElementById('a_interval'); i.value = ms; i.dispatchEvent(new Event('input', { bubbles: true })); const p = document.getElementById('a_polling'); p.value = 'YES'; }, ms);
      await pg.$eval('[onclick="saveModbus()"]', e => e.click()); await sleep(5000);
      const t = jobsImg.describe(await jobsImg.get(H));
      await pg.evaluate(() => reboot()); await sleep(10000);
      const ok = await waitUp(150000); await sleep(25000);
      if (!ok) { console.log(ms + ' | BOARD DID NOT COME BACK'); break; }
      const a = total(); await sleep(20000); const b = total(), rate = (b - a) / 20;
      const eff = Math.max(ms, 10), exp = (MODE == 'SINGLE' ? 1000 / eff : 3 * 1000 / eff);       // SINGLE: one job per interval; BATCH: all jobs per interval
      const web = await up();
      console.log(ms + ' | ' + t + ' | ' + rate.toFixed(1) + ' | ' + exp.toFixed(1) + ' | web ' + (web ? 'up' : 'DOWN'));
    }
  } finally {
    await br.close();
    const body = 'CMD=' + encodeURIComponent(' Application Setting') + '&GO=app_config.html&SET0=306053632=' + encodeURIComponent(start.modbuspoll_en);
    try { execSync(`curl -s -m 20 -o /dev/null -u admin:admin -d '${body}' http://${H}/EN/do_cmd.html`); } catch (e) { }
    const okImg = startImg ? await jobsImg.put(H, startImg).catch(() => false) : null;
    const back = await cfg('app_config.html'); console.log('restored: ' + (okImg !== false && back.modbuspoll_en == start.modbuspoll_en) + (okImg === null ? ' (no job image before; the last test image stays)' : ''));
  }
})();
