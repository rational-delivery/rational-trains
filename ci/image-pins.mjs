#!/usr/bin/env node
// node rational-trains/ci/image-pins.mjs [<file> ...]: every image reference not written <name>:<tag>@sha256:<digest>, exit 1 on any;
//   with no file, the runner Dockerfile's per-architecture pins too, oras's off ORAS (#2227, #2231).
// --check <image> ...: the same rule for values given at run time (ensure_runner's image).
// --resolve <name>:<tag>[@<digest>]: the tag's multi-platform index digest from its registry, or a pin verified against it.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PINNED = /^[^@\s]+@sha256:[0-9a-f]{64}$/;
// The one substitution a Cloud Build step may name: ensure_runner pins it and --check holds it before the submit (#1502).
export const RUNTIME = new Set(['${_RUNNER}']);
/** #2227: the OCI client a run elsewhere's source goes by, one release and its archives' SHA-256, the runner image's ARGs and a launcher's install line alike. */
export const ORAS = Object.freeze({
  version: '1.4.0',
  sha256: Object.freeze({
    'linux/amd64': 'd8e1dce2fd8ce996f1d901845b688eb0cf505a6082897606f053825bb47935d1',
    'linux/arm64': '0791fc200831563e498638d30e8ee8aac20ad1da2610760120fe3f770e12a8a4',
    'darwin/amd64': '17d5c1b435023fe86c3a36bfbf048ac352c61484350c5250ce31131f104a2802',
    'darwin/arm64': '0a7f499bb28793a97bd0939de8654607e753ff6082fd72697a700868b9cdab53',
  }),
});
const RUNNER_DOCKERFILE = 'ci/test-runner.Dockerfile';
const INDEX_TYPES = ['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json'];
const MANIFEST_TYPES = ['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'];

/** @typedef {{ image: string, line: number, keyword: string, runtime?: boolean }} Ref */

/** @typedef {'dockerfile' | 'cloudbuild' | 'json'} Kind */

/** @param {string} file @returns {Kind} */
const kindOf = (file) => {
  if (/(^|\/)(Dockerfile|[^/]*\.Dockerfile)$/.test(file)) return 'dockerfile';
  return file.endsWith('.json') ? 'json' : 'cloudbuild';
};

/** @param {string} text @param {Kind} kind @returns {Ref[]} */
export function references(text, kind) {
  if (kind === 'dockerfile') return dockerfileRefs(text);
  return kind === 'json' ? jsonRefs(text) : yamlRefs(text);
}

/** Each instruction with its continuation lines joined, at its first line. @param {string} text */
function instructions(text) {
  /** @type {{ text: string, line: number }[]} */
  const out = [];
  let open = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    if (open && (!raw.trim() || raw.trim().startsWith('#'))) return;
    const body = raw.replace(/\\\s*$/, '');
    if (open) open.text += ` ${body.trim()}`;
    else if (raw.trim() && !raw.trim().startsWith('#')) out.push((open = { text: body.trim(), line: i + 1 }));
    if (body === raw) open = null;
  });
  return out;
}

/** @param {string} text @returns {Ref[]} */
function dockerfileRefs(text) {
  /** @type {Ref[]} */
  const out = [];
  const stages = new Set();
  for (const { text: words, line } of instructions(text)) {
    const [op, ...args] = words.split(/\s+/);
    const rest = args.filter((w) => !w.startsWith('--'));
    const isFrom = /^FROM$/i.test(op);
    const image = isFrom ? rest[0] : copiedFrom(op, args);
    if (image && image !== 'scratch' && !/^\d+$/.test(image) && !stages.has(image.toLowerCase())) out.push({ image, line, keyword: isFrom ? 'FROM' : 'COPY --from=' });
    if (isFrom && /^AS$/i.test(rest[1] ?? '') && rest[2]) stages.add(rest[2].toLowerCase());
  }
  return out;
}

/** @param {string} op @param {string[]} args */
const copiedFrom = (op, args) => (/^COPY$/i.test(op) ? args.find((w) => w.toLowerCase().startsWith('--from='))?.slice('--from='.length) : undefined);

