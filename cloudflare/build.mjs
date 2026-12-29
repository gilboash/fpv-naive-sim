/**
 * Builds the site for Cloudflare into ../dist-cloudflare.
 *
 * It is the ordinary build plus three things Cloudflare's copy needs, added
 * afterwards so that the sim's own source and the box's build stay untouched:
 * its own _headers file, visit.js, and the line on each page that loads it.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(root, 'dist-cloudflare');

execFileSync('npx', ['tsc', '--noEmit'], { cwd: root, stdio: 'inherit' });
execFileSync('npx', ['vite', 'build', '--outDir', 'dist-cloudflare', '--emptyOutDir'], { cwd: root, stdio: 'inherit' });

copyFileSync(join(here, 'visit.js'), join(out, 'visit.js'));
for (const [file, page] of [['index.html', 'home'], ['web.html', 'web'], ['rc.html', 'rc']]) {
  const html = readFileSync(join(out, file), 'utf8');
  if (!html.includes('</body>')) throw new Error(`${file} has no </body> to put the visit counter before`);
  writeFileSync(join(out, file), html.replace('</body>', `<script src="/visit.js" data-page="${page}" defer></script>\n  </body>`));
}

writeFileSync(
  join(out, '_headers'),
  `# Cross-origin isolation: without these two the 1 kHz ticker falls back to a timer,
# and nothing on the page says so. Then: pages are always checked for a new
# release, and files whose name changes with their content are kept.
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
/
  Cache-Control: no-cache
/web
  Cache-Control: no-cache
/rc
  Cache-Control: no-cache
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`,
);
console.log('built dist-cloudflare');
