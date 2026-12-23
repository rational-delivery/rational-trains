// gitleaks over the tree under test and a branch's added lines; docs/designs/static-analysis/gitleaks.md has the rules.
//   node rational-trains/ci/static/gitleaks.mjs --stage --flag-context <file> --out <file> | --history [--log-opts <opts>]
// Nothing kept, printed or returned carries a secret's value: every scan is --redact, and an unredacted report throws.
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { holdsSecret } from '../../cloud-reviewer/lib/scrub.mjs';
import { inApp, product } from '../../lib/product.mjs';
import { copyPrefix, inCopy, productRoot, systemPrefix } from '../../lib/system-root.mjs';

const ROOT = productRoot();

export const CONFIG_FILE = '.gitleaks.toml';
/** Every scan is started with the settings, so without them it does not apply. */
export const FROM_ROOT = [CONFIG_FILE];
/** Its one binary, in the runner image: a machine without it surveys gitleaks as not applicable. */
export const FROM_PATH = ['gitleaks'];
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([{ class: 'secrets', metric: '*', unit: 'findings', direction: 'lower' }]);
export const IGNORE_FILE = '.gitleaksignore';
/** Where rational-trains/ci/cloud-test.sh puts a branch's commits in the uploaded tree; gitignored. */
export const COMMITS_FILE = `${systemPrefix()}ci/gitleaks-commits.json`;
export const UNREASONED = 'suppression-without-reason';
/** What the commits may come to in the upload: their added lines, as text. Past it, files are left out and counted. */
const MAX_STAGED_BYTES = 20 * 1024 * 1024;
/**
 * What the cloud run's tree holds that git does not, let go in the TREE scan only (the image's packages, the run's
 * .env and report, the uploaded commits), and the system's copy; never in .gitleaks.toml, which the history scan reads too.
 */
