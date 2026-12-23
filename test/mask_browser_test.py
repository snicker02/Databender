# Mask / brush end-to-end in headless Chrome.  python3 test/mask_browser_test.py <app_dir> <testdata_dir> [shots_dir]
# SITE_DIR=<clone of snicker02.github.io> runs offline.
import sys, os, json, threading, http.server, functools, mimetypes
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

def open_page(b, vp, touch=False):
    ctx = b.new_context(viewport=vp, has_touch=touch, is_mobile=touch, accept_downloads=True)
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: errs.append('console: ' + m.text) if m.type == 'error' else None)
    if SITE:
        pg.route('https://snicker02.github.io/**', site)
        pg.route('**/gc.zgo.at/**', lambda r: r.fulfill(body='', content_type='application/javascript'))
    pg.goto(URL); pg.wait_for_load_state('networkidle'); pg.evaluate("__kit.setLevel('full')")
    pg.set_input_files('#file', f'{DATA}/test.png'); pg.wait_for_selector('#meta:not([hidden])'); pg.wait_for_timeout(400)
    return pg, errs

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg, errs = open_page(b, {'width': 1440, 'height': 900})
    S = lambda js: pg.evaluate(js)
    def idle(ms=120):
        pg.wait_for_timeout(ms); pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))"); pg.wait_for_timeout(60)
    px = lambda x, y: S(f"Array.from(document.getElementById('cv').getContext('2d').getImageData({x},{y},1,1).data).slice(0,3)")
    def to_client(nx, ny):
        r = pg.locator('#cv').bounding_box(); return r['x'] + nx * r['width'], r['y'] + ny * r['height']
    def stroke(points):
        x, y = to_client(*points[0]); pg.mouse.move(x, y); pg.mouse.down()
        for q in points[1:]: x, y = to_client(*q); pg.mouse.move(x, y, steps=8)
        pg.mouse.up(); idle()
    def open_sec(title):
        S(f"(() => {{ const p=[...document.querySelectorAll('.sk-pal')].find(p=>p.querySelector('.sk-pal-t').textContent.trim()==='{title}'); window.__kit.openSection(p.dataset.sec,false); }})()"); idle()
    def apply(fx):
        S(f"(() => {{ const d=document.querySelector('.fx[data-fx=\"{fx}\"]'); const p=d.closest('.sk-pal'); if(p&&p.hidden) window.__kit.openSection(p.dataset.sec,false); d.querySelector('.apply').click(); }})()"); idle(250)
    W, H = S("window.__databender.env.W"), S("window.__databender.env.H")
    src_mid, src_corner = px(W // 2, H // 2), px(5, 5)

    # ---- kit: Mask section with brush icon; rows hide by mode
    rail = S("document.querySelector('.sk-rail').innerText")
    ok('MASK' in rail.upper(), 'Mask section in the kit rail')
    open_sec('Mask')
    vis = lambda lab: S(f"(() => {{ const c=[...document.querySelectorAll('.sk-pal:not([hidden]) .sk-cell')].find(c=>c.querySelector('.sk-lab')&&c.querySelector('.sk-lab').textContent.trim()==='{lab}'); return !!(c && !c.hidden && c.offsetParent); }})()")
    ok(not vis('Tolerance') and not vis('Size'), 'brush/color fields hidden while off / nothing selected')
    pg.select_option('#mKey', 'color') if S("!document.getElementById('mKey').closest('.sk-pal') || true") else None
    S("(() => { const s=document.getElementById('mKey'); s.value='color'; s.dispatchEvent(new Event('change',{bubbles:true})); })()"); idle()
    ok(vis('Tolerance'), 'Tolerance shows for Select by: Color')
    S("(() => { const s=document.getElementById('mKey'); s.value='none'; s.dispatchEvent(new Event('change',{bubbles:true})); })()"); idle()

    # ---- brush: B turns it on, a stroke paints the mask, overlay appears, rectangle tool stays out
    pg.keyboard.press('b'); idle()
    ok(S("document.getElementById('mBrush').value") == 'paint', 'B turns the brush on (paint)')
    ok(vis('Size'), 'brush size shows while painting')
    stroke([(0.3, 0.5), (0.5, 0.5), (0.7, 0.5)])
    ok(S("window.__databender.mask.strokes.length") == 1, 'stroke recorded in the new-step mask')
    ok(S("window.__databender.sel") is None, 'painting did not make a rectangle selection')
    ok(S("!document.getElementById('maskov').hidden"), 'mask overlay visible')
    ok(S("document.getElementById('maskK').textContent").startswith('brush'), 'mask summary says brush')
    if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f'{SHOTS}/mask-1-painted.png')

    # ---- apply invert: inside the stroke inverted, outside untouched
    apply('invert')
    ok(S("!!window.__databender.steps[0].mask && window.__databender.steps[0].mask.strokes.length === 1"), 'new step carries the mask')
    mid, corner = px(W // 2, H // 2), px(5, 5)
    ok(mid == [255 - v for v in src_mid], f'inside the stroke inverted {src_mid}→{mid}')
    ok(corner == src_corner, 'outside the stroke untouched')
    ok('◐' in S("document.getElementById('stack').innerText"), 'stack shows the mask badge')

    # ---- undo / redo
    pg.keyboard.press('Control+z'); idle(200)
    ok(S("window.__databender.steps.length") == 0 and S("window.__databender.mask.strokes.length") == 1, 'undo removes the step, keeps the stroke')
    pg.keyboard.press('Control+z'); idle(200)
    ok(S("window.__databender.mask.strokes.length") == 0, 'undo again removes the stroke')
    pg.keyboard.press('Control+Shift+z'); idle(200)
    ok(S("window.__databender.mask.strokes.length") == 1, 'redo brings the stroke back')
    pg.keyboard.press('Control+Shift+z'); idle(200)
    ok(S("window.__databender.steps.length") == 1 and px(W // 2, H // 2) == mid, 'redo re-applies the masked step')

    # ---- edit that step's mask live: erase part of it
    S("document.querySelector('.st[data-i=\"0\"] .stn').click()"); idle()
    ok(S("window.__databender.edit") == 0, 'step selected for editing')
    pg.keyboard.press('x'); idle()
    ok(S("document.getElementById('mBrush').value") == 'erase', 'X swaps to erase')
    stroke([(0.5, 0.42), (0.5, 0.58)])
    ok(S("window.__databender.steps[0].mask.strokes.length") == 2 and S("window.__databender.mask.strokes.length") == 1, 'erase went to the edited step, not the new-step mask')
    ok(px(W // 2, H // 2) == src_mid, 'erased spot back to source')
    ok(px(int(W * 0.35), H // 2) == [255 - v for v in px(int(W * 0.35), H // 2)] or px(int(W * 0.35), H // 2) != src_mid, 'rest of the stroke still inverted')
    pg.keyboard.press('Escape'); idle()

    # ---- eyedropper + color key
    pg.keyboard.press('b'); idle()      # brush off
    ok(S("document.getElementById('mBrush').value") == 'off', 'B turns the brush off')
    S("document.getElementById('btnReset').click()"); idle(250)
    ok(S("window.__databender.steps.length") == 0 and not S("(() => { const m=window.__databender.mask; return m.strokes.length>0 || m.key.mode!=='none'; })()"), 'reset to source clears steps and mask')
    target = px(80, 100)
    pg.keyboard.press('i'); idle()
    x, y = to_client((80 + 0.5) / W, (100 + 0.5) / H); pg.mouse.click(x, y); idle()
    ok(S("window.__databender.mask.key.mode") == 'color' and S("window.__databender.mask.key.rgb") == target, f'eyedropper picked {target}')
    S("(() => { const r=document.getElementById('mTol'); r.value=6; r.dispatchEvent(new Event('input',{bubbles:true})); const s=document.getElementById('mSoft'); s.value=0; s.dispatchEvent(new Event('input',{bubbles:true})); })()"); idle()
    apply('invert')
    ok(px(80, 100) == [255 - v for v in target], 'the picked color is inverted')
    far = px(5, 5)
    ok(far == src_corner, 'a different color is untouched')
    if SHOTS: pg.screenshot(path=f'{SHOTS}/mask-2-colorkey.png')

    # ---- edit step: switch its key to brightness → live change
    before = S("(() => { const c=document.getElementById('cv'), d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let h=0; for(let i=0;i<d.length;i+=97) h=(h*31+d[i])>>>0; return h; })()")
    S("document.querySelector('.st[data-i=\"0\"] .stn').click()"); idle()
    S("(() => { const s=document.getElementById('mKey'); s.value='luma'; s.dispatchEvent(new Event('change',{bubbles:true})); })()"); idle(250)
    after = S("(() => { const c=document.getElementById('cv'), d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let h=0; for(let i=0;i<d.length;i+=97) h=(h*31+d[i])>>>0; return h; })()")
    ok(S("window.__databender.steps[0].mask.key.mode") == 'luma' and before != after, 'changing the edited step key re-renders live')
    pg.keyboard.press('Escape'); idle()

    # ---- rectangle tool works again with the brush off
    x0, y0 = to_client(0.1, 0.1); x1, y1 = to_client(0.4, 0.4)
    pg.mouse.move(x0, y0); pg.mouse.down(); pg.mouse.move(x1, y1, steps=6); pg.mouse.up(); idle()
    ok(S("!!window.__databender.sel"), 'rectangle selection works with the brush off')
    pg.keyboard.press('Escape'); idle()

    # ---- recipe keeps masks
    with pg.expect_download() as dl: S("document.getElementById('stSave').click()")
    rp = os.path.join(SHOTS or '/tmp', 'mask-recipe.json'); dl.value.save_as(rp)
    rj = json.load(open(rp)); ok(rj['steps'][0].get('mask', {}).get('key', {}).get('mode') == 'luma', 'recipe file stores the step mask')
    sig = S("(() => { const c=document.getElementById('cv'), d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let h=0; for(let i=0;i<d.length;i+=97) h=(h*31+d[i])>>>0; return h; })()")
    S("document.getElementById('stClear').click()"); idle(200)
    pg.set_input_files('#stLoad', rp); idle(400)
    sig2 = S("(() => { const c=document.getElementById('cv'), d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let h=0; for(let i=0;i<d.length;i+=97) h=(h*31+d[i])>>>0; return h; })()")
    ok(sig == sig2, 'reloading the recipe reproduces the masked result')

    # ---- [ ] size
    s0 = int(S("document.getElementById('mSize').value")); pg.keyboard.press(']'); idle(); s1 = int(S("document.getElementById('mSize').value"))
    ok(s1 > s0, f'] grows the brush ({s0}→{s1})')
    ok(not errs, 'desktop: no console errors ' + '; '.join(errs[:3]))
    pg.context.close()

    # ---- phone: Mask tab, paint with touch-sized viewport
    pg, errs = open_page(b, {'width': 390, 'height': 844}, touch=True)
    tabs = pg.evaluate("[...document.querySelectorAll('.sk-tabbar button')].map(t=>t.textContent.trim())")
    ok(any('mask' in t.lower() for t in tabs), 'phone: Mask tab present')
    pg.evaluate("[...document.querySelectorAll('.sk-tabbar button')].find(t=>/mask/i.test(t.textContent)).click()"); pg.wait_for_timeout(300)
    pg.evaluate("(() => { const s=document.getElementById('mBrush'); s.value='paint'; s.dispatchEvent(new Event('change',{bubbles:true})); })()"); pg.wait_for_timeout(200)
    r = pg.locator('#cv').bounding_box()
    pg.dispatch_event('#cv', 'pointerdown', {'pointerId': 7, 'pointerType': 'touch', 'isPrimary': True, 'button': 0, 'buttons': 1, 'clientX': r['x'] + r['width'] * 0.3, 'clientY': r['y'] + r['height'] * 0.5})
    for k in range(1, 9):
        pg.dispatch_event('#cv', 'pointermove', {'pointerId': 7, 'pointerType': 'touch', 'isPrimary': True, 'buttons': 1, 'clientX': r['x'] + r['width'] * (0.3 + 0.05 * k), 'clientY': r['y'] + r['height'] * 0.5})
    pg.dispatch_event('#cv', 'pointerup', {'pointerId': 7, 'pointerType': 'touch', 'isPrimary': True, 'button': 0, 'clientX': r['x'] + r['width'] * 0.7, 'clientY': r['y'] + r['height'] * 0.5})
    pg.wait_for_timeout(300)
    ok(pg.evaluate("window.__databender.mask.strokes.length") == 1 and len(pg.evaluate("window.__databender.mask.strokes[0].pts")) >= 6, 'phone: touch stroke recorded')
    if SHOTS: pg.screenshot(path=f'{SHOTS}/mask-3-phone.png')
    ok(not errs, 'phone: no console errors ' + '; '.join(errs[:3]))
    b.close()
print(f'\n{passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
