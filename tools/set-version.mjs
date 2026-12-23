// Sets the app version everywhere it lives and stamps every relative ES-module import with ?v=<version>,
// so a deploy can never mix fresh and cached modules (GitHub Pages lets browsers cache files for 10 min).
//   node tools/set-version.mjs 3.8.1
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v || '')) { console.error('usage: node tools/set-version.mjs X.Y.Z'); process.exit(1); }

const edit = (rel, fn) => { const p = join(root, rel), a = readFileSync(p, 'utf8'), b = fn(a); if (a !== b) { writeFileSync(p, b); return 1; } return 0; };
let changed = 0;
changed += edit('main.js', s => s.replace(/export const VERSION = '[^']*'/, `export const VERSION = '${v}'`));
changed += edit('ui/kit-glue.js', s => s.replace(/version: '\d+\.\d+\.\d+'/, `version: '${v}'`));
// only the app's own files: shared files (snicker-ui.js) carry their own version
changed += edit('index.html', s => s.replace(/((?:styles\.css|css\/simple\.css|kit\/snicker-kit\.(?:css|js)|main\.js|ui\/kit-glue\.js)\?v=)\d+\.\d+\.\d+/g, `$1${v}`));

// every static `from './x.js'` / `import('./x.js')` in the app's own modules
const IMPORT = /((?:from|import|new URL)\s*\(?\s*['"])(\.{1,2}\/[^'"?]+\.js)(?:\?v=[^'"]*)?(['"])/g;
const walk = d => readdirSync(join(root, d)).flatMap(f => {
  const rel = d ? d + '/' + f : f;
  if (statSync(join(root, rel)).isDirectory()) return ['engine', 'ui', 'shared'].includes(rel) ? walk(rel) : [];
  return rel.endsWith('.js') && (d || rel === 'main.js') ? [rel] : [];
});
let stamped = 0;
for (const f of walk('')) changed += edit(f, s => s.replace(IMPORT, (m, a, path, z) => { stamped++; return `${a}${path}?v=${v}${z}`; }));
console.log(`version ${v}: ${stamped} module imports stamped, ${changed} files changed`);