export function runFiles(appDir = product().appDir, copy = copyPrefix()) {
  const escape = (/** @type {string} */ text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return ['(^|/)node_modules/', `^${escape(inApp('.env', String(appDir)))}$`, '^report/', `^${escape(COMMITS_FILE)}$`, ...(copy ? [`^${escape(copy)}`] : [])];
}
const HISTORY_LOG_OPTS = '--remotes=origin --tags';

const SHA = /^[0-9a-f]{40}$/;

/**
 * Made-up values the upload's scrub matches in a commit a branch cannot drop (a locked test's revision, #1748): each is
 * one span, by commit, path, first line and the SHA-256 of the span's lines joined by "\n". Nothing else is redacted (#2178).
 */
export const APPROVED_FIXTURES = Object.freeze([
  {
    commit: '8a1d64767aed0c848f4421eb31fcf0d80afd4098',
    path: 'ci/test/checks-off-readers-2104.test.mjs',
    line: 71,
    sha256: 'dc1df7e962c061d9ae30056a3eb511d1ae1f408cee4bfd825dfa0662d8fcdac7',
    reason: "#2104's locked test, revision 1: a made-up NTFY_TOPIC in a fixture notify.env, removed by revision 2 (f3aaf2c7)",
  },
]);
export const REDACTED_LINE = '[an approved made-up fixture, redacted by gitleaks.mjs]';
const KEY_HEAD = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/;

function checkApprovals(approvals) {
  for (const a of approvals) {
    if (!SHA.test(String(a?.commit)) || typeof a.path !== 'string' || !a.path || !Number.isInteger(a.line) || a.line < 1 || !/^[0-9a-f]{64}$/.test(String(a.sha256)) || !String(a.reason ?? '').trim()) {
      throw new Error('an approved fixture is not { commit, path, line, sha256, reason }');
    }
  }
  return approvals;
}

/** The index of a span's last line: a private key's block runs to its end marker, or to the file's last added line. */
function spanEnd(lines, i) {
  const head = KEY_HEAD.exec(lines[i][1]);
  if (!head || KEY_END.test(lines[i][1].slice(head.index))) return i;
  const end = lines.findIndex(([, text], j) => j > i && KEY_END.test(text));
  return end === -1 ? lines.length - 1 : end;
}

export const spanHash = (texts) => crypto.createHash('sha256').update(texts.join('\n')).digest('hex');

/** @returns {number} the approved spans replaced, each line keeping its number */
function redactApproved(sha, file, approvals) {
  const mine = approvals.filter((a) => a.commit === sha && a.path === file.path);
  let redacted = 0;
  for (let i = 0; mine.length && i < file.lines.length; i += 1) {
    if (!holdsSecret(file.lines[i][1])) continue;
    const end = spanEnd(file.lines, i);
    const hash = spanHash(file.lines.slice(i, end + 1).map(([, text]) => text));
    if (!mine.some((a) => a.line === file.lines[i][0] && a.sha256 === hash)) continue;
    for (let j = i; j <= end; j += 1) file.lines[j] = [file.lines[j][0], REDACTED_LINE];
    redacted += 1;
    i = end;
  }
  return redacted;
}

const why =(error) => String(error?.stderr || error?.message || error).trim().split('\n')[0].slice(0, 200);

/** The flags every scan runs with: redacted, inline comments not obeyed, a finding is not an exit code. */
const COMMON = ['--ignore-gitleaks-allow', '--redact', '--no-banner', '--no-color', '--log-level', 'error', '--report-format', 'json', '--exit-code', '0'];

/** The allowlists of .gitleaks.toml with no one-line `description`, as their headers' line numbers. */
export function unreasonedAllowlists(text) {
  const out = [];
  let open = null;
  let reasoned = false;
  const close = () => {
    if (open !== null && !reasoned) out.push(open);
    open = null;
  };
  String(text)
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (/^\s*\[/.test(line)) {
        close();
        if (/^\s*\[\[?\s*(rules\.)?allowlists?\s*\]\]?\s*(#.*)?$/.test(line)) {
          open = i + 1;
          reasoned = false;
        }
        return;
      }
      if (open !== null && /^\s*description\s*=\s*("[^"]*\S[^"]*"|'[^']*\S[^']*')\s*(#.*)?$/.test(line)) reasoned = true;
    });
  close();
  return out;
}

/** The entries of .gitleaksignore with no comment above them, as line numbers; a comment covers the entries to a blank line. */
export function unreasonedIgnores(text) {
  const out = [];
  let reasoned = false;
  String(text)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line) reasoned = false;
      else if (line.startsWith('#')) reasoned = line.replace(/^#+/, '').trim().length > 0;
      else if (!reasoned) out.push(i + 1);
    });
  return out;
}

/** .gitleaksignore's entries `<commit>:<file>:<rule>:<line>` as the commits scan names them, `<commit>/<file>:<rule>:<line>`. */
export function ignoresForCommits(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => /^([0-9a-f]{40}):(.+)$/.exec(line))
    .filter(Boolean)
    .map(([, sha, rest]) => `${sha}/${rest}`);
}

/** A path as `git log` writes it after `+++ b/`: as it is, or C-quoted ("a\303\244.js") when it holds a quote, a backslash or a control character. */
export function unquotePath(text) {
  if (!text.startsWith('"')) return text;
  if (!text.endsWith('"') || text.length < 2) return null;
  const bytes = [];
  const body = text.slice(1, -1);
  const simple = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      continue;
    }
    const next = body[i + 1];
    if (/[0-7]/.test(next ?? '')) {
      bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else if (next !== undefined && Object.hasOwn(simple, next)) {
      bytes.push(simple[next]);
      i += 1;
    } else return null;
  }
  return Buffer.from(bytes).toString('utf8');
}

function targetOf(line, sha) {
  // git ends the line with a tab when the name holds a space; a tab in the name itself would be quoted (\t).
  const target = line.slice(4).replace(/\t$/, '');
  if (target === '/dev/null') return null;
  const name = unquotePath(target);
  // Never a file quietly left out: one this cannot name is a patch it cannot read.
  if (name === null || !name.startsWith('b/')) throw new Error(`the patch names a file this cannot read, in commit ${sha.slice(0, 8)}`);
  return { path: name.slice(2), lines: [] };
}

/**
 * One commit's patch (`git show --format= -p -U0`) as `[{ path, lines: [[lineNumber, text], …] }]`, its ADDED lines only.
 * No text of the patch is ever put in an error: a line is content, and content can be a secret.
 */
