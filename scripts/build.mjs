import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

const banner = `// ==UserScript==
// @name         Courselerator
// @namespace    https://github.com/courselerator/courselerator
// @version      ${pkg.version}
// @description  Automatic course study assistant. Currently supports Chaoxing: video/audio tasks and popup quizzes.
// @author       Courselerator
// @match        *://*.chaoxing.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==
`;

await build({
  entryPoints: [path.join(root, 'src/main.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome100', 'firefox102', 'safari15'],
  outfile: path.join(root, 'courselerator.user.js'),
  banner: { js: banner },
  legalComments: 'none',
  logLevel: 'info'
});

console.log(`Built ${path.join(root, 'courselerator.user.js')} (v${pkg.version})`);
