import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'courselerator.user.js');
const text = await readFile(out, 'utf8');
const info = await stat(out);
const problems = [];

if (!text.startsWith('// ==UserScript==')) problems.push('missing userscript metadata');
if (!text.includes('// @name         Courselerator')) problems.push('unexpected @name');
if (/@name[^\n]*学习通/.test(text)) problems.push('@name must not contain 学习通');
if (/linear-gradient|radial-gradient|conic-gradient/i.test(text)) problems.push('gradient found in output');
if (!text.includes('course-autopilot-root')) problems.push('missing panel mount hook');
if (info.size > 500_000) problems.push(`output is unexpectedly large (${info.size} bytes)`);

if (problems.length) {
  console.error('Output check failed:\n  - ' + problems.join('\n  - '));
  process.exit(1);
}

console.log(`Output check passed (${Math.round(info.size / 1024)} KiB)`);
