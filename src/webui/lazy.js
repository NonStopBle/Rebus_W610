// Stubs the core page keeps for code that is loaded on first use (build/usr_ui2.js, flash page /EN/usr2.html: Node-RED decoder window, Discovery,
// Connection Monitor). The page holds gzip as base64; it is fetched as text and unpacked here, and the gzip CRC catches a segment the board's Wi-Fi
// driver damaged (see tools/build/ui/mkui.js), so a failed try is repeated (up to 6 times). The code redefines the stubs with the real functions and ends
// with _lzReady(). Until then a start waits in the queue and only runs if its section is still the one shown; a stop before the load has nothing to stop.
// The PC tests serve the code as it is (it does not start with the gzip magic H4sI), which is why _lzUnpack passes that on.
var _lz = 0, _lq = [];
function _lzUnpack(t) {
  t = t.trim();
  if (t.slice(0, 4) != 'H4sI') return Promise.resolve(t);
  var u = Uint8Array.from(atob(t), function (c) { return c.charCodeAt(0); });
  return new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
function _lzTry(k) {
  fetch('/EN/usr2.html', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.text(); }).then(_lzUnpack).then(function (c) { (0, eval)(c); })
    .catch(function () { if (k < 6) setTimeout(function () { _lzTry(k + 1); }, 300 * (k + 1)); else _lzFail(); });
}
function lazyLoad(cb) {
  if (_lz == 2) return cb();
  _lq.push(cb);
  if (_lz) return;
  _lz = 1;
  _lzTry(0);
}
function _lzReady() { _lz = 2; window._lzok = 1; _lq.splice(0).forEach(function (f) { f(); }); }
function _lzFail() { _lz = 0; _lq = []; }
function _discStart() { lazyLoad(function () { if (document.getElementById('discovery').classList.contains('active')) _discStart(); }); }
function _discStop() {}
function _cmStart() { lazyLoad(function () { if (document.getElementById('communication').classList.contains('active')) _cmStart(); }); }
function _cmStop() {}
function _cmRefresh() {}
function nrShow(w) { lazyLoad(function () { nrShow(w); }); }
