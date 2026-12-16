# Deploy-over-cache check: serves build A then build B (dirs under /tmp/cb) with GitHub Pages' max-age=600 and reloads,
# as a user does after an update. See README › Releasing. Needs the builds prepared as in the 3.8.1 PR.
#   python3 test/cache_upgrade_test.py
# Reproduce a deploy over a browser cache: serve build A with Pages' Cache-Control (max-age=600),
# visit, swap to build B on the same URL, visit again in the same browser, see what the page runs.
import os, threading, http.server, mimetypes, sys
from playwright.sync_api import sync_playwright
SITE='/home/claude/src/site'
state={'dir':None}
class H(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        path=path.split('?')[0].split('#')[0]
        if path.startswith('/__site/'): return os.path.join(SITE, path[len('/__site/'):])
        return os.path.join(state['dir'], path.lstrip('/'))
    def send_head(self):
        p=self.translate_path(self.path)
        if p.endswith('.html') and os.path.isfile(p):   # point the shared kit at the local site copy (no request routing: it disables the HTTP cache)
            body=open(p,encoding='utf8').read().replace('https://snicker02.github.io/','/__site/').replace('//gc.zgo.at/count.js','/__site/none.js').encode()
            self.send_response(200); self.send_header('Content-Type','text/html'); self.send_header('Content-Length',str(len(body))); self.end_headers()
            import io; return io.BytesIO(body)
        return super().send_head()
    def end_headers(self):
        self.send_header('Cache-Control','max-age=600'); super().end_headers()
    def log_message(self,*a): pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),H); threading.Thread(target=srv.serve_forever,daemon=True).start()
URL=f'http://127.0.0.1:{srv.server_address[1]}/index.html'
def site(route):
    f=os.path.join(SITE,route.request.url.split('snicker02.github.io/',1)[1].split('?')[0])
    route.fulfill(path=f,content_type=mimetypes.guess_type(f)[0] or 'text/plain') if os.path.isfile(f) else route.fulfill(status=404,body='')
def scenario(a, b, probe):
    with sync_playwright() as p:
        br=p.chromium.launch(executable_path='/usr/bin/google-chrome'); ctx=br.new_context(); pg=ctx.new_page(); errs=[]
        pg.on('pageerror',lambda e: errs.append(str(e)))
        state['dir']=f'/tmp/cb/{a}'; pg.goto(URL); pg.wait_for_load_state('networkidle'); pg.wait_for_timeout(300)
        state['dir']=f'/tmp/cb/{b}'; pg.reload(); pg.wait_for_load_state('networkidle'); pg.wait_for_timeout(300)
        hdr=pg.evaluate("(document.querySelector('.sk-ver, .sk-version') || {}).textContent || ''") or pg.evaluate("document.body.innerText.match(/v\\d+\\.\\d+\\.\\d+/)?.[0] || ''")
        res=pg.evaluate(probe); cached=pg.evaluate("performance.getEntriesByType('resource').filter(e=>/engine\\/mosh\\.js/.test(e.name)).map(e=>e.transferSize===0?'cache':'network').join()"); br.close()
        hdr += ' · mosh.js from ' + cached
        return hdr.strip(), res, errs
P_NEW="!!document.querySelector('.fx[data-fx=\"chromamosh\"]')"
P_382="[...document.querySelectorAll('.fxname')].some(n=>n.textContent==='Ghost mosh 382')"
for a,b,probe,want,label in [('v370','v380',P_NEW,False,'BUG REPRO  3.7.0 → 3.8.0 (old setup): new effects present?'),
                             ('v370','v381',P_NEW,True, 'FIX        3.7.0 → 3.8.1: new effects present?'),
                             ('v381','v382',P_382,True, 'FIX later  3.8.1 → 3.8.2: changed effect file picked up?')]:
    hdr,res,errs=scenario(a,b,probe)
    print(f'{label} {res}  (header {hdr})  {"OK" if res==want else "UNEXPECTED"}  errors: {errs[:2]}')
