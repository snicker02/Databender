# Layout test: open every kit palette (desktop) and every tab (phones) and report any control
# whose content is cut off. python3 test/overflow_test.py <app_dir> [shots_dir]
# Set SITE_DIR=<clone of snicker02.github.io> to run offline (serves the kit from disk).
import sys, os, threading, http.server, functools, mimetypes
from playwright.sync_api import sync_playwright

APP = sys.argv[1]
SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
SITE = os.environ.get('SITE_DIR')
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
h = functools.partial(Quiet, directory=APP)
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), h); threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/index.html'

def site(route):
    path = route.request.url.split('snicker02.github.io/', 1)[1].split('?')[0] or 'index.html'
    f = os.path.join(SITE, path)
    route.fulfill(path=f, content_type=mimetypes.guess_type(f)[0] or 'application/octet-stream') if os.path.isfile(f) else route.fulfill(status=404, body='')

# Everything inside a palette/tab that must not cut its content: our segment rows and their buttons,
# effect cards, hints, card titles, and the kit's own label/value cells.
CHECK = r"""root => {
  const out = [], seen = new Set();
  const name = e => { const fx = e.closest('.fx'); return (fx ? fx.dataset.fx + ' ' : '') + (e.className || e.tagName).toString().split(' ')[0] + ' "' + e.textContent.trim().replace(/\s+/g, ' ').slice(0, 40) + '"'; };
  root.querySelectorAll('.seg, .seg button, .fx, .fx .hint, .fxhead, .fxname, .sk-lab, .sk-val, .apply, select').forEach(e => {
    if (!e.offsetParent) return;
    const cs = getComputedStyle(e);
    const w = e.scrollWidth > e.clientWidth + 1, h = e.scrollHeight > e.clientHeight + 1 && cs.overflowY !== 'visible' && cs.overflowY !== 'auto' && cs.overflowY !== 'scroll';
    // children escaping the element's box sideways (flex rows that refuse to shrink)
    const r = e.getBoundingClientRect(); let esc = false;
    for (const k of e.children) { const q = k.getBoundingClientRect(); if (q.width && (q.right > r.right + 1 || q.left < r.left - 1)) esc = true; }
    if ((w && cs.overflowX !== 'visible') || h || esc) { const n = name(e); if (!seen.has(n)) { seen.add(n); out.push(n + (w ? ' [w ' + e.scrollWidth + '>' + e.clientWidth + ']' : '') + (h ? ' [h]' : '') + (esc ? ' [child escapes]' : '')); } }
  });
  return out;
}"""

problems = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    for vp, touch in (({'width': 1440, 'height': 900}, False), ({'width': 1280, 'height': 800}, False), ({'width': 390, 'height': 844}, True), ({'width': 844, 'height': 390}, True)):
        ctx = b.new_context(viewport=vp, has_touch=touch, is_mobile=touch); pg = ctx.new_page()
        if SITE:
            pg.route('https://snicker02.github.io/**', site)
            pg.route('**/gc.zgo.at/**', lambda r: r.fulfill(body='', content_type='application/javascript'))
        pg.goto(URL); pg.wait_for_load_state('networkidle'); pg.evaluate("__kit.setLevel('full')")
        tag = f'{vp["width"]}x{vp["height"]}'
        if not touch:
            secs = pg.evaluate("[...document.querySelectorAll('.sk-pal')].map(p=>p.dataset.sec)")
            for s in secs:
                pg.evaluate("s => window.__kit.openSection(s, false)", s); pg.wait_for_timeout(350)
                title = pg.evaluate("s => document.querySelector('.sk-pal[data-sec=\"'+s+'\"] .sk-pal-t').textContent.trim()", s)
                for prob in pg.evaluate("s => (" + CHECK + ")(document.querySelector('.sk-pal[data-sec=\"'+s+'\"]'))", s):
                    problems.append(f'{tag} · {title} · {prob}')
                if SHOTS and title in ('Art · form', 'Codec', 'Signal', 'File mangling'):
                    os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f'{SHOTS}/{tag}-{title.split()[0].lower()}.png')
        else:
            n = pg.evaluate("document.querySelectorAll('.sk-tabbar button').length")
            for i in range(n):
                pg.evaluate("i => document.querySelectorAll('.sk-tabbar button')[i].click()", i); pg.wait_for_timeout(250)
                title = pg.evaluate("i => document.querySelectorAll('.sk-tabbar button')[i].textContent.trim()", i)
                for prob in pg.evaluate("() => (" + CHECK + ")(document.querySelector('.sk-panel') || document.body)"):
                    problems.append(f'{tag} · {title} · {prob}')
        ctx.close()
    b.close()
for x in problems: print('CUT', x)
print(f'\n{len(problems)} cut-off elements')
sys.exit(1 if problems else 0)