export function parseDiff(text, { sha = '' } = {}) {
  const files = [];
  let file = null;
  let inHunk = false;
  let at = 0;
  // With -U0 every hunk line starts with +, - or \, so "diff --git " always starts a header.
  for (const line of String(text).split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && line.startsWith('+++ ')) {
      file = targetOf(line, sha);
      if (file) files.push(file);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHunk = true;
      at = Number(hunk[1]);
      continue;
    }
    if (inHunk && file && line.startsWith('+')) {
      file.lines.push([at, line.slice(1)]);
      at += 1;
    }
  }
  return files.filter((f) => f.lines.length);
}

/**
 * The commits between `mergeBase` and HEAD, merges left out, each one's patch read on its own; files past `maxBytes`
 * of added text are left out and counted in `cut`. `git(args)` returns stdout and throws on failure.
 */
export function stageCommits({ mergeBase, git, maxBytes = MAX_STAGED_BYTES, approvals = APPROVED_FIXTURES }) {
  checkApprovals(approvals);
  const shas = git(['rev-list', '--no-merges', `${mergeBase}..HEAD`])
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (!shas.every((sha) => SHA.test(sha))) throw new Error('git rev-list gave a line that is not a full commit id');
  let size = 0;
  let cut = 0;
  let redacted = 0;
  const commits = [];
  for (const sha of shas) {
    // The prefixes said, so a diff.noprefix or diff.mnemonicPrefix in someone's settings cannot change what is parsed.
    const patch = git(['-c', 'core.quotePath=false', 'show', '--format=', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '-M', '-p', '-U0', sha]);
    const files = parseDiff(patch, { sha }).filter((f) => {
      const spans = redactApproved(sha, f, approvals);
      const bytes = f.lines.reduce((n, [, text]) => n + Buffer.byteLength(text) + 1, 0);
      if (size + bytes > maxBytes) {
        cut += 1;
        return false;
      }
      size += bytes;
      redacted += spans;
      return true;
    });
    if (files.length) commits.push({ sha, files });
  }
  return { version: 1, base: mergeBase, commits, cut, redacted };
}

/** @returns {{ version: number, error?: string, ref?: string | null, base?: string, commits?: { sha: string, files: object[] }[], cut?: number, redacted?: number }} */
export function buildCommitsContext({ flagContext, git, maxBytes = MAX_STAGED_BYTES, approvals = APPROVED_FIXTURES }) {
  const mergeBase = flagContext?.base?.mergeBase;
  if (!mergeBase) return { version: 1, error: `no merge base to compare with${flagContext?.base?.error ? ` (${flagContext.base.error})` : ''}` };
  try {
    return { ref: flagContext.base.ref ?? null, ...stageCommits({ mergeBase, git, maxBytes, approvals }) };
  } catch (error) {
    return { version: 1, error: why(error) };
  }
}

export function checkCommitsContext(data, { approvals = APPROVED_FIXTURES } = {}) {
  if (data === null || typeof data !== 'object' || data.version !== 1) throw new Error(`${COMMITS_FILE} is not a commits context (version 1)`);
  if (typeof data.error === 'string') return { commits: null, cut: 0, redacted: 0, error: data.error };
  if (!Array.isArray(data.commits)) throw new Error(`${COMMITS_FILE} has no commits list`);
  for (const c of data.commits) {
    if (!SHA.test(String(c?.sha))) throw new Error(`${COMMITS_FILE} has a commit that is not a full commit id`);
    if (!Array.isArray(c.files)) throw new Error(`${COMMITS_FILE}: commit ${String(c.sha).slice(0, 8)} has no files list`);
    for (const f of c.files) {
      checkCommitFile(c.sha, f);
      if (f.lines.some(([, text]) => text === REDACTED_LINE) && !approvals.some((a) => a.commit === c.sha && a.path === f.path)) {
        throw new Error(`${COMMITS_FILE}: commit ${c.sha.slice(0, 8)} has a redaction in ${f.path} that no approved fixture names`);
      }
    }
  }
  const count = (n) => (Number.isInteger(n) && n > 0 ? n : 0);
  return { commits: data.commits, cut: count(data.cut), redacted: count(data.redacted), error: null };
}

