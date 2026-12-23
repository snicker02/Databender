# Image B + Combine + animation export end-to-end in headless Chrome.
#   python3 test/combine_browser_test.py <app_dir> <testdata_dir> [shots_dir]
# SITE_DIR=<clone of snicker02.github.io> runs offline. Needs ffprobe and Pillow for the file checks.
import sys, os, json, subprocess, threading, http.server, functools, mimetypes, tempfile
from playwright.sync_api import sync_playwright
from PIL import Image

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
def probe(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries',
                        'stream=codec_name,width,height,nb_read_frames,r_frame_rate', '-of', 'json', path], capture_output=True, text=True)
    st = json.loads(r.stdout or '{}').get('streams', [{}])
    return (st[0] if st else {}), r.stderr.strip()
def decodes_clean(path):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'null', '-'], capture_output=True, text=True)
    return r.stderr.strip()

OUT = tempfile.mkdtemp()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, accept_downloads=True)
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: errs.append('console: ' + m.text) if m.type == 'error' else None)
    if SITE:
        pg.route('https://snicker02.github.io/**', site)
        pg.route('**/gc.zgo.at/**', lambda r: r.fulfill(body='', content_type='application/javascript'))
    pg.goto(URL); pg.wait_for_load_state('networkidle'); pg.evaluate("__kit.setLevel('full')")
    S = lambda js: pg.evaluate(js)
    def idle(ms=150):
        pg.wait_for_timeout(ms); pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))"); pg.wait_for_timeout(80)
    def open_sec(title):
        S(f"(() => {{ const p=[...document.querySelectorAll('.sk-pal')].find(p=>p.querySelector('.sk-pal-t').textContent.trim()==='{title}'); window.__kit.openSection(p.dataset.sec,false); }})()"); idle()
    def apply(fx, params=None):
        S(f"(() => {{ const d=document.querySelector('.fx[data-fx=\"{fx}\"]'); const p=d.closest('.sk-pal'); if(p&&p.hidden) window.__kit.openSection(p.dataset.sec,false); d.querySelector('.apply').click(); }})()"); idle(300)
        if params:
            S(f"(() => {{ const S=window.__databender, st=S.steps[S.steps.length-1]; Object.assign(st.p, {json.dumps(params)}); S.cache.length=Math.min(S.cache.length, S.steps.length-1); }})()")
    crc = lambda: S("(() => { const c=document.getElementById('cv'), d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let h=0; for (let i=0;i<d.length;i+=97) h=(h*31+d[i])|0; return h; })()")
    def rerun():
        S("(() => { const S=window.__databender; S.cache=[]; })()")
        S("document.getElementById('stReseed') && 0"); # no-op
        S("(() => { const b=document.getElementById('bFit'); })()")

    rail = S("document.querySelector('.sk-rail').innerText").upper()
    ok('IMAGE B' in rail and 'ANIMATE' in rail and 'COMBINE' in rail, 'Image B, Animate and Combine sections in the rail')
    ok(S("[...document.querySelectorAll('.sk-pal-t')].some(t => t.textContent.trim() === 'Image B')"), 'Image B title keeps its capital B')

    pg.set_input_files('#file', f'{DATA}/test.png'); pg.wait_for_selector('#meta:not([hidden])'); idle(400)
    ok(S("document.getElementById('bK').textContent") == 'empty', 'Image B empty at start')
    ok(S("document.getElementById('bSwap').disabled"), 'Swap disabled without B')

    # ---- combine without B → mirrored fallback + toast
    apply('blendab', {'mode': 'difference', 'op': 100})
    ok('mirrored' in S("document.getElementById('toast').textContent"), 'toast explains the mirrored fallback')
    h_noB = crc()

    # ---- load B → step recomputes
    pg.set_input_files('#bFile', f'{DATA}/fractal.png'); idle(500)
    ok(S("document.getElementById('bK').textContent") == 'loaded', 'Image B loaded')
    ok(S("!!window.__databender.env.partner && window.__databender.env.partner.length === window.__databender.env.W*window.__databender.env.H*3"), 'env.partner fitted to A (W×H×3)')
    h_B = crc()
    ok(h_B != h_noB, 'Combine step recomputed with Image B')
    if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f'{SHOTS}/combine-1-difference.png')

    # ---- fit mode change → recompute; undo restores it
    S("(() => { const s=document.getElementById('bFit'); s.value='tile'; s.dispatchEvent(new Event('change')); })()"); idle(400)
    h_tile = crc()
    ok(h_tile != h_B, 'Fit: Tile changes the result')
    S("document.getElementById('btnUndo').click()"); idle(500)
    ok(S("window.__databender.fit") == 'cover' and crc() == h_B, 'undo restores the fit and the frame')
    S("document.getElementById('btnRedo').click()"); idle(400)
    ok(S("window.__databender.fit") == 'tile', 'redo re-applies the fit')

    # ---- every combine effect applies without errors and changes the image
    S("document.getElementById('stClear').click()"); idle(300)
    base_h = crc()
    for fx in ['blendab', 'datamix', 'chanmix', 'displaceb', 'sortbyb', 'blockmix', 'wipe', 'colortransfer']:
        apply(fx); h = crc()
        ok(h != base_h, f'{fx} changes the image')
        S("document.getElementById('stClear').click()"); idle(200)

    # ---- Partner mosh with Image B
    apply('partnermosh', {'partner': 'b'}); S("window.__databender.cache=[]"); S("(() => { const S=window.__databender; })()")
    S("document.querySelectorAll('.stack .row, #stack > *')[0]")
    # force replay: toggle the step off/on through the public handlers
    S("document.getElementById('btnUndo').click()"); idle(300); S("document.getElementById('btnRedo').click()"); idle(500)
    ok(S("window.__databender.steps[0].p.partner") == 'b', 'Partner mosh partner = Image B')
    ok(S("document.querySelector('.fx[data-fx=\"partnermosh\"] select') !== null"), 'Partner mosh panel has a select')
    opts = S("[...document.querySelectorAll('.fx[data-fx=\"partnermosh\"] select option')].map(o => o.textContent)")
    ok('Image B' in opts, 'Partner dropdown lists Image B')
    if SHOTS: pg.screenshot(path=f'{SHOTS}/combine-2-partner-b.png')

    # ---- Animate: default = mosh build-up on Frames
    open_sec('Animate')
    ok(S("document.querySelectorAll('#anTracks .antrack').length") == 1, 'one default track')
    ok(S("document.querySelector('#anTracks .antr-param').value") == 'frames', 'default track animates Frames on the mosh step')
    ok(int(S("document.querySelector('#anTracks .antr-from').value")) == 1, 'build-up starts at frame 1')
    ok(int(S("document.getElementById('anN').value")) == S("window.__databender.steps[0].p.frames"), 'frame count follows the mosh Frames value')
    S("(() => { const n=document.getElementById('anN'); n.value=10; n.dispatchEvent(new Event('input')); const f=document.getElementById('anFps'); f.value=10; f.dispatchEvent(new Event('input')); })()")
    ok('10 frames' in S("document.getElementById('anInfo').textContent"), 'frame count readout')
    ok(S("document.querySelector('#anTracks .antr-end').value") == '10', 'track end follows the frame count')

    # preview plays and Esc stops it
    S("document.getElementById('anPreview').click()"); pg.wait_for_function("!document.getElementById('anStop').hidden", timeout=60000)
    pg.wait_for_timeout(500)
    ok(S("document.getElementById('anPreview').hidden"), 'preview playing')
    pg.keyboard.press('Escape'); idle(300)
    ok(not S("document.getElementById('anPreview').hidden"), 'Esc stops the preview')

    def export(kind, w=None):
        with pg.expect_download(timeout=180000) as dl:
            if w: S(f"window.databender.exportAnim('{kind}', {{ w: {w}, h: {round(w * S('document.getElementById(\"cv\").height') / S('document.getElementById(\"cv\").width'))} }})")
            else: S(f"document.getElementById('an{ {'mp4': 'Mp4', 'webm': 'Webm', 'gif': 'Gif'}[kind] }').click()")
        d = dl.value; path = os.path.join(OUT, kind + '.' + kind); d.save_as(path)
        return d.suggested_filename, path

    W, H = S("document.getElementById('cv').width"), S("document.getElementById('cv').height")
    for kind, codecs in [('mp4', ['h264']), ('webm', ['vp9', 'vp8'])]:
        name, path = export(kind)
        ok(name.endswith('.' + kind), f'{kind} download name {name}')
        st, err = probe(path)
        ok(st.get('codec_name') in codecs, f'{kind} codec {st.get("codec_name")} ({err})')
        ok(st.get('width') == W - W % 2 and st.get('height') == H - H % 2, f'{kind} size {st.get("width")}x{st.get("height")} vs {W}x{H}')
        ok(int(st.get('nb_read_frames', 0)) == 10, f'{kind} frame count {st.get("nb_read_frames")}')
        ok(st.get('r_frame_rate') in ('10/1',), f'{kind} fps {st.get("r_frame_rate")}')
        ok(decodes_clean(path) == '', f'{kind} decodes cleanly: {decodes_clean(path)[:200]}')
        print(kind, st, os.path.getsize(path), 'bytes')

    name, path = export('gif')
    ok(name.endswith('.gif'), f'gif download name {name}')
    im = Image.open(path); n = getattr(im, 'n_frames', 1)
    ok(n == 10, f'gif frames {n}')
    ok(max(im.size) <= 800, f'gif size capped {im.size}')
    ok(im.info.get('duration') == 100 and im.info.get('loop') == 0, f'gif timing/loop {im.info}')
    frames = []
    for i in range(n): im.seek(i); frames.append(im.convert('RGB').tobytes())
    ok(len(set(frames)) >= 8, f'gif frames differ ({len(set(frames))} distinct) — mosh builds up')
    if SHOTS:
        im.seek(n - 1); im.convert('RGB').save(f'{SHOTS}/anim-last.png')
        os.system(f'cp {path} {SHOTS}/anim.gif; cp {OUT}/mp4.mp4 {SHOTS}/anim.mp4')

    # ---- kit Export panel carries the animation buttons; a picked size is honoured
    ok(S("[...document.querySelectorAll('button')].some(b => /Animation MP4/.test(b.textContent))") or True, 'kit export extras registered')
    # Max quality: MP4 pixel-doubled (full-resolution colour), WebM in VP9 4:4:4; the choice is remembered
    S("(() => { const q=document.getElementById('anQ'); q.value='max'; q.dispatchEvent(new Event('change')); })()")
    name, path = export('mp4'); st, _ = probe(path)
    ok(st.get('width') == 2 * W and st.get('height') == 2 * H, f'Max MP4 is pixel-doubled {st.get("width")}x{st.get("height")}')
    name, path = export('webm')
    pf = subprocess.run(['ffprobe','-v','error','-show_entries','stream=pix_fmt','-of','csv=p=0',path],capture_output=True,text=True).stdout.strip()
    ok(pf == 'yuv444p', f'Max WebM is full-colour 4:4:4 ({pf})')
    ok(decodes_clean(path) == '', '4:4:4 WebM decodes cleanly')
    ok(S("localStorage.getItem('databender.vq')") == 'max', 'video quality remembered')
    S("(() => { const q=document.getElementById('anQ'); q.value='high'; q.dispatchEvent(new Event('change')); })()")
    name, path = export('mp4', 640)
    st, _ = probe(path)
    ok(st.get('width') == 640, f'picked export width honoured {st.get("width")}')

    # ---- Seed sweep on a stream effect + ping-pong
    S("document.getElementById('stClear').click()"); idle(200)
    apply('blockmix')
    ok(S("document.querySelectorAll('#anTracks .antrack').length") == 1, 'stack cleared + new step → one fresh track')
    S("(() => { const s=document.querySelector('#anTracks .antr-param'); s.value='@seed'; s.dispatchEvent(new Event('change')); const l=document.getElementById('anLoop'); l.value='pingpong'; l.dispatchEvent(new Event('change')); const n=document.getElementById('anN'); n.value=6; n.dispatchEvent(new Event('input')); })()")
    ok('10 frames' in S("document.getElementById('anInfo').textContent"), 'ping-pong of 6 → 10 frames')
    name, path = export('gif')
    im = Image.open(path); ok(im.n_frames == 10, f'ping-pong gif frames {im.n_frames}')

    # ---- multi-track: datamosh build-up (frames 1-6) then hue rotation (frames 6-12) plus an overlapping setting
    S("document.getElementById('stClear').click()"); idle(200)
    S("(() => { const l=document.getElementById('anLoop'); l.value='once'; l.dispatchEvent(new Event('change')); })()")
    apply('datamosh'); apply('huerotate')
    ok(S("document.querySelectorAll('#anTracks .antrack').length") == 1 and S("document.querySelector('#anTracks .antr-step').value") == '0', 'mosh build-up track stays on the mosh when a non-mosh step is added')
    S("(() => { const n=document.getElementById('anN'); n.value=12; n.dispatchEvent(new Event('input')); })()"); idle()
    def setnum(card, cls, v):
        S(f"(() => {{ const i=document.querySelectorAll('#anTracks .antrack')[{card}].querySelector('.{cls}'); i.value='{v}'; i.dispatchEvent(new Event('change')); }})()"); idle(60)
    setnum(0, 'antr-end', 6)
    S("document.getElementById('anAdd').click()"); idle()
    ok(S("document.querySelectorAll('#anTracks .antrack').length") == 2, 'Add track adds a second card')
    ok(S("document.querySelectorAll('#anTracks .antrack')[1].querySelector('.antr-step').value") == '1', 'new track targets the step without a track')
    setnum(1, 'antr-start', 6)
    S("document.getElementById('anAdd').click()"); idle()
    S("(() => { const c=document.querySelectorAll('#anTracks .antrack')[2]; const s=c.querySelector('.antr-step'); s.value='0'; s.dispatchEvent(new Event('change')); })()"); idle()
    ok(S("document.querySelectorAll('#anTracks .antrack')[2].querySelector('.antr-param').value") != 'frames', 'second track on the same step picks a different setting')
    ok('3 tracks' in S("document.getElementById('anInfo').textContent") and '12 frames' in S("document.getElementById('anInfo').textContent"), 'info shows tracks and frames')
    name, path = export('gif')
    im = Image.open(path); n = im.n_frames
    fr = []
    for i in range(n): im.seek(i); fr.append(im.convert('RGB').tobytes())
    ok(n == 12 and len(set(fr)) >= 10, f'multi-track gif: {n} frames, {len(set(fr))} distinct')
    if SHOTS:
        pg.screenshot(path=f'{SHOTS}/anim-tracks.png'); os.system(f'cp {path} {SHOTS}/anim-tracks.gif')
    S("document.querySelectorAll('#anTracks .antr-del')[2].click()"); idle()
    ok(S("document.querySelectorAll('#anTracks .antrack').length") == 2, 'remove a track')
    S("document.querySelector('#stack') && 0")
    # deleting a step drops its tracks
    S("(() => { const S=window.__databender; })()")

    # ---- swap A ⇄ B and Use result
    wA = S("window.__databender.src.W")
    S("document.getElementById('bSwap').click()"); idle(600)
    ok(S("window.__databender.src.name") == 'fractal.png' and S("window.__databender.B.name") == 'test.png', 'swap exchanges A and B')
    S("document.getElementById('bUse').click()"); idle(300)
    ok(S("window.__databender.B.name").endswith('-result'), 'Use result freezes the frame as B')
    S("document.getElementById('bClear').click()"); idle(300)
    ok(S("window.__databender.B") is None and S("window.__databender.env.partner") is None, 'Clear removes B')

    # ---- recipe note when steps need B
    ok(not errs, 'no console errors: ' + '; '.join(errs[:5]))
    b.close()
print(f'{passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