/** @param {string} image @param {number} line @returns {Ref} */
const stepRef = (image, line) => ({ image, line, keyword: 'name:', ...(RUNTIME.has(image) ? { runtime: true } : {}) });

/** A step's own `name:`, at the item's key column; a `name:` nested deeper (a volume's) is no image. @param {string} text @returns {Ref[]} */
function yamlRefs(text) {
  /** @type {Ref[]} */
  const out = [];
  let inSteps = false;
  /** @type {number | null} */
  let itemCol = null;
  /** @type {number | null} */
  let keyCol = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    if (/^[^\s#-]/.test(raw)) {
      inSteps = /^steps:/.test(raw);
      itemCol = keyCol = null;
      return;
    }
    if (!inSteps) return;
    const item = raw.match(/^(\s*)(-\s+)(.*)$/);
    if (item && (itemCol ?? item[1].length) === item[1].length) {
      itemCol = item[1].length;
      keyCol = itemCol + item[2].length;
    }
    const at = item && item[1].length === itemCol ? /** @type {number} */ (keyCol) : raw.length - raw.trimStart().length;
    const key = (item && item[1].length === itemCol ? item[3] : raw.trimStart()).match(/^name:\s*(['"]?)([^'"\s#]+)\1/);
    if (key && at === keyCol) out.push(stepRef(key[2], i + 1));
  });
  return out;
}

/** @param {string} text @returns {Ref[]} */
function jsonRefs(text) {
  const lines = text.split(/\r?\n/);
  let from = 0;
  return (JSON.parse(text).steps ?? []).map((/** @type {{ name: string }} */ step) => {
    const at = lines.findIndex((l, i) => i >= from && l.includes(`"name": ${JSON.stringify(step.name)}`));
    from = at + 1;
    return stepRef(step.name, at + 1);
  });
}

/** Tag and digest both: the tag says which version, the digest which bytes. @param {string} image */
function isPinned(image) {
  if (!PINNED.test(image)) return false;
  const name = image.split('@')[0];
  return name.slice(name.lastIndexOf('/') + 1).includes(':');
}

/** @param {Ref[]} refs @returns {(Ref & { why: string })[]} */
export function unpinned(refs) {
  return refs
    .filter((r) => !r.runtime && !isPinned(r.image))
    .map((r) => ({ ...r, why: r.image.includes('$') ? 'cannot be read: a variable is pinned where its value is written' : 'is not pinned by digest' }));
}

/** The shipped files: tracked Dockerfiles and Cloud Build configs of the system, fixtures aside. @param {string} root */
export function shippedFiles(root) {
  return listed(root).filter((f) => /(^|\/)(Dockerfile|[^/]*\.Dockerfile|cloudbuild[^/]*\.yaml|[^/]*-build\.(yaml|json))$/.test(f) && !f.startsWith('ci/test/fixtures/'));
}

/** @param {string} root @returns {string[]} git's tracked files, none where no repository is */
function tracked(root) {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

/** git's tracked files, or the tree walked where git tracks none: the cloud run's upload, or a system ignored or untracked in a product's repository. @param {string} root */
function listed(root) {
  const files = tracked(root);
  return files.length ? files : fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => !/(^|\/)(node_modules|\.[^/]+)(\/|$)/.test(f));
}

/** @param {string} ref @returns {{ registry: string, repo: string, tag: string, digest: string | null }} */
function parseRef(ref) {
  const [name, digest = null] = ref.split('@');
  const slash = name.lastIndexOf('/');
  const colon = name.lastIndexOf(':');
  if (colon <= slash) throw new Error(`${ref} names no tag: --resolve takes a name and its tag, name:tag`);
  let repo = name.slice(0, colon);
  const tag = name.slice(colon + 1);
  const first = repo.split('/')[0];
  let registry = 'registry-1.docker.io';
  if (repo.includes('/') && (/[.:]/.test(first) || first === 'localhost')) {
    registry = first;
    repo = repo.slice(first.length + 1);
  } else if (!repo.includes('/')) repo = `library/${repo}`;
  return { registry, repo, tag, digest };
}

/**
 * The anonymous pull token from the realm a 401's challenge names.
 * @param {typeof fetch} fetchImpl @param {Response} res the 401 @param {string} registry @param {string} repo
 */
async function pullToken(fetchImpl, res, registry, repo) {
  const challenge = res.headers.get('www-authenticate') ?? '';
  /** @type {Record<string, string>} */
  const params = Object.fromEntries([...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  if (!params.realm) throw new Error(`${registry} asks for a sign-in this tool does not give`);
  const q = new URLSearchParams({ service: params.service ?? registry, scope: params.scope ?? `repository:${repo}:pull` });
  const auth = await fetchImpl(`${params.realm}?${q}`, { headers: {} });
  if (!auth.ok) throw new Error(`${params.realm} gave no anonymous pull token (${auth.status})`);
  const body = await auth.json();
  return body.token ?? body.access_token;
}

/**
 * One manifest by tag or digest, anonymously.
 * @param {typeof fetch} fetchImpl @param {string} registry @param {string} repo @param {string} reference
 */
async function manifest(fetchImpl, registry, repo, reference) {
  const url = `https://${registry}/v2/${repo}/manifests/${reference}`;
  const headers = { accept: [...INDEX_TYPES, ...MANIFEST_TYPES].join(', ') };
  let res = await fetchImpl(url, { headers });
  if (res.status === 401) res = await fetchImpl(url, { headers: { ...headers, authorization: `Bearer ${await pullToken(fetchImpl, res, registry, repo)}` } });
  if (!res.ok) throw new Error(`${registry}/${repo}:${reference}: the registry answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const json = JSON.parse(bytes.toString('utf8'));
  const type = json.mediaType ?? res.headers.get('content-type')?.split(';')[0] ?? '';
  return { digest: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`, index: INDEX_TYPES.includes(type) || Array.isArray(json.manifests), json };
}

/** @param {any} json an index @returns {{ digest: string, platform: string }[]} its platform images, attestations aside */
const platformsOf = (json) =>
  (json.manifests ?? [])
    .filter((m) => m.platform && m.platform.os !== 'unknown')
    .map((m) => ({ digest: m.digest, platform: [m.platform.os, m.platform.architecture, m.platform.variant].filter(Boolean).join('/') }));

/**
 * @param {string} ref <name>:<tag> or <name>:<tag>@<digest>
 * @param {{ fetch?: typeof fetch }} [options]
 * @returns {Promise<{ ok: boolean, lines: string[] }>}
 */
export async function resolve(ref, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const { registry, repo, tag, digest } = parseRef(ref);
  const name = ref.split('@')[0];
  const now = await manifest(fetchImpl, registry, repo, tag);
  const shape = now.index ? `index (${platformsOf(now.json).length} platforms)` : 'single-platform: no index is served';
  if (!digest) return { ok: true, lines: [`${name}@${now.digest}`, shape] };
  if (digest === now.digest) return { ok: true, lines: [`${ref}: the digest ${tag} serves now, ${shape}`] };
  const inside = now.index ? platformsOf(now.json).find((m) => m.digest === digest) : null;
  if (inside) return { ok: false, lines: [`${digest} is the ${inside.platform} manifest of ${now.digest}: pin the index`] };
  const pinned = await manifest(fetchImpl, registry, repo, digest);
  if (pinned.index) return { ok: true, lines: [`${ref}: an index (${platformsOf(pinned.json).length} platforms); ${tag} serves ${now.digest} now`] };
  return { ok: false, lines: [`${digest} is a single-platform manifest, not the index ${name} serves (${now.digest}): pin the index`] };
}

/** @param {string[]} argv @param {typeof fetch | undefined} fetchImpl @param {(s: string) => void} out @param {(s: string) => void} err */
async function resolveCommand(argv, fetchImpl, out, err) {
  if (argv.length !== 1) return err('usage: image-pins.mjs --resolve <name>:<tag>[@<digest>]'), 2;
  try {
    const r = await resolve(argv[0], { fetch: fetchImpl });
    for (const line of r.lines) (r.ok ? out : err)(line);
    return r.ok ? 0 : 1;
  } catch (error) {
    err(`image-pins: ${/** @type {Error} */ (error).message}`);
    return 2;
  }
}

/** @param {string[]} images @param {(s: string) => void} err */
function checkCommand(images, err) {
  if (!images.length) return err('usage: image-pins.mjs --check <image> ...'), 2;
  const bad = images.filter((image) => !isPinned(image));
  for (const image of bad) err(`${image} is not pinned by digest`);
  return bad.length ? 1 : 0;
}

/** #2231: the architectures the runner image is built for, as dpkg and Docker name them. */
export const RUNNER_ARCHES = Object.freeze(['amd64', 'arm64']);
const DOWNLOADED = ['OSV_SCANNER', 'GITLEAKS', 'ORAS'];
const ONE_ARCH = /amd64|x86_64|x64|arm64|aarch64/;

/** The ARG lines of a Dockerfile, by name. @param {string} text */
const argsOf = (text) => new Map([...text.matchAll(/^ARG (\w+)=(\S+)$/gm)].map((m) => [m[1], m[2]]));

/** What one pin must be: oras's off ORAS, any other a SHA-256. @param {string} tool @param {string} arch @returns {[string, string]} */
const wanted = (tool, arch) => (tool === 'ORAS' ? [ORAS.sha256[`linux/${arch}`], `image-pins.mjs's ORAS pins ${ORAS.sha256[`linux/${arch}`]}`] : ['', 'a SHA-256 is 64 hex digits']);

/** The download URLs of the RUN instructions that name one architecture. @param {string} text */
const oneArchDownloads = (text) =>
  instructions(text)
    .filter((i) => /^RUN\s/i.test(i.text))
    .flatMap(({ text: words, line }) => (words.match(/https?:\/\/[^\s"']+/g) ?? []).filter((url) => ONE_ARCH.test(url)).map((url) => `${RUNNER_DOCKERFILE}:${line}: ${url} is one architecture's download: name the image's own`));

/** Each downloaded tool's SHA-256 for every architecture, oras's off ORAS, and no download named for one architecture. @param {string} text @returns {string[]} */
export function runnerPinProblems(text) {
  const args = argsOf(text);
  const off = (/** @type {string} */ name, /** @type {string} */ want) => `${RUNNER_DOCKERFILE}: ARG ${name} is ${args.get(name) ?? 'missing'}, and ${want}`;
  const version = args.get('ORAS_VERSION') === ORAS.version ? [] : [off('ORAS_VERSION', `image-pins.mjs's ORAS pins ${ORAS.version}`)];
  const pins = DOWNLOADED.flatMap((tool) =>
    RUNNER_ARCHES.flatMap((arch) => {
      const name = `${tool}_SHA256_${arch.toUpperCase()}`;
      const [exact, want] = wanted(tool, arch);
      const got = args.get(name) ?? '';
      return (exact ? got === exact : /^[0-9a-f]{64}$/.test(got)) ? [] : [off(name, want)];
    }),
  );
  return [...version, ...pins, ...oneArchDownloads(text)];
}

/** @param {string[]} given @param {(s: string) => void} err */
function scanCommand(given, err) {
  const root = path.join(HERE, '..');
  const files = given.length ? given : shippedFiles(root);
  const runner = path.join(root, RUNNER_DOCKERFILE);
  const pins = given.length || !fs.existsSync(runner) ? [] : runnerPinProblems(fs.readFileSync(runner, 'utf8'));
  const found = [...pins, ...files.flatMap((file) => unpinned(references(fs.readFileSync(given.length ? file : path.join(root, file), 'utf8'), kindOf(file))).map((r) => `${file}:${r.line}: ${r.image} ${r.why}`))];
  for (const line of found) err(line);
  return found.length ? 1 : 0;
}

/** @param {string[]} argv @param {{ fetch?: typeof fetch, out?: (s: string) => void, err?: (s: string) => void }} [io] */
export async function main(argv, { fetch: fetchImpl, out = (s) => console.log(s), err = (s) => console.error(s) } = {}) {
  if (argv[0] === '--resolve') return resolveCommand(argv.slice(1), fetchImpl, out, err);
  if (argv[0] === '--check') return checkCommand(argv.slice(1), err);
  return scanCommand(argv, err);
}

const isMain = () => {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (isMain()) process.exitCode = await main(process.argv.slice(2));