function checkCommitFile(sha, f) {
  const parts = String(f?.path ?? '').split('/');
  if (typeof f?.path !== 'string' || !f.path || path.isAbsolute(f.path) || parts.some((p) => p === '..' || p === '.' || p === '')) {
    throw new Error(`${COMMITS_FILE}: commit ${sha.slice(0, 8)} has a file that is not a plain path below the root`);
  }
  if (!Array.isArray(f.lines) || !f.lines.every((l) => Array.isArray(l) && Number.isInteger(l[0]) && l[0] > 0 && typeof l[1] === 'string')) {
    throw new Error(`${COMMITS_FILE}: commit ${sha.slice(0, 8)} has lines that are not [number, text]`);
  }
}

export function readCommitsContext(root = ROOT) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, COMMITS_FILE), 'utf8');
  } catch {
    return null;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${COMMITS_FILE} is not JSON`);
  }
  return checkCommitsContext(data);
}

/** The commits written out as `<dir>/<commit>/<file>`, each added line at its line number, so a finding's line is the commit's. */
export function writeCommits(commits, dir) {
  let written = 0;
  for (const { sha, files } of commits) {
    for (const f of files) {
      const target = path.join(dir, sha, ...f.path.split('/'));
      const last = f.lines.reduce((n, [at]) => Math.max(n, at), 0);
      const out = new Array(last).fill('');
      for (const [at, text] of f.lines) out[at - 1] = text;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `${out.join('\n')}\n`);
      written += 1;
    }
  }
  return written;
}

/** gitleaks' JSON report as findings `{ rule, file, line }`; throws when it is not one, or a finding's value is not redacted. */
export function readReport(text, { label }) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`gitleaks (${label}) left a report that is not JSON`);
  }
  if (!Array.isArray(data)) throw new Error(`gitleaks (${label}) left a report that is not a list of findings`);
  return data.map((f, i) => {
    if (typeof f?.RuleID !== 'string' || !f.RuleID || typeof f.File !== 'string' || !f.File) throw new Error(`gitleaks (${label}): finding ${i} has no rule or no file`);
    if (f.Secret !== 'REDACTED') throw new Error(`gitleaks (${label}): finding ${i} is not redacted, so the report is not read`);
    return { rule: f.RuleID, file: f.File, line: Number.isInteger(f.StartLine) && f.StartLine > 0 ? f.StartLine : undefined };
  });
}

/** The tree scan's settings: .gitleaks.toml, then runFiles() appended (gitleaks 8.30.1's `[extend]` drops allowlists). */
export function treeConfig(text, files = runFiles()) {
  return [
    String(text).replace(/\n*$/, ''),
    '',
    `# Added by ${systemPrefix()}ci/static/gitleaks.mjs for the tree scan alone (#673).`,
    '[[allowlists]]',
    `description = "What the cloud run's tree holds that git does not (runFiles in ${systemPrefix()}ci/static/gitleaks.mjs)."`,
    'paths = [',
    ...files.map((p) => `  '''${p}''',`),
    ']',
    '',
  ].join('\n');
}

async function scanDir(ctx, { cwd, label, config, ignoreFile = null }) {
  const out = path.join(ctx.tmp, `${label.replace(/\W+/g, '-')}.json`);
  const args = ['dir', '.', '--config', config, ...COMMON, '--report-path', out, ...(ignoreFile ? ['--gitleaks-ignore-path', ignoreFile] : [])];
  const { code, signal } = await ctx.exec('gitleaks', args, { cwd });
  // Not its error stream: gitleaks' words stay out of the kept reason.
  if (code !== 0) throw new Error(`gitleaks (${label}) exited ${code === null ? `on ${signal}` : code}`);
  let text;
  try {
    text = fs.readFileSync(out, 'utf8');
  } catch {
    throw new Error(`gitleaks (${label}) left no report`);
  }
  return readReport(text, { label });
}

/**
 * A folder no checkout holds, by `config` alone: no `.gitleaksignore` is read (move/publish.mjs, #1970).
 * @param {{ dir: string, config: string, tmp: string, bin?: string }} o @returns {{ rule: string, file: string, line?: number }[]}
 */
