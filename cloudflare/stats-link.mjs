/**
 * Makes a link that lets whoever opens it choose the stats page's password.
 *
 *   npm run stats-link
 *
 * It works once. Run it again if the password or the address is forgotten: the
 * page moves to a new path, and saving a new password ends every sign-in. The
 * old password keeps working, at the new path, until then.
 */
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SITE = 'https://bigfatdummysim.nacofpv.com';

/** The two secrets and the link that goes with them. */
export function newLink(site = SITE) {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  const path = `/stats-${[...randomBytes(6)].map((b) => letters[b % letters.length]).join('')}`;
  const token = randomBytes(24).toString('base64url');
  return {
    secrets: { STATS_PATH: path, SETUP_TOKEN_HASH: createHash('sha256').update(token).digest('hex') },
    link: `${site}${path}#setup=${token}`,
    page: site + path,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { secrets, link, page } = newLink();
  execFileSync('wrangler', ['secret', 'bulk'], {
    cwd: dirname(fileURLToPath(import.meta.url)),
    input: JSON.stringify(secrets),
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  console.log(`\nGive it two minutes to reach all of Cloudflare, then open once to choose the password:\n  ${link}\n\nThen bookmark the page:\n  ${page}`);
}
