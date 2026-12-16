# DATABENDER

Databends images by corrupting their raw bytes — as a real 24-bit BMP or as a real JPEG scan — with a non-destructive effect stack, recipes, and a 3D-terrain view for glitch art.

No dependencies, no build step. WebGL1 for the terrain view.

## Run

ES modules need to be served over http (opening `index.html` straight from disk won't load them):

```
python3 -m http.server 8000      # then open http://localhost:8000
```

GitHub Pages serves it as-is.

## What it does

- **Two containers.**
  - **BMP**: raw pixels. Every effect is available.
  - **JPEG**: the compressed entropy-coded scan. The header and Huffman/quant tables are protected, and a *marker-safe decode* neutralizes stray `FF` bytes so the scan keeps decoding. Load a `.jpg` and its original bytes are used directly; progressive JPEGs are re-encoded as baseline.
- **Non-destructive stack.** Every Apply adds a step with its own params and seed.
  - Click a step to edit it live; the controls drive that step and it replays from there (cached).
  - Steps can be toggled, reordered, reseeded or deleted.
  - Undo/redo covers stack edits, decode view, container switches, bakes and image loads. **Reset to source** clears the stack, selection and decode view in one (undoable) click.
- **Recipes.** Save the stack as JSON and load it onto any other image, with the same seeds and the same result. "Keep stack when loading" re-applies the current stack to each new image you drop.
- **Selection mask.** Drag a rectangle on the image to limit new steps (or the step you're editing) to it.
  - Length-preserving effects are composited into the exact rectangle.
  - Length-changing effects run on that row band.
  - In JPEG mode the rectangle maps to a proportional slice of the scan.
- **55 effects in 10 groups**:
  - Bytes: noise, bit rotate, XOR, invert, bit crush, byte add, dither, emboss, sine bands
  - Displace: shift, sort, reverse, wave, smear, interlace, ghost
  - Channels: corrupt, RGB split, swap, hue
  - Pixel sort
  - Art · colour: gradient map (12 palettes, cycles/phase for psychedelic banding), duotone, solar curves (folded cosine tone curves, chrome/liquid metal)
  - Art · form: kaleidoscope/mirror, twirl, radial chroma (zoom/spin), self-displace, pixel drip, crystallize/shatter (Voronoi, stained-glass grout), quadtree mosaic, halftone (ink/light/colour), CRT scanlines, neon edges (source/white/rainbow-by-direction), topographic contours, bloom
  - Find/replace
  - Structural: echo, move, carve, row jitter, stutter, slice/block shuffle
  - Manual chunk: move/echo/carve/rotate/reverse
  - Audio, Audacity-style on u8 or s16 samples: echo, reverb, amplify/distort (clip/wrap/fold), low-pass, high-pass, tremolo, decimate
- **Decode as** (BMP, view only): reinterpret width (±64 px), pixel format (BGR24/RGB24/BGRA32/Gray8/RGB565), row padding, byte nudge, bottom-up, and height-fills-bytes for raw-import shears. **Bake** freezes the current view into a new source.
- **Iris gradients.** *Gradient map* can use any gradient from the shared [Iris](https://snicker02.github.io/Iris/) library (your saved gradients plus 6,000+ community gradients): **Iris…** picks one, **🎲 Iris** rolls one. The gradient is stored in the step, so recipes carry it to other images and other machines.
- **Variations.** A 3×3 grid of alternatives: *extend current* (adds 1–2 random steps), *reseed stack* (same steps, new seeds) or *fresh stack*. Click a tile to adopt it.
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
engine/     util.js  bmp.js  jpeg.js   byte helpers, BMP codec + decode-as, JPEG scan/marker safety
            effects.js  audio.js  art.js  effect registry (param schemas drive UI, random, recipes)
            pipeline.js                regions, selection compositing, cached replay, recipes
ui/         panel.js  stack.js  hex.js  selection.js  variations.js  terrain.js
test/       engine.test.mjs            node test/engine.test.mjs
            browser_test.py            Playwright end-to-end (needs Chrome)
```

Adding an effect means appending one object to `engine/effects.js`. Its controls, stack summary, random ranges and recipe support come from that object automatically.

## Changelog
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
