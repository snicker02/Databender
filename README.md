# DATABENDER

Databends images by corrupting their raw bytes — as a real 24-bit BMP or as a real JPEG scan — with a non-destructive effect stack, recipes, and a 3D-terrain view for glitch art.

No dependencies, no build step. WebGL1 for the terrain view.

## Run

ES modules need to be served over http (opening `index.html` straight from disk won't load them):

```
python3 -m http.server 8000      # then open http://localhost:8000
```

GitHub Pages serves it as-is.

## Simple, My setup, Full

Three buttons in the top bar set how much you see. They only show and hide things: your picture never changes.

- **Simple** (opens first) — **Photo**, **Looks**, **More like this**, **Evolve**, **Surprise me**, **Apply** (the picture becomes your photo; Photo → Original photo goes back) and **Before** (hold it to see your photo without the effects) under the picture; Save, Undo / Redo, Theme, Shelf, Fullscreen and Help above it.
- **My setup** — starts as a copy of Simple. Tick what else you want: single effects, the list of steps, the mask, animation, the hex view…
- **Full** — everything.

**Looks** are ready-made stacks of effects, shown as pictures. With your own photo loaded, every picture is redrawn from it. A look is ordinary steps, so in Full you can take it apart. Sizes in pixels are scaled to your photo, so a look comes out alike on small and large ones. **More like this** shows eight changed copies to pick from, again and again; in Full it is the **Mutation grid** (Stack section) with a size and a strength.

## What it does

- **Two containers.**
  - **BMP**: raw pixels. Every effect is available.
  - **JPEG**: the compressed entropy-coded scan. The header and Huffman/quant tables are protected, and a *marker-safe decode* neutralizes stray `FF` bytes so the scan keeps decoding. Load a `.jpg` and its original bytes are used directly; progressive JPEGs are re-encoded as baseline.
- **Non-destructive stack.** Every Apply adds a step with its own params and seed.
  - Click a step to edit it live; the controls drive that step and it replays from there (cached).
  - Steps can be toggled, reordered, reseeded or deleted.
  - Undo/redo covers stack edits, decode view, container switches, bakes and image loads. **Reset to source** clears the stack, selection and decode view in one (undoable) click.
- **Recipes.** Save the stack as JSON and load it onto any other image, with the same seeds and the same result. "Keep stack when loading" re-applies the current stack to each new image you drop.
- **Masks — paint or select where effects apply.** The **Mask** section shapes every new step:
  - **Brush**: paint or erase (size, hardness). Strokes are stored resolution-independent, so recipes carry them.
  - **Select by**: color (with **⌖ Pick color from image**), brightness, hue, saturation or edges — each with a range/tolerance and softness. Combine with the brush as *both* (brush × select) or *either*.
  - **Feather** and **invert**; the **rubylith** overlay shows the areas effects won't touch in red.
  - Masks are soft: effects blend in by the mask's weight, so feathered edges fade smoothly. Length-changing effects (echo, find/replace…) use the mask's row band.
  - Each step keeps its own mask. Click a step in **Stack** and the Mask panel edits *that* step — painting, erasing or changing the color key re-renders it live.
  - Keys: **B** brush on/off · **X** paint ⇄ erase · **[ ]** size · **I** pick a color · **Esc** cancel picking.
  - In JPEG mode only the brush applies (as rows of the scan); color/brightness keys need the BMP container.
  - The rectangle **selection** still works with the brush off: drag on the image to limit new steps (or the step you're editing) to a rectangle; it intersects with the mask.
- **Image B — a second picture.** The **Image B** section loads a second image (file, drop on its thumbnail, the shared shelf, or **Use result** to freeze the current frame). **Swap A ⇄ B** exchanges them; **Fit to A** chooses cover (crop), stretch, contain (black bars) or tile. Changing B re-renders only the steps that read it, and undo covers it. Image B isn't stored in recipes; without one, Combine effects use a mirrored copy of A.
- **Animate — export MP4, WebM or GIF.** Build a list of **tracks**; each sweeps one setting (or the seed) of one step from a value to a value over its own frame range, with its own easing (linear, in-out, in, out), holding its first value before and its last value after. Overlap tracks to animate several effects — or several settings of one effect — at once, or chain them so one runs after another (mosh build-up, then a hue spin, then a glitch wipe to Image B). Global frame count, FPS and playback (once, ping-pong, once + hold). The first track defaults to the frame-by-frame mosh build-up. ▶ Preview plays it in the view (Esc stops). Exports are frame-exact: WebCodecs H.264 / VP9 muxed in-app into real .mp4 / .webm files (MediaRecorder fallback). **Video quality**: Standard (small files), High (default; WebM in full-colour VP9 4:4:4) or Max (MP4 pixel-doubled so H.264's half-resolution colour lands on the image's own pixels; WebM 4:4:4 at a higher quality). VP9 uses constant-quality mode where the browser supports it. Full-colour WebM plays in Chrome, Firefox and VLC, but not in Safari / QuickTime — use MP4 there, and a built-in GIF encoder (median-cut palette per frame, loops). Also in the top-bar Export panel at any picked size.
- **⚄ Dice on every effect.** Rolls random settings for that effect and applies it, then keeps editing that step, so each further click rerolls the same step (settings and seed) instead of stacking new ones. Each roll is one undo. Dice on a different effect adds that effect. Shift-click only sets the sliders without applying. Iris gradients and text fields keep what you chose.
- **112 effects in 19 groups**:
  - Bytes: noise, bit rotate, XOR, invert, bit crush, byte add, dither, emboss, sine bands
  - Displace: **path scramble** (runs of a Hilbert / Z-order / spiral / zigzag / snake path shifted, reversed, sorted, smeared or swapped — recursive mazes and rings), shift, sort, reverse, wave, smear, interlace, ghost
  - Channels: corrupt, RGB split, swap, hue
  - Pixel sort
  - Codec: **wavelet glitch** (JPEG 2000-style: Haar or 5/3 wavelet bands crushed, dropped, shifted, swapped H↔V or hit by bit errors), JPEG crush (real 8×8 DCT, IJG quant tables, corrupted coefficients, DC drift, 4:2:0 chroma), chroma bleed, packet loss (smear / green / gray / shift fills), Bayer error (wrong-pattern demosaic), palette glitch (k-means indexed color with LZW-style index shifts)
  - Mosh: **datamosh** (macroblocks reuse their motion vectors over stale frames; vectors coherent, chaotic, brightness bloom, along edges, radial/spiral, directional, gravity (bright blocks fall), shear (rows slide), camera zoom, camera spin or ripple, rotated by Angle; I-frame refresh, residual ghosting, trail (translucent smear), blocky or smooth motion field), **partner mosh** (transition mosh: a partner image — the unglitched original, Image B, or a mirrored / flipped / rotated copy — drives the motion and leaks its detail in, so its shapes surface out of the current pixels), **slice mosh** (broken-decoder concealment: runs of lost macroblocks drag with stale motion, optionally to the end of the row or frame), **flow melt** (per-pixel datamosh along curl-noise, edge, bloom, vortex or wind fields; sharp or soft sampling), **block trails** (a block stamped along a straight or curved path — the frozen-desktop window drag), **chroma mosh** (only the colour planes move while brightness stays sharp — or Image B's colour moshed onto this image's detail; colour that can't exist at a pixel's brightness is scaled back, never clipped, so luma is kept exactly), **ghost mosh** (B-frames: each frame averages a forward and a backward prediction, so shapes split into mirrored translucent ghosts), **quadtree mosh** (variable block sizes like H.264 / HEVC partitions: flat areas slide as big slabs, detail jitters in small blocks; optional partition grid), **field mosh** (the two interlaced fields — every other line, or bands of up to 8 lines — moshed separately so they tear into combing; field 2 moves opposite, stays still or gets its own vectors)
  - Combine (two images, A + Image B): **blend** (14 modes incl. difference, exclusion, wrap-around add/sub, XOR, hue/color/luminosity), **data mix** (interleave raw byte chunks, XOR / add bytes, A's high bits + B's low bits, shifted streams), **channel mix** (each output channel from any channel or luma of A or B), **displace by B** (B's brightness or a channel pushes A's pixels; horizontal, vertical, both or polar), **sort A into B** (A's pixels sorted along B's brightness order), **block mix** (random, checker, rows, columns or diagonal blocks with jitter), **glitch wipe** (angled, jagged, banded transition), **color transfer** (A recolored with B's palette by rank, histogram or mean/spread)
  - Signal: **spectrum glitch** (2D FFT: phase scramble, spectrum shift, notch, posterized magnitude, or Image B's phase on A's magnitudes), **NTSC composite** (real composite encode/decode: cross-colour rainbows, dot crawl, notch / comb / raw decoders, chroma smear, hue error, ghosting), VHS (chroma delay, wobble, tracking band, dropouts, head-switch skew), glitch bands (torn bands with RGB split and color hits), pixel stretch (full-frame or slits, 4 directions), bit-plane shift (shift / XOR / drop / flip one bit), slant tear (wrong-stride bands that wrap into neighboring rows)
  - Sensor: **rolling shutter** (skew, jello wobble, vertical stretch, partial flash band), **CCD smear** (highlights streak down their whole column or row, with blooming; white, magenta or source colour), **sensor noise** (shadow-heavy ISO grain, chroma noise, fixed-pattern column/row banding, hot / dead / stuck pixels), **lens aberration** (lateral chromatic aberration, purple fringing on bright edges, barrel / pincushion distortion, vignette)
  - Analog: **film damage** (wandering scratches, dust, hairs, grain, a burn hole, faded print), **light leak** (screen-blended glows from the frame edges; warm, red, rainbow or cool), **photocopy** (copy-of-a-copy generations: blur, toner curve, speckle, drift, drum streaks; black, blue or sepia toner), **riso misprint** (spot-colour separation into 1–3 inks, grainy coverage, each pass off register, on cream / white / kraft / pink paper), **fax** (fax-resolution threshold or dither, with dropped, repeated, shifted and garbage scan lines)
  - Feedback: **video feedback** (camera-at-its-monitor loop: zoom, rotate, shift, mix / lighten / screen / difference, per-pass hue drift, bright or dark luma key, black / mirror / wrap edges), **Droste** (picture inside itself: nested frames that can turn, or the seamless Escher log-spiral)
  - Screen: **CRT display** (curved tube, beam-width scanlines, aperture grille / slot mask / dot triads, phosphor glow, rounded corners, bezel), **CRT convergence** (R/G/B beams misconverging toward the edges, R/B shift, rainbow purity patches, degauss wobble, a magnet on the glass), **screen photo** (photographing a monitor: subpixel moiré, keystone, angle, soft focus, glare, refresh band), **LCD subpixels** (RGB / BGR stripe, PenTile, delta, screen-door gaps), **panel faults** (dead, stuck and clustered pixels, row/column driver lines, failed column-driver bands, sync tearing), **cracked screen** (straight-run branching glass cracks, shifted shards, ink bleed with a liquid-crystal rainbow rim, broken driver lines), **backlight** (edge bleed, IPS glow, mura, TN viewing angle, dead dimming zone), **burn-in** (ghost of a status bar / taskbar / logo, of Image B, or an older frame; OLED, grey or plasma wear)
  - Art · colour: gradient map (12 palettes, cycles/phase for psychedelic banding), duotone, solar curves (folded cosine tone curves, chrome/liquid metal)
  - Art · form: kaleidoscope/mirror, twirl, radial chroma (zoom/spin), self-displace, pixel drip, crystallize/shatter (Voronoi, stained-glass grout), quadtree mosaic, halftone (ink/light/colour), CRT scanlines, neon edges (source/white/rainbow-by-direction), topographic contours, bloom
  - Find/replace
  - File mangling (also on JPEG scans, except raw misread): **raw misread** (pixels read back as RGB565, RGBA, YUV 4:2:2, 8- or 4-bit grey, in linear, 8×8-tile or GPU-swizzle layout, with wrong row width and byte offset), WordPad effect (LF→CRLF, CR→CRLF, BEL→space), text re-encode (Latin-1→UTF-8, bad UTF-8→U+FFFD, 7-bit strip), endian swap (16/32/64-bit), deinterleave / interleave planes, burst errors (Gilbert–Elliott channel)
  - Structural: echo, move, carve, row jitter, stutter, slice/block shuffle
  - Manual chunk: move/echo/carve/rotate/reverse
  - Audio, Audacity-style on u8 or s16 samples: echo, reverb, amplify/distort (clip/wrap/fold), low-pass, high-pass, tremolo, decimate
- **Decode as** (BMP, view only): reinterpret width (±64 px), pixel format (BGR24/RGB24/BGRA32/Gray8/RGB565), row padding, byte nudge, bottom-up, and height-fills-bytes for raw-import shears. **Bake** freezes the current view into a new source; **Original photo** goes back to the picture you loaded, however many times you baked.
- **Iris gradients.** *Gradient map* can use any gradient from the shared [Iris](https://snicker02.github.io/Iris/) library (your saved gradients plus 6,000+ community gradients): **Iris…** picks one, **🎲 Iris** rolls one. The gradient is stored in the step, so recipes carry it to other images and other machines.
- **Variations.** A 3×3 grid of alternatives: *extend current* (adds 1–2 random steps), *reseed stack* (same steps, new seeds) or *fresh stack*. Click a tile to adopt it.
- **Looks and Mutation grid** (Stack section, and Presets in the top bar): see above.
- **Hex view.** Shows the result bytes; hand edits become steps.
- **3D terrain** of the result, plus Save PNG / Save .bmp / Save .jpg.

Keys: `R` random · `V` variations · hold `\` for source · `Ctrl+Z` / `Ctrl+Shift+Z` undo/redo · `Esc` clear selection or stop editing.

## Shared image shelf

The **⇄ Shelf** button opens the image shelf shared by all apps on [snicker02.github.io](https://snicker02.github.io/#shelf). It stores images in this browser only (IndexedDB), and every app on the site can read the same shelf.

- **Save current** puts the current result on the shelf.
- **Send to ↗** opens another app in a new tab with the image already loaded.
- **Load here** loads a shelf image into this app. To add images to the shelf, use Add files, Paste, or drop them on the panel.
- Opening the app with `?shelf=<id>` loads that shelf image on start. Send to uses this.

The shelf code lives in [`snicker02.github.io/shared/bridge.js`](https://github.com/snicker02/snicker02.github.io/blob/main/shared/bridge.js). If it can't load (for example when you're offline), the app works as before and the button is hidden.

## Layout

```
index.html  styles.css  main.js        app shell + wiring (⇄ Shelf hooks at the end of main.js)
kit/        Databender's own copy of snicker-kit, with the Simple / My setup / Full setups
css/        simple.css                 the controls on the picture
thumbs/     the gallery's pictures     python3 tools/thumbs.py   (after adding a look)
engine/     util.js  bmp.js  jpeg.js   byte helpers, BMP codec + decode-as, JPEG scan/marker safety
            effects.js  audio.js  art.js  glitch.js  mosh.js  combine.js  effect registry (param schemas drive UI, random, recipes)
            screen.js  physical.js  glitch2.js  anim.js  gif.js  mux.js             animation tracks, GIF encoder (median cut + LZW), MP4 / WebM muxers for WebCodecs output
            looks.js  evolve.js  sample.js  worker.js          the looks, changed copies of a stack, the built-in picture, stacks run beside the page
            pipeline.js  mask.js       regions, mask/selection compositing, cached replay, recipes
ui/         panel.js  stack.js  hex.js  selection.js  mask.js  variations.js  terrain.js  imageb.js  animate.js  record.js
            simple.js  onpicture.js  render.js  kit-glue.js   Simple's buttons, gallery and grid; the workers; sections and setups
test/       engine.test.mjs            node test/engine.test.mjs
            browser_test.py            Playwright end-to-end (needs Chrome)
            overflow_test.py           Playwright layout check: nothing cut off in any palette or tab
            mask_browser_test.py       Playwright: brush, eyedropper, masked steps, undo, recipes, phone
            combine_browser_test.py    Playwright: Image B, Combine, animation export checked with ffprobe + Pillow
            dice_browser_test.py       Playwright: per-effect dice, rerolls, undo, shift-click, JPEG, phones
```

Adding an effect means appending one object to `engine/effects.js`. Its controls, stack summary, random ranges and recipe support come from that object automatically.

## Releasing

`node tools/set-version.mjs X.Y.Z` sets the version in `main.js`, the kit header and `index.html`, and stamps every relative module import with `?v=X.Y.Z`. Without the stamp, browsers may combine a new `main.js` with cached older modules for up to 10 minutes after a deploy. `node test/engine.test.mjs` fails if any import is missing the stamp.

## Changelog

- **3.13.0** — New **Apply** button: the picture you made becomes your photo, so you can put another look on top of it. **Original photo** (under Photo) goes back to the one you started from, however many times you applied. The button you hold to see your photo without the effects is now called **Before**.
- **3.12.0** — **Simple, My setup and Full**: a plain view with a handful of buttons, one you put together yourself, and everything. New: 37 ready-made **Looks** shown as pictures of your own photo, **More like this**, **Evolve**, **Surprise me** and a built-in sample picture.
- **v3.11.0**
  - New **Screen** group (8 effects): CRT display, CRT convergence, Screen photo (moiré), LCD subpixels, Panel faults, Cracked screen, Backlight, Burn-in. Absorbs the panel-failure ideas from the unreleased Broken LCD Studio.
  - Test: effect ids must be unique.
- **v3.10.0**
  - Three new groups for the physical side of glitching (11 effects). **Sensor**: Rolling shutter, CCD smear, Sensor noise, Lens aberration. **Analog**: Film damage, Light leak, Photocopy, Riso misprint, Fax. **Feedback**: Video feedback, Droste (frame or seamless Escher spiral).
- **v3.9.0**
  - Five new effects that break the image in new places: **Path scramble** (Displace: glitches along Hilbert / Z-order / spiral / zigzag paths), **Raw misread** (File mangling: wrong pixel format or GPU memory layout), **Spectrum glitch** (Signal: the FFT spectrum, incl. Image B's phase), **Wavelet glitch** (Codec: JPEG 2000-style multi-scale), **NTSC composite** (Signal: real composite-video cross-colour and dot crawl).
- **v3.8.1**
  - Fix: after an update, browsers could run the new `main.js` with cached older effect files for up to 10 minutes (GitHub Pages' cache time), so new effects didn't show. Every module import is now versioned (`?v=`), so an update loads all-new files together. Release step: `node tools/set-version.mjs X.Y.Z` sets the version everywhere.
- **v3.8.0**
  - Four new **Mosh** effects: **Chroma mosh** (colour slides off sharp brightness; can take Image B's colour), **Ghost mosh** (B-frame forward/backward ghosts), **Quadtree mosh** (variable block-size partitions, with an optional grid), **Field mosh** (interlaced fields torn apart).
  - **Datamosh** gets three camera-style vector modes: Camera zoom, Camera spin, Ripple. Old recipes render exactly as before.
- **v3.7.0**
  - ⚄ dice button on every effect: random settings, applied as a step you can keep rerolling (Shift-click: sliders only).
- **v3.6.1**
  - Video export quality: the old fixed bitrate (about 0.25 bits per pixel per frame) smeared glitch frames. New **Video quality** setting (Standard / High / Max, remembered): much higher rates, VP9 constant-quality mode, full-colour VP9 4:4:4 WebM, and pixel-doubled MP4 at Max. Measured against the exact frames: about 27 dB before → 32 dB (MP4 High), 41 dB (MP4 Max), 42–44 dB (WebM High/Max).
- **v3.6.0**
  - **Animate** now uses tracks: animate any number of steps and settings at once, each over its own frame range with its own easing, so effects can overlap or run one after another. Steps before the first animated step render once; ping-pong / hold frames are reused.
- **v3.5.0**
  - New **Image B** section: a second image from a file, drop, the shared shelf, or the current result; Swap A ⇄ B; four fit modes.
  - **Partner mosh** can now use Image B as its partner.
  - New **Combine** section with 8 two-image effects: blend, data mix, channel mix, displace by B, sort A into B, block mix, glitch wipe, color transfer.
  - New **Animate** section: sweep any setting (or the seed) of a step over frames — the mosh build-up — with preview and frame-exact **MP4**, **WebM** and **GIF** export (also in the Export panel).
- **v3.4.0**
  - **Datamosh**: new Gravity (bright blocks fall; Angle turns the fall) and Shear (rows slide) vectors, and **Trail**, which ghosts each frame over the last for translucent smears.
  - New **Partner mosh**: transition-style datamosh. A partner image drives the motion and leaks its detail in; with *Original image* as the partner, your picture re-emerges out of a heavily glitched stack.
  - New **Slice mosh**: broken-decoder concealment — runs of lost macroblocks drag with stale motion, to the end of the slice, row or frame.
  - Datamosh internals refactored into shared helpers; Coherent / Chaotic output is unchanged (fingerprint tests).
- **v3.3.0**
  - New **Mask** section: brush (paint / erase, size, hardness), select by color (eyedropper), brightness, hue, saturation or edges, combine, feather, invert, and a rubylith overlay. Each step keeps its own mask, recipes and undo include it, and editing a step lets you paint its effect in or out live.
  - Effects now blend by soft mask weight; the rectangle selection still works and intersects with the mask.
  - Tests: `test/mask_browser_test.py` (real strokes, eyedropper, undo, step editing, recipes, phone touch).
- **v3.2.0**
  - New **Mosh** section. **Datamosh** moved here and gained motion types — Bloom (out of bright areas), Contour (along edges), Radial / spiral, Directional — plus Angle (rotates any of them), Refresh (I-frame blocks reset the smear), Residual (ghost outlines of the source leak back in), a Smooth (non-blocky) motion field, and up to 32 frames / 96 px motion. Coherent and Chaotic render exactly as before, so old recipes are unchanged.
  - New **Flow melt**: datamosh per pixel, dragged along a curl-noise, edge, brightness-bloom, vortex or wind field.
  - New **Block trails**: blocks stamped along a path like a window dragged across a frozen desktop.
- **v3.1.1**
  - Fix: rows of choice buttons (Axis, Fill, Overflow, Style, …) ran past the edge of their card in the palettes, hiding the last options. They now wrap onto a second line when the column is narrow.
  - On phones held sideways, effect cards go one per row so labels aren't cut off.
  - New `test/overflow_test.py` opens every palette (1440×900, 1280×800) and every phone tab (390×844, 844×390) and fails if any control is cut off.
- **v3.1.0**
  - 16 new glitch effects in three new sections: **Codec** (JPEG crush, chroma bleed, datamosh, packet loss, Bayer error, palette glitch), **Signal** (VHS, glitch bands, pixel stretch, bit-plane shift, slant tear) and **File mangling** (WordPad effect, text re-encode, endian swap, deinterleave, burst errors — these also work in JPEG mode).
  - JPEG random/variations treat burst errors and the WordPad effect as sparse, so they can run over the whole scan.
  - Fix: slider labels in the kit palettes no longer show a frozen copy of the default value (e.g. “Coef errors 15%” while the slider read 40%). The readout is now the kit's value field, with units. Long labels were shortened so none are cut off in a palette column; an engine test keeps it that way.
  - JPEG crush adds coefficient errors after dequantization, so damage looks the same at any quality.
  - `test/browser_test.py` can run offline: `SITE_DIR=<clone of snicker02.github.io>` serves the kit, shelf and gradients from disk.
- **v3.0.1**
  - Survives GPU context loss in the 3D terrain view: the program and buffers are rebuilt and the terrain re-meshed when the browser restores the context (common on phones after switching apps).
- **v3.0.0**
  - Desktop runs on snicker-kit, the shared snicker02 control system loaded from the site root: each rack module and effect group is a floating palette beside the image, with compact scrub fields, starred settings and search.
  - The top bar has Theme, Open, Export, Undo/Redo, Random, Reset, Shelf, Fullscreen and Help; Undo/Redo use Databender's own history.
  - Export picks any width × height or a size preset, as PNG, JPG or WebP. Resizing is nearest-neighbour, so glitch pixels stay crisp.
  - Phones use the kit's docked view with tabs, which replaces the old rack tabs.

## License

MIT — see [LICENSE](LICENSE).

## UI themes & export file names

- **Theme picker** (the ◐ button, bottom-left; a tab on the view edge on phones): Default, Dark, Grey, Midnight, Light, Sepia, Contrast. The choice is shared by every snicker02 app, so you only pick it once.
- **Image and video exports** are named `Databender YYMMDDHHmm.<ext>` (png, jpg, webm, mp4…); a second export in the same minute gets ` 2` added.
- Both come from the shared `snicker-ui.js`.
