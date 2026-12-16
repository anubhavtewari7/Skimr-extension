// Packs only the files Chrome needs into dist/skimr-<version>.zip (for the Web Store or sharing).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const { version } = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
const files = [
  'manifest.json', 'background.js', 'ai_service.js', 'quiz.js', 'util.js',
  'sidepanel.html', 'sidepanel.js', 'sidepanel.css', 'print.html', 'print.js', 'icons'
];
fs.mkdirSync('dist', { recursive: true });
const out = `dist/skimr-${version}.zip`;
fs.rmSync(out, { force: true });
execFileSync('zip', ['-r', '-q', out, ...files], { stdio: 'inherit' });
console.log(`Built ${out}`);
