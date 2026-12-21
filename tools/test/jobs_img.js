// Job image of the REAL board for the test scripts (the board keeps the jobs as the image of src/jobs.h at flash 0x1ff000, not as the text setting ModbusPoll_Time).
// get: GET /EN/jobs.html (the image, or the 4 bytes NONE); put: multipart post to /EN/do_cmd.html?CMD=JOBS_BIN (as the page does), then read back and compare.
const http = require('http'), fs = require('fs'), path = require('path');
const wsrc = fs.readFileSync(path.join(__dirname, '../../src/webui/w610.js'), 'utf8');
const grab = n => { const a = wsrc.indexOf('function ' + n + '('); let d = 0, i = wsrc.indexOf('{', a); for (let k = i; ; k++) { if (wsrc[k] == '{') d++; if (wsrc[k] == '}' && !--d) return wsrc.slice(a, k + 1); } };
const J = new Function('window', 'var JOBS_MAX=900,JIMG_MAX=4096;' + ['mbCrc', 'packJobsBinary', 'unpackJobsBinary', 'jimgBuild', 'jimgParse'].map(grab).join('\n') + 'return {jimgBuild,jimgParse}')({});
const AUTH = 'Basic ' + Buffer.from('admin:admin').toString('base64');
const req = (H, method, p, body, headers, to = 20000) => new Promise((res, rej) => {
  const q = http.request({ host: H.split(':')[0], port: +(H.split(':')[1] || 80), path: p, method, headers: Object.assign({ Authorization: AUTH }, headers || {}), timeout: to }, r => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => res(Buffer.concat(c))); });
  q.on('error', rej); q.on('timeout', () => q.destroy(new Error('timeout'))); q.end(body);
});
const parse = b => (b && b.length > 4 && J.jimgParse(new Uint8Array(b))) || null;
async function get(H) { const b = await req(H, 'GET', '/EN/jobs.html'); return parse(b) ? b : null; }       // null = no jobs saved ("NONE") or not an image
async function put(H, img) {                                                                                   // true when the image reads back byte for byte
  const bd = '----jobsimg' + Date.now(), e = s => Buffer.from(s);
  const body = Buffer.concat([e('--' + bd + '\r\nContent-Disposition: form-data; name="jobs"; filename="jobs.bin"\r\nContent-Type: application/octet-stream\r\n\r\n'), img, e('\r\n--' + bd + '--\r\n')]);
  await req(H, 'POST', '/EN/do_cmd.html?CMD=JOBS_BIN&GO=app_config.html', body, { 'Content-Type': 'multipart/form-data; boundary=' + bd, 'Content-Length': body.length });
  const back = await get(H); return !!back && back.equals(img);
}
async function putRetry(H, img, tries = 12) {                                                                // the board restarts after a settings save: wait for it and try again
  for (let i = 0; i < tries; i++) { if (await put(H, img).catch(() => false)) return true; await new Promise(r => setTimeout(r, 10000)); }
  return false;
}
const describe = b => { const p = parse(b); return p ? b.length + ' bytes, ' + p.jobs.length + ' jobs (' + p.jobs.filter(j => j.src != null).length + ' links), ' + p.ms + ' ms' + (p.single ? ' single' : '') : 'no jobs'; };
module.exports = { get, put, putRetry, parse, describe, J };
