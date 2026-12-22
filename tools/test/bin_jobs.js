// The page packer (packJobsBinary in src/webui/w610.js) against the Rebus packer: same bytes for the same jobs, and the unpacker returns the jobs.
// usage: node bin_jobs.js [rebus_config.json]   (needs python3; the Rebus tree for the reference packer)
const fs = require('fs'), path = require('path'), assert = require('assert'), { execFileSync } = require('child_process');
const src = fs.readFileSync(path.join(__dirname, '../../src/webui/w610.js'), 'utf8');
const grab = n => { const a = src.indexOf('function ' + n + '('); let d = 0, i = src.indexOf('{', a); for (let k = i; ; k++) { if (src[k] == '{') d++; if (src[k] == '}' && !--d) return src.slice(a, k + 1); } };
const { packJobsBinary, unpackJobsBinary } = new Function(grab('packJobsBinary') + grab('unpackJobsBinary') + 'return {packJobsBinary,unpackJobsBinary}')();
const rebus = '/home/thinkpad/proj/Intern/Production/Rebus_Converter/depends/';
const cfg = process.argv[2] || rebus + 'rebus_config_2026-09-21T04-31-52_building_j_e.json', jobs = JSON.parse(fs.readFileSync(cfg)).jobs;
const ref = execFileSync('python3', ['-c', `import json,sys\nsys.argv=['x']\nexec(open('${rebus}pack_cfg_binary.py').read().replace("if __name__","if False and __name__"))\nsys.stdout.buffer.write(pack_jobs(json.load(open('${cfg}'))['jobs']))`], { maxBuffer: 1 << 24 });
const mine = Buffer.from(packJobsBinary(jobs));
assert.strictEqual(mine.toString('hex'), ref.toString('hex'), 'same bytes as the Rebus packer');
const back = unpackJobsBinary(mine); assert(back && back.length == jobs.length);
assert.strictEqual(Buffer.from(packJobsBinary(back)).toString('hex'), ref.toString('hex'), 'unpack then pack gives the same bytes');
for (let c = 0; c < mine.length; c++) unpackJobsBinary(mine.subarray(0, c));   // a cut blob never throws
assert.strictEqual(unpackJobsBinary(mine.subarray(0, mine.length - 3)), null);
console.log('bin_jobs ok:', jobs.length, 'jobs,', mine.length, 'bytes, identical to the Rebus packer');