export function scanFolder({ dir, config, tmp, bin = process.env.GITLEAKS_BIN || 'gitleaks' }) {
  const out = path.join(tmp, 'folder.json');
  const r = spawnSync(bin, ['dir', '.', '--config', config, ...COMMON, '--report-path', out, '--gitleaks-ignore-path', tmp], { cwd: dir, stdio: 'ignore', timeout: 600_000 });
  if (r.error || r.status !== 0) throw new Error(`gitleaks (the folder) ${r.error ? `did not start (${bin}: ${r.error.message})` : `exited ${r.status ?? r.signal}`}`);
  if (!fs.existsSync(out)) throw new Error('gitleaks (the folder) left no report');
  return readReport(fs.readFileSync(out, 'utf8'), { label: 'the folder' }).map((f) => ({ ...f, file: path.relative(dir, path.resolve(dir, f.file)).split(path.sep).join('/') }));
}

/** In a checkout (a local run): the files git ignores, which a cloud run never has, out of the tree's findings. */
async function notIgnored(ctx, findings) {
  if (!findings.length || !fs.existsSync(path.join(ctx.root, '.git'))) return findings;
  const files = [...new Set(findings.map((f) => f.file))];
  const { code, stdout } = await ctx.exec('git', ['check-ignore', '--stdin', '-z'], { input: `${files.join('\0')}\0` });
  if (code !== 0 && code !== 1) throw new Error(`git check-ignore exited ${code}`);
  const ignored = new Set(stdout.split('\0').filter(Boolean));
  return findings.filter((f) => !ignored.has(f.file));
}

/** @param {string} configText @param {string | null} ignoreText null: no .gitleaksignore @returns {{ rule: string, severity?: string, file: string, line?: number }[]} */
function unreasoned(configText, ignoreText) {
  const findings = unreasonedAllowlists(configText).map((line) => ({ rule: UNREASONED, severity: 'error', file: CONFIG_FILE, line }));
  if (ignoreText !== null) for (const line of unreasonedIgnores(ignoreText)) findings.push({ rule: UNREASONED, severity: 'error', file: IGNORE_FILE, line });
  return findings;
}

function commitFindings(list, copy) {
  return list.flatMap((f) => {
    const cut = f.file.indexOf('/');
    const sha = f.file.slice(0, cut);
    if (cut <= 0 || !SHA.test(sha)) throw new Error('gitleaks (the commits) named a file outside every commit');
    return inCopy(f.file.slice(cut + 1), copy) ? [] : [{ rule: f.rule, file: `${sha.slice(0, 8)}:${f.file.slice(cut + 1)}`, line: f.line }];
  });
}

const metricsOf = (commits, context) => ({ commits: commits?.length ?? 0, 'commits-known': commits === null ? 0 : 1, 'files-cut': context?.cut ?? 0, redacted: context?.redacted ?? 0 });

/** The scan with the commits handed in (checkCommitsContext's, or null): run()'s work, which the tests call directly. */
export async function scan(ctx, commitsContext, { copy = copyPrefix() } = {}) {
  const config = path.join(ctx.root, CONFIG_FILE);
  if (!fs.existsSync(config)) throw new Error(`${CONFIG_FILE} is not at the repository's root`);
  const configText = fs.readFileSync(config, 'utf8');
  const ignorePath = path.join(ctx.root, IGNORE_FILE);
  const ignoreText = fs.existsSync(ignorePath) ? fs.readFileSync(ignorePath, 'utf8') : null;
  const findings = unreasoned(configText, ignoreText);

  const commits = commitsContext?.commits ?? null;
  const commitsDir = path.join(ctx.tmp, 'commits');
  let commitsIgnore = null;
  if (commits?.length) {
    writeCommits(commits, commitsDir);
    commitsIgnore = path.join(ctx.tmp, 'commits.gitleaksignore');
    fs.writeFileSync(commitsIgnore, `${ignoresForCommits(ignoreText ?? '').join('\n')}\n`);
  }

  const treeToml = path.join(ctx.tmp, 'tree.gitleaks.toml');
  fs.writeFileSync(treeToml, treeConfig(fs.readFileSync(config, 'utf8'), runFiles(undefined, copy)));
  const [tree, inCommits] = await Promise.all([
    scanDir(ctx, { cwd: '.', label: 'the tree', config: treeToml, ignoreFile: ignoreText !== null ? ignorePath : null }).then((list) => notIgnored(ctx, list)),
    commits?.length ? scanDir(ctx, { cwd: commitsDir, label: 'the commits', config, ignoreFile: commitsIgnore }) : Promise.resolve([]),
  ]);
  for (const f of tree) findings.push({ rule: f.rule, file: ctx.rel(f.file), line: f.line });
  findings.push(...commitFindings(inCommits, copy));

  const { stdout } = await ctx.exec('gitleaks', ['version']);
  return {
    version: stdout.trim() || null,
    findings,
    metrics: metricsOf(commits, commitsContext),
  };
}

