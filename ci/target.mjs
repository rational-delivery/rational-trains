// node rational-trains/ci/target.mjs <preview url>: "<branch> <commit> <url>" of the Cloudflare preview, or exit 1 saying
// why; the wrappers then name the commit "unknown", never the local checkout's.
import { isMain } from '../lib/main.mjs';

/** Cloudflare Pages' alias for a branch: lower case, non-alphanumerics a hyphen, at most 28, none at either end. */
export function aliasOf(branch) {
  return String(branch ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '-')
    .slice(0, 28)
    .replace(/^-+|-+$/g, '');
}

const hostOf = (url) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

/** The deployment `url` reaches in wrangler's list, or null; `url` at its own host, as an alias moves when a car lands. */
export function targetOf(list, url) {
  const host = hostOf(url);
  if (!host) return null;
  const rows = (Array.isArray(list) ? list : []).filter((d) => d && hostOf(d.Deployment) && d.Branch && /^[0-9a-f]{7,40}$/i.test(String(d.Source ?? '')));
  // An alias serves its branch's newest finished deployment: wrangler gives a finished one's Status as its age.
  const found =
    rows.find((d) => hostOf(d.Deployment) === host) ??
    rows.find((d) => {
      if (d.Status != null && !/\bago$/i.test(String(d.Status))) return false;
      const [label, ...rest] = host.split('.');
      const [, ...theirs] = hostOf(d.Deployment).split('.');
      return rest.join('.') === theirs.join('.') && label === aliasOf(d.Branch);
    });
  if (!found) return null;
  const pinned = String(url).replace(/^(https?:\/\/)[^/?#]+/i, `$1${hostOf(found.Deployment)}`);
  return { branch: String(found.Branch), commit: String(found.Source), url: pinned };
}

if (isMain(import.meta.url)) {
  const url = process.argv[2];
  if (!url) {
    process.stderr.write('usage: node rational-trains/ci/target.mjs <preview url>\n');
    process.exit(64);
  }
  let found = null;
  try {
    const { listPreviews } = await import('../train/preview-verify.mjs');
    found = targetOf(listPreviews(), url);
    if (!found) process.stderr.write(`no preview deployment in wrangler's list serves ${new URL(url).host}\n`);
  } catch (error) {
    process.stderr.write(`wrangler: ${String(error?.message ?? error).split('\n')[0]}\n`);
  }
  if (!found) process.exit(1);
  process.stdout.write(`${found.branch} ${found.commit} ${found.url}\n`);
}
