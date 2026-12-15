"""Fake W610 web server for the USR page: python3 fake_w610.py [port]
GET / -> src/webui/index.html; GET app_config.html -> addCfg lines; POST do_cmd.html stores SET0/SET1 (ids as in set_jobs.py).
GET /state -> JSON of what was saved (for tests)."""
import sys, json, re, urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
ROOT = __file__.rsplit('/', 3)[0]
S = {'en': 'on', 'text': '200 1,3,0,2,5'}
class H(BaseHTTPRequestHandler):
    def send(s, body, ct='text/html', code=200):
        b = body.encode(); s.send_response(code); s.send_header('Content-Type', ct); s.send_header('Content-Length', str(len(b))); s.end_headers(); s.wfile.write(b)
    def do_GET(s):
        p = s.path.split('?')[0]
        if p in ('/', '/index.html', '/usr.html'): s.send(open(ROOT + '/src/webui/index.html').read())
        elif p == '/app_config.html':
            s.send("<script>addCfg('modbuspoll_en',0x123e0200,'%s');\naddCfg('ModbusPoll_Time',0x123f0200,'%s');</script>" % (S['en'], S['text']))
        elif p == '/state': s.send(json.dumps(S), 'application/json')
        else: s.send('not found', code=404)
    def do_POST(s):
        d = urllib.parse.parse_qs(s.rfile.read(int(s.headers['Content-Length'])).decode())
        for k in ('SET0', 'SET1'):
            i, v = d[k][0].split('=', 1)
            if i == str(0x123e0200): S['en'] = v
            elif i == str(0x123f0200):
                if len(v) > 80: return s.send('too long', code=400)
                S['text'] = v
        s.send('OK')
HTTPServer(('127.0.0.1', int(sys.argv[1]) if len(sys.argv) > 1 else 8099), H).serve_forever()
