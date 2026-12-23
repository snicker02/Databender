# Per-effect ⚄ dice in headless Chrome.
#   python3 test/dice_browser_test.py <app_dir> <testdata_dir> [shots_dir]
# SITE_DIR=<clone of snicker02.github.io> runs offline.
import sys, os, threading, http.server, functools, mimetypes
from playwright.sync_api import sync_playwright

APP, DATA = sys.argv[1], sys.argv[2]
SHOTS = sys.argv[3] if len(sys.argv) > 3 else None
SITE = os.environ.get('SITE_DIR')
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=APP))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/index.html'
passed = failed = 0
def ok(c, m):
    global passed, failed
    if c: passed += 1
    else: failed += 1; print('FAIL:', m)
def site(route):
    f = os.path.join(SITE, route.request.url.split('snicker02.github.io/', 1)[1].split('?')[0])
    route.fulfill(path=f, content_type=mimetypes.guess_type(f)[0] or 'text/plain') if os.path.isfile(f) else route.fulfill(status=404, body='')

def page(b, vp, touch=False):
    ctx = b.new_context(viewport=vp, has_touch=touch, is_mobile=touch)
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: errs.append('console: ' + m.text) if m.type == 'error' else None)
    if SITE:
        pg.route('https://snicker02.github.io/**', site)
        pg.route('**/gc.zgo.at/**', lambda r: r.fulfill(body='', content_type='application/javascript'))
    pg.goto(URL); pg.wait_for_load_state('networkidle'); pg.evaluate("__kit.setLevel('full')")
    return pg, errs

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg, errs = page(b, {'width': 1440, 'height': 900})
    S = lambda js: pg.evaluate(js)
    def idle(ms=250):
        pg.wait_for_timeout(ms); pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))"); pg.wait_for_timeout(60)
    def open_fx(fx):
        S(f"(() => {{ const p=document.querySelector('.fx[data-fx=\"{fx}\"]').closest('.sk-pal'); if (p && p.hidden) window.__kit.openSection(p.dataset.sec, false); }})()"); idle(150)
    dice = lambda fx, shift=False: S(f"document.querySelector('.fx[data-fx=\"{fx}\"] .fxdice').dispatchEvent(new MouseEvent('click', {{bubbles: true, shiftKey: {'true' if shift else 'false'}}}))")
    crc = lambda: S("(() => { const c=document.getElementById('cv'), d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let h=0; for (let i=0;i<d.length;i+=97) h=(h*31+d[i])|0; return h; })()")
    steps = lambda: S("window.__databender.steps.length")

    nfx = S("document.querySelectorAll('.fx').length")
    ok(nfx >= 84 and S("document.querySelectorAll('.fx .fxhead .fxdice').length") == nfx, f'every effect has a dice button ({nfx})')

    # before an image: only the controls roll
    open_fx('datamosh')
    before = S("(() => { const d=document.querySelector('.fx[data-fx=\"datamosh\"]'); return [...d.querySelectorAll('input[type=range]')].map(i=>i.value).join(); })()")
    dice('datamosh'); idle()
    after = S("(() => { const d=document.querySelector('.fx[data-fx=\"datamosh\"]'); return [...d.querySelectorAll('input[type=range]')].map(i=>i.value).join(); })()")
    ok(before != after, 'dice with no image randomizes the sliders')

    pg.set_input_files('#file', f'{DATA}/test.png'); pg.wait_for_selector('#meta:not([hidden])'); idle(400)
    h0 = crc()
    dice('datamosh'); idle(500)
    ok(steps() == 1 and S("window.__databender.edit") == 0, 'first roll applies a step and edits it')
    ok(crc() != h0, 'image changed')
    ok('editing step 1' in S("document.querySelector('.fx[data-fx=\"datamosh\"] .fxtag').textContent"), 'panel shows editing step 1')
    p1, s1, h1 = S("JSON.stringify(window.__databender.steps[0].p)"), S("window.__databender.steps[0].seed"), crc()

    rolls = set([p1])
    for _ in range(4):
        dice('datamosh'); idle(500); rolls.add(S("JSON.stringify(window.__databender.steps[0].p)"))
    ok(steps() == 1, 'further rolls reroll the same step (no stacking)')
    ok(len(rolls) >= 4, f'rolls differ ({len(rolls)} distinct of 5)')
    ok(S("window.__databender.steps[0].seed") != s1, 'reroll also changes the seed')
    ok(S("(() => { const S=window.__databender, st=S.steps[0]; return [...document.querySelectorAll('.fx[data-fx=\"datamosh\"] input[type=range]')].every(i => { const v=+i.value; return Object.values(st.p).some(x => Math.abs(x - v) < 1e-6); }); })()"), 'sliders show the rolled values')

    # undo steps back one roll at a time
    last = S("JSON.stringify(window.__databender.steps[0].p)")
    S("document.getElementById('btnUndo').click()"); idle(500)
    ok(steps() == 1 and S("JSON.stringify(window.__databender.steps[0].p)") != last, 'undo restores the previous roll')

    # dice on a different effect while editing datamosh → adds a new step
    open_fx('huerotate')
    dice('huerotate'); idle(500)
    ok(steps() == 2 and S("window.__databender.steps[1].fx") == 'huerotate' and S("window.__databender.edit") == 1, 'dice on another effect adds and edits its step')
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        open_fx('datamosh'); pg.screenshot(path=f'{SHOTS}/dice-desk.png')

    # shift-click: sliders only, no new step
    open_fx('pixelsort')
    n = steps(); dice('pixelsort', True); idle(300)
    ok(steps() == n, 'shift-click does not apply')
    ok('+ Apply' in S("document.getElementById('toast').textContent"), 'shift-click toast says to Apply')

    # dice on an effect with an Iris gradient keeps the chosen gradient fields intact
    iris_fx = S("(() => { const d=[...document.querySelectorAll('.fx')].find(f=>f.querySelector('.iris-row')); return d ? d.dataset.fx : null; })()")
    if iris_fx:
        open_fx(iris_fx); dice(iris_fx); idle(500)
        ok(S(f"window.__databender.steps[window.__databender.steps.length-1].fx") == iris_fx, f'dice works on an Iris effect ({iris_fx})')

    # JPEG container: pixel effects' dice are disabled
    S("(() => { const b=[...document.querySelectorAll('#fmtSeg button, .seg button')].find(x=>x.dataset.v==='jpeg' || /jpe?g/i.test(x.textContent)); b && b.click(); })()"); idle(600)
    if S("window.__databender.fmt") == 'jpeg':
        px_disabled = S("(() => [...document.querySelectorAll('.fx.na .fxdice')].every(b=>b.disabled) && document.querySelectorAll('.fx.na').length > 0)()")
        ok(px_disabled, 'all unavailable effects have disabled dice')
    ok(not errs, 'no console errors (desktop): ' + '; '.join(errs[:4]))

    # phones: dice is a comfortable touch target
    for vp in [{'width': 390, 'height': 844}, {'width': 844, 'height': 390}]:
        pg, errs = page(b, vp, True); S = lambda js: pg.evaluate(js)
        pg.set_input_files('#file', f'{DATA}/test.png'); pg.wait_for_selector('#meta:not([hidden])'); pg.wait_for_timeout(400)
        S("(() => { const t=[...document.querySelectorAll('button')].find(x=>x.offsetParent && /^mosh$/i.test(x.textContent.trim())); t && t.click(); })()"); pg.wait_for_timeout(400)
        sz = S("(() => { const b=document.querySelector('.fx[data-fx=\"datamosh\"] .fxdice'); const r=b.getBoundingClientRect(); return [r.width, r.height]; })()")
        ok(sz[1] >= 32 and sz[0] >= 32, f"dice touch size on {vp['width']}: {sz}")
        S("document.querySelector('.fx[data-fx=\"datamosh\"] .fxdice').click()"); pg.wait_for_timeout(600)
        ok(S("window.__databender.steps.length") == 1, f"dice applies on {vp['width']}")
        if SHOTS:
            S("(() => { const t=[...document.querySelectorAll('button')].find(x=>x.offsetParent && /^mosh$/i.test(x.textContent.trim())); t && t.click(); })()"); pg.wait_for_timeout(400)
            pg.screenshot(path=f"{SHOTS}/dice-{vp['width']}.png")
        ok(not errs, f"no console errors ({vp['width']}): " + '; '.join(errs[:4]))
    b.close()
print(f'{passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
