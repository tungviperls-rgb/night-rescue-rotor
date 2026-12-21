// Night Rescue Rotor — make.fun flight-game entry (Node 22, standard library only).
// The game is the static site in game/ (index.html + game.js + style.css, no
// libraries, no network). This program hands it in: it copies game/ and
// screenshots/ beside this file into the output directory, writes a
// self-contained index.html at the output root (CSS and JS inlined, so the
// single file plays offline), and writes dossier.json with the vendored
// make.fun library under the scorer's caps.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) {
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });
}

// Self-contained single-file build at the output root: inline style.css and
// game.js into index.html so it runs from file:// with nothing beside it.
const css = readFileSync(join(here, 'game', 'style.css'), 'utf8');
const js = readFileSync(join(here, 'game', 'game.js'), 'utf8');
const page = readFileSync(join(here, 'game', 'index.html'), 'utf8')
  .replace('<link rel="stylesheet" href="style.css">', () => '<style>\n' + css + '\n</style>')
  .replace('<script src="game.js"></script>', () => '<script>\n' + js + '\n</script>');
writeFileSync(join(out, 'index.html'), page);

// The scorer's caps for this competition: at most 4 screenshots, each at most
// 256 KiB (ours are ~100-160 KiB JPEGs), dossier text capped at 160 KiB.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};
try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  console.log('Night Rescue Rotor: game/, screenshots/, index.html and dossier.json written to ' + out);
} catch (err) {
  if (err instanceof DossierError) {
    console.error('dossier refused: ' + err.message);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