async function localCommits(root) {
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  try {
    const { collect } = await import('../flag-context.mjs');
    const context = buildCommitsContext({ flagContext: collect({ cwd: root, withApprovals: false }), git: gitIn(root) });
    return context.error ? null : checkCommitsContext(context);
  } catch {
    return null;
  }
}

export async function run(ctx) {
  const uploaded = readCommitsContext(ctx.root);
  const commits = uploaded?.commits ? uploaded : ((await localCommits(ctx.root)) ?? uploaded);
  return scan(ctx, commits);
}

const gitIn = (cwd) => (args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });

/**
 * The whole history by hand, every pushed branch and tag, redacted: prints each new finding's rule and fingerprint.
 * @param {{ root?: string, bin?: string, logOpts?: string, tmp?: string, log?: (line: string) => void, exec?: Function }} options
 */
export function history({ root = ROOT, bin = process.env.GITLEAKS_BIN || 'gitleaks', logOpts = HISTORY_LOG_OPTS, tmp, log = console.log, exec = execFileSync } = {}) {
  const out = path.join(tmp, 'history.json');
  const ignore = path.join(root, IGNORE_FILE);
  const args = ['git', '.', '--config', path.join(root, CONFIG_FILE), ...COMMON, '--report-path', out, `--log-opts=${logOpts}`, ...(fs.existsSync(ignore) ? ['--gitleaks-ignore-path', ignore] : [])];
  exec(bin, args, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], timeout: 600_000 });
  const data = JSON.parse(fs.readFileSync(out, 'utf8'));
  if (!Array.isArray(data)) throw new Error('gitleaks left a report that is not a list of findings');
  for (const f of data) {
    if (f?.Secret !== 'REDACTED') throw new Error('gitleaks left a finding that is not redacted: the report is not read');
    log(`!! ${f.RuleID}  ${f.Fingerprint}`);
  }
  log(`== gitleaks over the history (${logOpts}): ${data.length} new finding${data.length === 1 ? '' : 's'}`);
  return data.length;
}

function flag(argv, name) {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

async function main(argv) {
  const usage = `node ${systemPrefix()}ci/static/gitleaks.mjs --stage --flag-context <file> --out <file> | --history [--log-opts "<git log options>"]`;
  if (argv[0] === '--stage') return stage(argv, usage);
  if (argv[0] === '--history') return historyScan(argv);
  console.error(usage);
  return 2;
}

function stage(argv, usage) {
  const flagFile = flag(argv, '--flag-context');
  const outFile = flag(argv, '--out');
  if (!flagFile || !outFile) {
    console.error(`--stage needs --flag-context <file> and --out <file>\n${usage}`);
    return 2;
  }
  let flagContext = null;
  try {
    flagContext = JSON.parse(fs.readFileSync(flagFile, 'utf8'));
  } catch {
    // No flag context: the context below says there is no merge base.
  }
  const context = buildCommitsContext({ flagContext, git: gitIn(ROOT) });
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(context));
  console.log(
    context.error
      ? `== gitleaks: the branch's commits are not known (${context.error}): the tree is still scanned`
      : `== gitleaks: ${context.commits.length} commit${context.commits.length === 1 ? '' : 's'} to scan against ${context.ref ?? context.base.slice(0, 8)}${context.cut ? `, ${context.cut} file${context.cut === 1 ? '' : 's'} left out for size` : ''}${context.redacted ? `, redacted: ${context.redacted} (approved fixtures)` : ''}`
  );
  return 0;
}

function historyScan(argv) {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'gitleaks-history-'));
  try {
    return history({ tmp, logOpts: flag(argv, '--log-opts') ?? HISTORY_LOG_OPTS }) ? 1 : 0;
  } catch (error) {
    console.error(`!! the history scan did not run: ${why(error)}`);
    return 2;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
