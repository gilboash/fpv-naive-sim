/**
 * Puts the site on Cloudflare at sim.nacofpv.com.
 *
 *   npm run deploy              build, test here, deploy, test there
 *   npm run deploy -- --dry-run stop before anything leaves this machine
 *
 * It does not touch the Optiplex; ../deploy-windows.sh does that one. A deploy
 * replaces the Worker and the files in one step. `npx wrangler rollback` goes
 * back to the one before (the database is not part of that).
 */
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE } from './stats-link.mjs';

const cwd = dirname(fileURLToPath(import.meta.url));
const run = (command, ...args) => {
  console.log(`\n$ ${command} ${args.join(' ')}`);
  execFileSync(command, args, { cwd, stdio: 'inherit' });
};

run('npm', 'run', 'typecheck');
run('npm', 'run', 'build');
run('npm', 'run', 'check');
if (process.argv.includes('--dry-run')) {
  run('wrangler', 'deploy', '--dry-run');
} else {
  run('wrangler', 'd1', 'migrations', 'apply', 'fpvsim', '--remote');
  run('wrangler', 'deploy');
  run('node', '../tools/rc-check.mjs', SITE);
}
