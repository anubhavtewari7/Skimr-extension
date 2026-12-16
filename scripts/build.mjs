// Packs only the files Chrome needs into dist/skimr-<version>.zip (for the Web Store or sharing).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const { version } = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
const files = [
  'manifest.json', 'background.js', 'ai_service.js', 'quiz.js', 'util.js', 'tour.js',
  'sidepanel.html', 'sidepanel.js', 'sidepanel.css', 'print.html', 'print.js', 'icons'
];

// Safety net: every local module the extension imports must be in the package.
for (const file of files.filter(f => f.endsWith('.js') || f.endsWith('.html'))) {
  const source = fs.readFileSync(file, 'utf8');
  for (const m of source.matchAll(/(?:from\s+|src=)['"]\.\/([\w.-]+\.js)['"]/g)) {
    if (!files.includes(m[1])) throw new Error(`${file} imports ${m[1]} but it is not in the build list`);
  }
}
fs.mkdirSync('dist', { recursive: true });
const out = `dist/skimr-${version}.zip`;
fs.rmSync(out, { force: true });
execFileSync('zip', ['-r', '-q', out, ...files], { stdio: 'inherit' });
console.log(`Built ${out}`);
