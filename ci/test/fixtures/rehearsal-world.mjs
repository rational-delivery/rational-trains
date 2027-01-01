// The setup rehearsal's world of stand-ins, shared by its test files: gh over local bare repositories and their releases,
// claude in scratch profiles, crontab and systemctl, and the clone's own tools.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COMMIT } from './gh-answers.mjs';
import { copySystem } from './product.mjs';
import { alias } from '../../reach-trace.mjs';
import { MACHINE_NAMES, OLD_MACHINE_NAMES, STATE_HOME } from '../../../lib/settings.mjs';
import { IGNORE_LINE, PINNED_START_SINCE } from '../../../lib/pin.mjs';
import { systemRoot } from '../../../lib/system-root.mjs';
import { buildArtifact } from '../../../train/release-artifact.mjs';
import { CHANGELOG_START } from '../../../train/setup/bootstrap.mjs';
import { main, rehearsalIo, STATE } from '../../../train/setup/rehearsal.mjs';
import { layMachines, profileEnv } from '../../../train/setup/rehearsal-machine.mjs';
import { PREFIX } from '../../../train/setup/rehearsal-repos.mjs';
import { DISPOSABLE } from '../../../train/uninstall.mjs';

export const OWNER = 'example-person';
export const PROJECT = 'example-person-rehearsal';
export const DATE = '2026-11-06';
/** The system's own repository, whose published releases are N. */
export const FACTORY = 'example-owner/example-system';
export const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-rehearsal-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

export const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** The system at 0.1.0, one commit tagged, as a checkout of it holds it. */
export const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
const MANIFEST = JSON.parse(fs.readFileSync(path.join(systemRoot(), '.claude-plugin', 'plugin.json'), 'utf8'));
/** @param {string} at @param {string} version */
const release = (at, version) => {
  fs.writeFileSync(path.join(at, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(at, '.claude-plugin', 'plugin.json'), `${JSON.stringify({ ...MANIFEST, version }, null, 2)}\n`);
  const log = path.join(at, 'CHANGELOG.md');
  fs.writeFileSync(log, `${CHANGELOG_START}\n## ${version} — 2026-11-01\n\n- **${version}** (#1).\n${fs.readFileSync(log, 'utf8').replace(CHANGELOG_START, '')}`);
};
fs.mkdirSync(path.join(SYSTEM, '.claude-plugin'), { recursive: true });
fs.copyFileSync(path.join(systemRoot(), '.claude-plugin', 'marketplace.json'), path.join(SYSTEM, '.claude-plugin', 'marketplace.json'));
fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), CHANGELOG_START);
release(SYSTEM, '0.1.0');
git(SYSTEM, 'init', '-q', '-b', 'main');
git(SYSTEM, 'add', '-A');
git(SYSTEM, 'commit', '-qm', '0.1.0');
git(SYSTEM, 'tag', '-a', 'v0.1.0', '-m', '0.1.0');

/** @type {Map<string, { candidate: string, n: string, pre: string, line?: { version: string, artifact: string } }>} */
const built = new Map();
/**
 * The candidate, at `next` (0.3.0) as a release PR's head is, over the system's `n` (0.2.0), whose real artifact N is, and 0.1.0's,
 * the walk's pre-bridge; `line`, a release tagged before `n` with its own artifact, the last of the line before (#1983).
 */
export function candidate(n = '0.2.0', next = '0.3.0', line = '') {
  const key = `${n === '0.2.0' ? '' : `-${n}`}${line && `-${line}`}`;
  const had = built.get(key);
  if (had) return had;
  const at = alias(path.join(dir, `candidate${key}`));
  git(dir, 'clone', '-q', SYSTEM, at);
  for (const version of [...(line ? [line] : []), n, next]) {
    release(at, version);
    git(at, 'commit', '-qam', version);
    if (version !== next) git(at, 'tag', '-a', `v${version}`, '-m', version);
  }
  const [artifact, pre] = [path.join(dir, `n-artifact${key}`), path.join(dir, 'pre-artifact')];
  buildArtifact({ tag: `v${n}`, out: artifact, from: at });
  if (!fs.existsSync(pre)) buildArtifact({ tag: 'v0.1.0', out: pre, from: SYSTEM });
  const last = line ? { version: line, artifact: path.join(dir, `line-artifact${key}`) } : undefined;
  if (last) buildArtifact({ tag: `v${line}`, out: last.artifact, from: at });
  built.set(key, { candidate: at, n: artifact, pre, ...(last ? { line: last } : {}) });
  return /** @type {{ candidate: string, n: string, pre: string, line?: { version: string, artifact: string } }} */ (built.get(key));
}

/** `FACTORY`'s v`n` published with its artifact, `from`'s tag and the files `artifact` holds, v0.1.0 with its own, and `line`'s release with its own. @param {ReturnType<typeof world>} w */
export function published(w, { n = '0.2.0', from = candidate().candidate, artifact = candidate().n, line = /** @type {{ version: string, artifact: string } | undefined} */ (undefined) } = {}) {
  const bare = alias(path.join(w.hub, `${FACTORY}.git`), { urls: [`github.com/${FACTORY}`, `github.com:${FACTORY}`] });
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  git(from, 'push', '-q', '-f', bare, `refs/tags/v${n}`, 'refs/tags/v0.1.0', ...(line ? [`refs/tags/v${line.version}`] : []));
  fs.cpSync(artifact, path.join(w.hub, `${FACTORY}.releases`, `v${n}`), { recursive: true });
  fs.cpSync(candidate().pre, path.join(w.hub, `${FACTORY}.releases`, 'v0.1.0'), { recursive: true });
  if (line) fs.cpSync(line.artifact, path.join(w.hub, `${FACTORY}.releases`, `v${line.version}`), { recursive: true });
}

const GH = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path'); const { execFileSync } = require('node:child_process');
const hub = process.env.STANDIN_HUB; const a = process.argv.slice(2);
fs.appendFileSync(path.join(hub, 'calls.log'), 'gh ' + a.join(' ') + '\\n');
const opt = (n) => a[a.indexOf(n) + 1]; const bare = (full) => path.join(hub, full + '.git'); const rel = (full, tag) => path.join(hub, full + '.releases', tag);
const done = (out = '') => { process.stdout.write(out); process.exit(0); };
if (a[0] === 'repo' && a[1] === 'create') { if (fs.existsSync(bare(a[2]))) { console.error('already exists'); process.exit(1); } execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare(a[2])]); done(); }
const unlisted = [].concat(JSON.parse(fs.readFileSync(path.join(hub, 'world.json'), 'utf8')).unlisted ?? []);
if (a[0] === 'repo' && a[1] === 'list') done(JSON.stringify(fs.readdirSync(path.join(hub, a[2]), { throwIfNoEntry: false }) ? fs.readdirSync(path.join(hub, a[2])).filter((f) => f.endsWith('.git') && !unlisted.includes(f.slice(0, -4))).map((f) => ({ name: f.slice(0, -4) })) : []));
if (a[0] === 'repo' && a[1] === 'view' && !fs.existsSync(bare(a[2]))) { console.error("GraphQL: Could not resolve to a Repository with the name '" + a[2] + "'. (repository)"); process.exit(1); }
if (a[0] === 'repo' && a[1] === 'view') done(JSON.stringify({ name: path.basename(a[2]) }) + '\\n');
if (a[0] === 'repo' && a[1] === 'delete' && !fs.existsSync(bare(a[2]))) { console.error('GraphQL: Could not resolve to a Repository with the name ' + a[2] + '.'); process.exit(1); }
if (a[0] === 'repo' && a[1] === 'delete' && [true, path.basename(a[2])].some((x) => [].concat(JSON.parse(fs.readFileSync(path.join(hub, 'world.json'), 'utf8')).refuseDelete ?? []).includes(x))) { console.error('HTTP 403: Must have admin rights to Repository. (https://api.github.com/repos/' + a[2] + ')'); console.error('This API operation needs the "delete_repo" scope. To request it, run:  gh auth refresh -h github.com -s delete_repo'); process.exit(1); }
if (a[0] === 'repo' && a[1] === 'delete') { fs.rmSync(bare(a[2]), { recursive: true }); done(); }
if (a[0] === 'issue' && a[1] === 'create') { const f = bare(opt('--repo')) + '.issues'; const n = (Number(fs.readFileSync(f, { encoding: 'utf8', flag: 'a+' }) || 0)) + 1; fs.writeFileSync(f, String(n)); fs.appendFileSync(f + '.titles', JSON.stringify({ number: n, title: opt('--title'), body: fs.readFileSync(0, 'utf8') }) + '\\n'); done('https://github.com/' + opt('--repo') + '/issues/' + n + '\\n'); }
const issuesOf = (full) => { const f = bare(full) + '.issues.titles'; return { f, all: fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\\n').map((l) => JSON.parse(l)) : [] }; };
if (a[0] === 'issue' && a[1] === 'list') done(JSON.stringify(issuesOf(opt('--repo')).all.map(({ number, title }) => ({ number, title }))));
if (a[0] === 'issue' && a[1] === 'edit') { const { f, all } = issuesOf(opt('--repo')); const body = fs.readFileSync(0, 'utf8'); fs.writeFileSync(f, all.map((i) => JSON.stringify(String(i.number) === a[2] ? { ...i, body } : i)).join('\\n') + '\\n'); done(); }
const viewed = a[0] === 'issue' && a[1] === 'view' && issuesOf(opt('--repo')).all.find((i) => i.number === Number(a[2]));
if (viewed) done(JSON.stringify({ ...viewed, state: 'OPEN', url: 'https://github.com/' + opt('--repo') + '/issues/' + viewed.number }));
const asked = a[0] === 'api' && a[1] === 'graphql' && /repository\\(owner: "([^"]+)", name: "([^"]+)"\\) \\{ issue\\(number: (\\d+)\\)/.exec(a.find((x) => x.startsWith('query=')) ?? '');
const one = asked && issuesOf(asked[1] + '/' + asked[2]).all.find((i) => i.number === Number(asked[3]));
if (one) done(JSON.stringify({ data: { repository: { issue: { ...one, id: 'I_' + one.number, state: 'OPEN', repository: { nameWithOwner: asked[1] + '/' + asked[2] }, subIssues: { nodes: [] } } } } }));
if (a[0] === 'api' && /^repos\\/.+\\/issues\\/\\d+$/.test(a[1])) done(a[1].split('/').at(-1) + '\\n');
if (a[0] === 'api' && a[1] === '-X' && /\\/sub_issues$/.test(a[3])) done('{}');
const labels = bare(opt('--repo') ?? '') + '.labels'; const wanted = (a[1] === '--paginate' ? a[2] : a[1]) ?? ''; const milestones = wanted.replace(/^repos\\/(.+)\\/milestones.*$/, (_, r) => bare(r) + '.milestones');
if (a[0] === 'label' && a[1] === 'list') done(JSON.stringify(fs.existsSync(labels) ? fs.readFileSync(labels, 'utf8').split('\\n').filter(Boolean).map((name) => ({ name })) : []));
if (a[0] === 'label' && a[1] === 'create') { fs.appendFileSync(labels, a[2] + '\\n'); done(); }
if (a[0] === 'api' && /milestones/.test(a[1]) && a.includes('-f')) { fs.writeFileSync(milestones, '1'); done('{}'); }
if (a[0] === 'api' && a[1] === '--paginate' && /milestones/.test(wanted)) done(fs.existsSync(milestones) ? JSON.stringify({ title: 'Phase 1', dueOn: null }) + '\\n' : '');
if (a[0] === 'api' && /milestones/.test(a[1])) done(a.includes('length') ? (fs.existsSync(milestones) ? '1' : '0') + '\\n' : '{}');
if (a[0] === 'api' && /^repos\\/[^/]+\\/[^/]+$/.test(a[1]) && !a.includes('--jq')) { const [, login, name] = a[1].split('/'); done(JSON.stringify({ owner: { login, type: 'User' }, name, html_url: 'https://github.com/' + login + '/' + name, visibility: 'private' })); }
if (a[0] === 'api' && /^repos\\/[^/]+\\/[^/]+$/.test(a[1])) done(a[1].slice(6) + '\\n');
if (a[0] === 'api' && a[1] === 'user') done(a.includes('--jq') ? process.env.STANDIN_OWNER + '\\n' : JSON.stringify({ id: 7, login: process.env.STANDIN_OWNER }));
if (a[0] === 'api' && /\\/commits\\/refs\\/tags\\//.test(a[1])) { const [, full, tag] = /^repos\\/(.+)\\/commits\\/refs\\/tags\\/(.+)$/.exec(a[1]); done(JSON.stringify({ sha: execFileSync('git', ['--git-dir', bare(full), 'rev-parse', tag + '^{commit}'], { encoding: 'utf8' }).trim(), ...${JSON.stringify(COMMIT)} })); }
if (a[0] === 'release' && a[1] === 'list') { const d = path.join(hub, opt('--repo') + '.releases'); done(JSON.stringify(fs.existsSync(d) ? fs.readdirSync(d).map((tagName) => ({ tagName })) : [])); }
if (a[0] === 'release' && ['view', 'download'].includes(a[1]) && !fs.existsSync(rel(opt('--repo'), a[2]))) { console.error('release not found'); process.exit(1); }
if (a[0] === 'release' && a[1] === 'view') done(JSON.stringify({ isDraft: false, isImmutable: true, assets: fs.readdirSync(rel(opt('--repo'), a[2])).map((name) => ({ name })) }));
if (a[0] === 'release' && a[1] === 'download') { const want = a.filter((_, i) => a[i - 1] === '--pattern'); fs.mkdirSync(opt('--dir'), { recursive: true }); for (const f of fs.readdirSync(rel(opt('--repo'), a[2])).filter((f) => !want.length || want.includes(f))) fs.copyFileSync(path.join(rel(opt('--repo'), a[2]), f), path.join(opt('--dir'), f)); done(); }
if (a[0] === 'release' && a[1] === 'create') { const d = rel(opt('--repo'), a[2]); fs.mkdirSync(d, { recursive: true }); for (const f of a.slice(3).filter((x, i, all) => !x.startsWith('--') && !['--repo', '--title', '--notes'].includes(all[i - 1]))) fs.copyFileSync(f, path.join(d, path.basename(f))); done(); }
const scopes = JSON.parse(fs.readFileSync(path.join(hub, 'world.json'), 'utf8')).ghScopes;
if (a[0] === 'auth' && a[1] === 'status' && scopes) { console.error('github.com\\n  ✓ Logged in to github.com account ' + process.env.STANDIN_OWNER + ' (keyring)\\n  - Token scopes: ' + scopes); process.exit(0); }
const prs = path.join(hub, 'prs.json'); const pulls = () => (fs.existsSync(prs) ? JSON.parse(fs.readFileSync(prs, 'utf8')) : null);
if (a[0] === 'pr' && a[1] === 'create') { const all = pulls() ?? []; all.push({ number: all.length + 1, repo: opt('--repo'), head: opt('--head'), headRefOid: execFileSync('git', ['--git-dir', bare(opt('--repo')), 'rev-parse', opt('--head')], { encoding: 'utf8' }).trim(), state: 'OPEN', mergeCommit: null }); fs.writeFileSync(prs, JSON.stringify(all)); done('https://github.com/' + opt('--repo') + '/pull/' + all.length + '\\n'); }
if (a[0] === 'pr' && a[1] === 'list' && pulls()) done(JSON.stringify(pulls().filter((p) => p.repo === opt('--repo') && p.head === opt('--head') && [p.state.toLowerCase(), 'all'].includes(opt('--state')))));
if (a[0] === 'pr' && a[1] === 'merge' && pulls()) {
  const all = pulls(); const p = all.find((x) => x.repo === opt('--repo') && [x.head, String(x.number)].includes(a[2]) && x.state === 'OPEN'); if (!p) { console.error('no open pull request for ' + a[2]); process.exit(1); }
  const tmp = fs.mkdtempSync(path.join(hub, 'merge-')); const g = (...x) => execFileSync('git', ['-C', tmp, ...x], { encoding: 'utf8' }).trim();
  execFileSync('git', ['clone', '-q', bare(p.repo), tmp]); g('merge', '-q', '--no-ff', 'origin/' + p.head, '-m', 'Merge pull request #' + p.number); g('push', '-q', 'origin', 'HEAD:main');
  Object.assign(p, { state: 'MERGED', mergeCommit: { oid: g('rev-parse', 'HEAD') } }); fs.rmSync(tmp, { recursive: true }); fs.writeFileSync(prs, JSON.stringify(all)); done();
}
console.error('the stand-in gh has no ' + a.join(' ')); process.exit(1);
`;
const CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path'); const { execFileSync } = require('node:child_process');
const hub = process.env.STANDIN_HUB; const a = process.argv.slice(2); const dir = process.env.CLAUDE_CONFIG_DIR; const home = process.env.HOME;
fs.appendFileSync(path.join(hub, 'calls.log'), 'claude ' + a.join(' ') + ' in ' + path.basename(process.cwd()) + ' as ' + path.basename(home) + '\\n');
if (!dir || path.dirname(dir) !== home || home === path.join(hub, '..', 'home') || Object.keys(process.env).some((k) => /^ANTHROPIC|^CLAUDE_CODE/.test(k))) { console.error('the stand-in claude runs only in an isolated profile'); process.exit(9); }
const w = JSON.parse(fs.readFileSync(path.join(hub, 'world.json'), 'utf8'));
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\\n'); };
const known = path.join(dir, 'plugins', 'known_marketplaces.json'); const installed = path.join(dir, 'plugins', 'installed_plugins.json');
const settings = path.join('.claude', 'settings.json'); const key = 'rational-trains@rational-delivery';
const local = path.join('.claude', 'settings.local.json'); const scope = a.includes('--scope') ? a[a.indexOf('--scope') + 1] : 'project';
const skillsOf = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((n) => fs.existsSync(path.join(d, n, 'SKILL.md'))) : []);
if (w.leak) write(path.join(hub, '..', 'home', '.claude', 'settings.json'), { leaked: true });
if (a.slice(0, 3).join(' ') === 'plugin marketplace add') {
  const gh = /^([\\w.-]+\\/[\\w.-]+)(?:@(\\S+))?$/.exec(a[3]); if (!gh) fs.writeFileSync(path.join(hub, 'marketplace'), a[3]);
  const served = gh && !fs.existsSync(path.join(hub, gh[1] + '.git')) && fs.existsSync(path.join(hub, 'marketplace'));
  write(known, { 'rational-delivery': { source: served ? { source: 'directory', path: fs.readFileSync(path.join(hub, 'marketplace'), 'utf8') } : gh ? { source: 'github', repo: gh[1], ...(gh[2] ? { ref: gh[2] } : {}) } : { source: 'directory', path: a[3] } } }); process.exit(0);
}
if (a.slice(0, 3).join(' ') === 'plugin marketplace update') process.exit(0);
if (a.slice(0, 3).join(' ') === 'plugin marketplace remove') { if (w.marketplaceFails) { console.error('could not remove it'); process.exit(1); } const k = read(known, {}); delete k[a[3]]; write(known, k); process.exit(0); }
if (a[0] === 'plugin' && a[1] === 'uninstall' && scope === 'local') { const l = read(local, {}); delete l.enabledPlugins?.[key]; write(local, l); }
if (a[0] === 'plugin' && a[1] === 'uninstall') { for (const p of [installed, ...(w.keepsData ? [] : [path.join(dir, 'plugins', 'data', 'rational-trains-rational-delivery')])]) fs.rmSync(p, { recursive: true, force: true }); process.exit(0); }
const trusted = read(path.join(dir, '.claude.json'), {}).projects?.[fs.realpathSync('.')]?.hasTrustDialogAccepted === true;
if (a[0] === 'plugin' && (a[1] === 'install' || a[1] === 'update')) {
  const registered = read(settings, {}).extraKnownMarketplaces?.['rational-delivery']?.source;
  const m = read(known, {})['rational-delivery']?.source; if (!m || (w.noFetch && path.basename(home) === 'teammate')) { console.error('no marketplace rational-delivery'); process.exit(1); }
  const [src, ref] = m.source === 'github' ? [path.join(hub, m.repo + '.git'), m.ref ?? 'HEAD'] : [m.path, registered?.ref];
  const version = (path.basename(home) === 'teammate' && w.teammateVersion) || (w.pluginVersion ?? (ref ? JSON.parse(execFileSync('git', ['-C', src, 'show', ref + ':.claude-plugin/plugin.json'], { encoding: 'utf8' })).version : read(path.join(src, '.claude-plugin', 'plugin.json'), {}).version));
  const at = path.join(dir, 'plugins', 'cache', 'rational-delivery', 'rational-trains', version);
  fs.mkdirSync(at, { recursive: true });
  if (ref) execFileSync('tar', ['-x', '-C', at], { input: execFileSync('git', ['-C', src, 'archive', ref], { maxBuffer: 1 << 30 }) });
  else fs.cpSync(src, at, { recursive: true, filter: (s) => path.basename(s) !== '.git' });
  write(path.join(at, '.claude-plugin', 'plugin.json'), { ...read(path.join(at, '.claude-plugin', 'plugin.json'), {}), name: 'rational-trains', version });
  // A plugin from before the pointers (#2867): its entry lists none.
  if (w.texts) { const file = path.join(at, '.claude-plugin', 'marketplace.json'); const m = read(file, {}); for (const p of m.plugins) delete p.skills; write(file, m); }
  const boot = path.join(at, 'train', 'setup', 'bootstrap.mjs'); if (w.oldBootstrap && fs.existsSync(boot)) fs.writeFileSync(boot, fs.readFileSync(boot, 'utf8').replace('dirty.ok && pluginSettingsAlone(root, dirty.out)', 'false'));
  // A local scope's file, which Claude Code has git ignore.
  if (a[1] === 'install' && scope === 'local') { const l = read(local, {}); write(local, { ...l, enabledPlugins: { ...l.enabledPlugins, [key]: true } }); fs.appendFileSync(path.join('.git', 'info', 'exclude'), local + '\\n'); }
  else if (a[1] === 'install') { const { enabledPlugins: on, extraKnownMarketplaces: market, ...s } = read(settings, {}); write(settings, { ...s, enabledPlugins: { ...on, [key]: true }, ...(market ? { extraKnownMarketplaces: market } : {}), ...(w.teammateAdds && path.basename(home) === 'teammate' ? { added: true } : {}) }); }
  write(installed, { version: 2, plugins: { [key]: [{ scope, installPath: at, version, projectPath: fs.realpathSync('.') }] } });
  process.exit(0);
}
if (a[0] === 'plugin' && a[1] === 'list') { console.log(JSON.stringify(Object.entries(read(installed, { plugins: {} }).plugins).flatMap(([id, es]) => es.map((e) => ({ id, enabled: true, ...e }))))); process.exit(0); }
if (a[0] === 'plugin' && a[1] === 'validate') { const r = w.validate?.[read(path.join(a.at(-1), '.claude-plugin', 'plugin.json'), {}).version] ?? { status: 0, text: '✔ Validation passed' }; console.log(r.text.replaceAll('<root>', a.at(-1))); process.exit(r.status); }
if (a[0] === '-p') {
  const s = read(settings, {}); const o = s.skillOverrides ?? {};
  const entry = read(installed, { plugins: {} }).plugins[key]?.find((e) => e.projectPath === fs.realpathSync('.'));
  const loads = trusted && Boolean(entry) && s.enabledPlugins?.[key] === true && Boolean(s.extraKnownMarketplaces?.['rational-delivery']);
  const skills = [...skillsOf('.claude/skills').filter((n) => o[n] !== 'off'), ...(loads ? skillsOf('rational-trains/skills') : []).filter((n) => (o['rational-trains:' + n] ?? o[n]) !== 'off').map((n) => 'rational-trains:' + n)];
  console.log(JSON.stringify({ type: 'system', subtype: 'init', skills, plugins: loads ? [{ name: 'rational-trains', source: key, version: entry.version }] : [] }));
  console.error('Not logged in'); process.exit(1);
}
console.error('the stand-in claude has no ' + a.join(' ')); process.exit(1);
`;
// The owner's own: each call logged in owner.log, which a release check only reads (#1063).
const CRONTAB = `#!/bin/sh\necho "crontab $*" >>"$STANDIN_HUB/owner.log"\nif [ "$1" = - ]; then cat >"$STANDIN_HUB/crontab"; exit 0; fi\n[ -f "$STANDIN_HUB/crontab" ] || { echo "no crontab for you" >&2; exit 1; }\ncat "$STANDIN_HUB/crontab"\n`;
const SYSTEMCTL = `#!/bin/sh\necho "systemctl $*" >>"$STANDIN_HUB/owner.log"\nif [ "$2" = disable ]; then [ ! -f "$STANDIN_HUB/enabled" ] || { grep -vx "$4" "$STANDIN_HUB/enabled" >"$STANDIN_HUB/enabled.next"; mv "$STANDIN_HUB/enabled.next" "$STANDIN_HUB/enabled"; }; exit 0; fi\ngrep -qx "$3" "$STANDIN_HUB/enabled" 2>/dev/null\n`;
const LAUNCHCTL = `#!/bin/sh\necho "launchctl $*" >>"$STANDIN_HUB/owner.log"\nexit 1\n`;
const TOOLS = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto'); const { execFileSync, spawnSync } = require('node:child_process');
const hub = process.env.STANDIN_HUB; const [rel, ...a] = process.argv.slice(2);
const w = JSON.parse(fs.readFileSync(path.join(hub, 'world.json'), 'utf8'));
fs.appendFileSync(path.join(hub, 'calls.log'), rel + ' ' + a.join(' ') + '\\n');
fs.appendFileSync(path.join(hub, 'homes.log'), rel + (a.includes('--only') ? ' --only' : '') + ' ' + process.env.HOME + ' ' + process.env.CLAUDE_CONFIG_DIR + '\\n');
const name = path.basename(process.cwd()); const say = (o) => console.log(typeof o === 'string' ? o : JSON.stringify(o, null, 2));
const root = path.join(process.env.HOME, process.env.STANDIN_STATE_HOME); const stateOf = (n) => path.join(root, 'deployments', n);
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const scheduled = (tab, n) => ['${OLD_MACHINE_NAMES.dispatcher}-' + n + '/', '${MACHINE_NAMES.dispatcher}-' + n + ' '].some((x) => tab.includes(x));
const cron = () => scheduled(spawnSync('crontab', ['-l'], { encoding: 'utf8' }).stdout, name);
// The product's rational-trains.pin, and what it names.
const pinned = (key) => (fs.existsSync('rational-trains.pin') ? new RegExp('^' + key + '=(?:v|sha256:)?(.*)$', 'm').exec(fs.readFileSync('rational-trains.pin', 'utf8'))[1] : null);
const hubGit = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.file://' + hub + '/.insteadOf', GIT_CONFIG_VALUE_0: 'https://github.com/' };
const timer = () => spawnSync('systemctl', ['--user', 'is-enabled', '${OLD_MACHINE_NAMES.watchdog}@' + name + '.timer']).status === 0;
const isolated = fs.existsSync(path.join(process.env.HOME, '.local', 'bin', 'crontab'));
const json =(f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const step = (id, lines, commands = []) => ({ id, status: lines.some((l) => l.mark === '❌') ? 1 : 0, lines, commands });
const kept = json(path.join(hub, name + '.answers'));
if (rel === 'train/setup/wizard.mjs' && a.includes('--plan')) {
  const asked = (names) => names.filter((n) => !(n in kept) && !(w.noGcloud && n === 'deployment.journal')).map((n) => ({ name: n }));
  say({ steps: [{ id: 'machine', facts: { cloud: !w.noGcloud }, questions: [] }, { id: 'deployment', questions: asked(['deployment.RT_DEPLOYMENT', 'deployment.journal', 'deployment.RT_GCP_PROJECT']) }, { id: 'telemetry', questions: asked(['telemetry.sync']) }, { id: 'plugin', questions: asked(['plugin.register']) }, { id: 'cloud', facts: { mode: kept['deployment.journal'] === 'cloud' ? 'cloud' : 'local' }, questions: [] }, { id: 'machine-install', questions: asked(['machine-install.push', 'machine-install.follows']) }, { id: 'proof', questions: asked(['proof.car']) }] });
} else if (rel === 'train/setup/wizard.mjs' && a[a.indexOf('--only') + 1] === 'machine-install') {
  const conductors = path.join(stateOf(name), 'conductors'); const trusted = json(path.join(process.env.HOME, '.claude.json')).projects?.[conductors]?.hasTrustDialogAccepted === true;
  const result = a.includes('--dry-run') ? 'not run: a dry run' : 'not run: only from your own terminal';
  const later = { mark: '➖', text: "the trust of the trains' folder (" + conductors + ") is asked once this step's run has made it, not in a dry run" };
  say({ steps: [step('machine-install', trusted ? [] : [fs.existsSync(conductors) ? { mark: '❌', text: "Claude Code does not trust the trains' folder yet: open claude in " + conductors + ' once and accept "trust this folder?"' } : later], [{ name: 'machine-install.dispatcher', kind: 'terminal', argv: [process.cwd() + '/rational-trains/train/dispatch.sh', '--install'], result }, { name: 'machine-install.watchdog', kind: 'terminal', argv: ['node', process.cwd() + '/rational-trains/train/machine.mjs', '--watchdog'], result }])] });
} else if (rel === 'train/setup/wizard.mjs' && a.includes('--only')) {
  const yes = a.includes('--yes') ? a[a.indexOf('--yes') + 1] : '';
  if (w.proof === 'none' && yes.includes('proof.file')) { w.proof = 'filed'; fs.writeFileSync(path.join(hub, 'world.json'), JSON.stringify(w)); say({ steps: [step('proof', [{ mark: '✅', text: 'the train #9 filed, the car its one sub-issue, no box ticked' }, { mark: '⏳', text: "Read the train's issue and tick its go boxes yourself; then run this step again." }])] }); }
  else if (w.proof === 'none') say({ steps: [step('proof', [{ mark: '', text: 'files in your repository the car' }], [{ name: 'proof.file', kind: 'yes', argv: ['node', 'x'], result: 'not run: it waits for your yes (--yes proof.file)' }])] });
  else if (w.proof === 'ticked') say({ steps: [step('proof', [{ mark: '✅', text: 'the go: every box ticked' }], [{ name: 'proof.ready', kind: 'yes', argv: ['node', 'signal.mjs'], result: yes.includes('proof.ready') ? '❌ failed (no exit: a timeout, or no such program); its output is not shown' : 'not run: it waits for your yes (--yes proof.ready)' }])] });
  else if (w.proof === 'filed') say({ steps: [step('proof', [{ mark: '⏳', text: "the merge: waiting for the merge, the conductor's once the train's Authority box is ticked (#601)" }])] });
  else say({ steps: [step('proof', [{ mark: '✅', text: 'the merge: merged' }, { mark: '✅', text: 'proved: the train has arrived' }])] });
} else if (rel === 'train/setup/wizard.mjs') {
  const given = { ...kept, ...JSON.parse(fs.readFileSync(a[a.indexOf('--answers') + 1], 'utf8')) };
  fs.writeFileSync(path.join(hub, name + '.answers'), JSON.stringify(given) + '\\n');
  if (!fs.readFileSync('rational-trains.product.conf', 'utf8').includes('RT_VERSION_LINE=')) fs.appendFileSync('rational-trains.product.conf', 'RT_VERSION_LINE=0.1\\n');
  const register = given['plugin.register'] ?? 'yes';
  if (register === 'yes' && !w.noRegister) {
    const fresh = !fs.existsSync('.claude/settings.json'); if (fresh) { fs.mkdirSync('.claude', { recursive: true }); fs.writeFileSync('.claude/settings.json', '{}'); execFileSync('git', ['add', '--intent-to-add', '--', '.claude/settings.json']); }
    const s = JSON.parse(fs.readFileSync('.claude/settings.json', 'utf8')); const skills = fs.readdirSync('rational-trains/skills').filter((n) => fs.existsSync('rational-trains/skills/' + n + '/SKILL.md'));
    const ref = 'v' + fs.readFileSync('rational-trains/VERSION', 'utf8').trim(); const repo = pinned('RT_PIN_SOURCE') ?? /^source (\\S+)$/m.exec(fs.readFileSync('rational-trains.copy', 'utf8'))[1];
    s.extraKnownMarketplaces = { 'rational-delivery': w.unpinned ? { source: { source: 'github', repo }, autoUpdate: true } : { source: { source: 'github', repo, ref } } };
    s.skillOverrides = Object.fromEntries(skills.flatMap((n) => [[n, 'off'], ['rational-trains:' + n, 'on']]));
    if (w.dropOverrides) delete s.skillOverrides;
    const { enabledPlugins, extraKnownMarketplaces, ...rest } = s;
    fs.writeFileSync('.claude/settings.json', JSON.stringify(w.oldOrder ? { ...rest, extraKnownMarketplaces, enabledPlugins } : { ...rest, enabledPlugins, extraKnownMarketplaces }, null, 2) + '\\n');
  }
  const project = given['deployment.RT_GCP_PROJECT'];
  const cloud = project ? [step('cloud', [], [{ name: 'cloud.apis', kind: 'terminal', argv: ['gcloud', 'services', 'enable', 'bigquery.googleapis.com', '--project=' + project], result: 'not run: only from your own terminal' }])] : [];
  const unsigned = w.signIn && !fs.existsSync(path.join(String(process.env.CLAUDE_CONFIG_DIR), '.credentials.json'));
  const signIn = unsigned ? [step('machine', [{ mark: '❌', text: 'claude: not signed in to the subscription: claude auth login, then run this step again' }, ...(w.ghRed ? [{ mark: '❌', text: 'gh: not signed in to github.com: gh auth login, then run this step again' }] : [])]), step('keys', [{ mark: '❌', text: 'Claude: missing, and the trains need it: claude auth login, or with no subscription put your key in rational-trains.env yourself, then run this step again' }])] : [];
  const off = execFileSync('git', ['status', '--porcelain', '--', 'rational-trains.product.conf', '.claude/settings.json'], { encoding: 'utf8' }).split('\\n').filter(Boolean).map((l) => l.slice(3) + ' (uncommitted)');
  const onMain = off.length ? [{ mark: '❌', text: 'not on origin/main yet: ' + off.join(', ') + '; the commands below carry the wizard\\'s changes alone' }] : [];
  const local = path.join(process.env.HOME, '.config', 'rt-train', 'dispatch-' + name + '.env');
  if (given['machine-install.push'] === 'no') { fs.mkdirSync(path.dirname(local), { recursive: true }); fs.writeFileSync(local, 'WATCHDOG_NOTIFY_CMD=\\n'); }
  say({ steps: [...signIn, step('deployment', [{ mark: '✅', text: 'read back: ' + name }]), ...cloud, step('machine-install', [...onMain, { mark: '❌', text: 'Claude Code does not trust the checkout yet' }], [{ name: 'machine-install.dispatcher', kind: 'terminal', argv: [process.cwd() + '/rational-trains/train/dispatch.sh', '--install'], result: 'not run: only from your own terminal' }, { name: 'machine-install.watchdog', kind: 'terminal', argv: ['node', process.cwd() + '/rational-trains/train/machine.mjs', '--watchdog'], result: 'not run: only from your own terminal' }, ...(w.foreign ? [{ name: 'machine-install.login', kind: 'person', argv: ['gcloud', 'auth', 'login'], result: 'not run: yours alone' }] : [])]), step('check', [{ mark: '❌', text: 'This machine: the watchdog' }])], finished: false, unfinished: ['Claude Code does not trust the checkout yet', 'This machine: the watchdog'], next: [{ step: 'machine-install', what: 'Claude Code does not trust the checkout yet', whose: 'terminal', command: 'node rational-trains/train/setup/wizard.mjs --only machine-install --confirm' }] });
} else if (rel === 'train/dispatch.sh' && a[0] === '--install') {
  if (w.installFails) { console.error('dispatch: nothing installed'); process.exit(1); }
  const tab = spawnSync('crontab', ['-l'], { encoding: 'utf8' });
  const wt = path.join(path.dirname(process.cwd()), '${MACHINE_NAMES.dispatcher}-' + name);
  if (pinned('RT_PIN_RELEASE')) execFileSync('git', fs.existsSync(wt) ? ['-C', wt, 'checkout', '-q', '--detach', 'origin/main'] : ['worktree', 'add', '-q', '--detach', wt, 'origin/main']);
  const line = '* * * * * ' + (pinned('RT_PIN_RELEASE') ? path.join(process.env.HOME, '.local/bin/rt') + ' tick --checkout ' + wt + ' >> /dev/null' : path.dirname(process.cwd()) + '/${OLD_MACHINE_NAMES.dispatcher}-' + name + '/rational-trains/train/dispatch.sh --tick') + '\\n';
  if (spawnSync('crontab', ['-'], { input: (tab.status === 0 ? tab.stdout : '') + line }).status !== 0) { console.error('crontab - failed'); process.exit(1); }
  say('== added to the crontab:'); say(line.trim());
} else if (rel === 'train/dispatch.sh') say(cron() ? '== installed: crontab' : '== not installed (dispatch.sh --install)');
else if (rel === 'train/machine.mjs') {
  const units = path.join(process.env.HOME, '.config', 'systemd', 'user'); fs.mkdirSync(units, { recursive: true }); fs.writeFileSync(path.join(units, '${OLD_MACHINE_NAMES.watchdog}@.timer'), '[Timer]\\n');
  const r = spawnSync('systemctl', ['--user', 'enable', '--now', '${OLD_MACHINE_NAMES.watchdog}@' + name + '.timer'], { encoding: 'utf8' });
  if (r.status !== 0) { console.error('systemctl --user enable failed: ' + r.stderr.trim()); process.exit(1); }
  say('ran: systemctl --user enable --now ${OLD_MACHINE_NAMES.watchdog}@' + name + '.timer');
} else if (rel === 'train/deployment.mjs') {
  const ticks = a.includes('--ticks-home') ? a[a.indexOf('--ticks-home') + 1] : null; const home = ticks ?? process.env.HOME;
  const conductors = path.join(home, process.env.STANDIN_STATE_HOME, 'deployments', name, 'conductors');
  const untrusted = w.untrusted || ((isolated || ticks) && json(path.join(home, '.claude.json')).projects?.[conductors]?.hasTrustDialogAccepted !== true);
  const apart = ticks ?? (!isolated && home !== path.join(hub, '..', 'home') ? home : null);
  const linked = apart ? fs.existsSync(path.join(apart, '.config', 'systemd', 'user', 'timers.target.wants', '${OLD_MACHINE_NAMES.watchdog}@' + name + '.timer')) : timer();
  const absent = apart ? ['gh', 'claude'].filter((t) => !fs.existsSync(path.join(apart, '.local', 'bin', t))) : [];
  const signed = fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude'), '.credentials.json'));
  const items = [['The checkout', '✅', "the checkout's root"], ['GitHub', w.checkRed ? '❌' : '✅', w.checkRed ? 'the labels: missing: P1' : 'the labels'], ['Google Cloud', '✅', 'gcloud logged in'],
    ...(apart ? [['This machine', absent.length ? '❌' : '✅', 'the commands the scheduled jobs find (tmux, git, gh, node, claude, curl)' + (absent.length ? ': ' + absent.join(', ') + ' not on their PATH' : '')]] : []),
    ['This machine', cron() ? '✅' : '❌', "the dispatcher's crontab line" + (cron() ? '' : ': no crontab line')], ['This machine', linked ? '✅' : '❌', "the watchdog's timer, enabled" + (linked ? '' : ': not enabled')],
    ...(w.signIn ? [['This machine', signed ? '✅' : '❌', 'the Claude login' + (signed ? '' : ': main: no .credentials.json in its folder, so the gate cannot read the windows: sign in with claude, then /login')]] : []),
    ['This machine', untrusted ? '⚠️' : '✅', "the conductors' folder, trusted in every Claude account (#432)" + (untrusted ? ': main does not trust it, so its conductors start in the primary checkout' : '')]];
  let group = ''; say('Deployment check (#1643): a named deployment (RT_DEPLOYMENT set). No value is printed.');
  for (const [g, mark, text] of items) { if (g !== group) say((group = g)); say('  ' + mark + ' ' + text); }
  const bad = items.filter((i) => i[1] === '❌').length; const warned = items.filter((i) => i[1] === '⚠️').length; say(items.length - bad - warned + ' ✅, ' + warned + ' ⚠️, ' + bad + ' ❌, 0 ➖ (not this deployment\\'s)'); process.exit(bad ? 1 : 0);
} else if (rel === 'train/setup/rehearsal.mjs') { fs.writeFileSync(a[a.indexOf('--out') + 1], JSON.stringify({ train: 20, lint: { ok: true, line: '#20 make-up: ready for the go' } })); }
else if (rel === 'train/signal.mjs') { if (w.state) { console.error('#20 is ' + w.state + '; moving it back to ready needs --force'); process.exit(1); } if (!w.go) { console.error('the go boxes are not all ticked'); process.exit(1); } fs.writeFileSync(path.join(hub, 'world.json'), JSON.stringify({ ...w, state: 'ready' })); }
else if (rel === 'train/ride-check.mjs') {
  if (w.journalHome && process.env.HOME !== w.journalHome) { say('⏳ states: none in this HOME\\'s journal'); process.exit(2); }
  if (w.canary !== 'arrived') { say('⏳ states: ' + ({ ready: 'draft → ready, waiting for running', running: 'draft → ready → running, waiting for arrived' }[w.state] ?? 'draft, waiting for ready')); process.exit(2); }
  say('✅ states: draft → ready → running → arrived'); say('✅ telemetry: #1: acknowledged 202 by the receiver'); say('every rung ✅');
} else if (rel === 'train/release-artifact.mjs') {
  const tag = a[a.indexOf('--tag') + 1]; const v = tag.slice(1); const names = ['rational-trains-' + v + '-copy.tar.gz', 'rational-trains-' + v + '-plugin.tar.gz', 'manifest.json'];
  if (a.includes('--verify')) {
    const d = path.join(hub, a[a.indexOf('--repo') + 1] + '.releases', tag); const sums = fs.existsSync(path.join(d, 'SHA256SUMS')) ? fs.readFileSync(path.join(d, 'SHA256SUMS'), 'utf8') : '';
    const verified = !w.unverified && names.every((n) => fs.existsSync(path.join(d, n)) && sums.includes(sha(path.join(d, n)) + '  ' + n));
    say(verified ? '== the release ' + tag + ' is verified: digest sha256:' + sha(path.join(d, 'manifest.json')) : '!! the release ' + tag + ' does not match its artifact'); process.exit(verified ? 0 : 1);
  }
  // From the release that can start on a pin on, the artifact is laid and compared file by file, so it is the real one.
  if (v.localeCompare('${PINNED_START_SINCE}', 'en', { numeric: true }) >= 0) process.exit(spawnSync(process.execPath, [path.join(process.env.STANDIN_SYSTEM, rel), ...a], { stdio: 'inherit' }).status);
  const out = a[a.indexOf('--out') + 1]; const from = a[a.indexOf('--from') + 1]; fs.mkdirSync(out, { recursive: true });
  for (const n of names.slice(0, 2)) fs.writeFileSync(path.join(out, n), n);
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ name: 'rational-trains', version: v, tag, commit: execFileSync('git', ['-C', from, 'rev-parse', tag + '^{commit}'], { encoding: 'utf8' }).trim() }));
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), names.map((n) => sha(path.join(out, n)) + '  ' + n + '\\n').join(''));
} else if (rel === 'train/update.mjs') {
  const to = a[a.indexOf('--to') + 1].slice(1); const branch = 'rational-trains/update-' + to;
  const left = (lines) => { say('What is left for you:'); for (const l of lines.length ? lines : ['nothing']) say('  ' + l); };
  const was = pinned('RT_PIN_RELEASE') ?? fs.readFileSync('rational-trains/VERSION', 'utf8').trim(); const down = was.localeCompare(to, 'en', { numeric: true }) > 0;
  if (was === to) { say('What it did:'); say('  nothing to update'); left([]); process.exit(0); }
  if (w.updateFails || w.updateFailsFrom === was) { console.error('update: the trial stopped'); process.exit(1); }
  if (down && w.trialDown) { for (const l of w.trialDown) say(l); say('== Rational Trains update: ' + was + ' → ' + to + ' (rollback)'); say('What needs your action (breaking, oldest first):'); say('  none'); say('What it did:'); say('  the trial: FAILED at the settings check (step 4); the old version is in place'); left(['do what the lines above name, then: node rational-trains/train/update.mjs']); process.exit(1); }
  const g = (...x) => execFileSync('git', x, { env: hubGit, stdio: 'pipe' });
  const settings = '.claude/settings.json'; const s = fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, 'utf8')) : null; const pin = s?.extraKnownMarketplaces?.['rational-delivery']?.source;
  g('switch', '-q', '-c', branch);
  if (pinned('RT_PIN_RELEASE')) fs.writeFileSync('rational-trains.pin', fs.readFileSync('rational-trains.pin', 'utf8').replace('=v' + was, '=v' + to).replace(/sha256:.*/, 'sha256:' + sha(path.join(hub, pinned('RT_PIN_SOURCE') + '.releases', 'v' + to, 'manifest.json'))));
  else fs.writeFileSync('rational-trains/VERSION', to + '\\n');
  if (w.losesRelease) fs.rmSync(path.join(process.env.HOME, '.local/share/rational-trains/versions', to), { recursive: true, force: true });
  if (pin && !w.noPin) { pin.ref = 'v' + to; fs.writeFileSync(settings, JSON.stringify(s, null, 2) + '\\n'); }
  if (down && s && (w.reorder || w.reword)) fs.writeFileSync(settings, JSON.stringify(w.reword ? { ...s, reworded: true } : Object.fromEntries(Object.entries(s).reverse()), null, 2) + '\\n');
  g('commit', '-qam', 'the update to ' + to); g('push', '-q', 'origin', 'HEAD:refs/heads/' + branch, 'HEAD:main'); g('switch', '-q', 'main');
  const wt = path.join(path.dirname(process.cwd()), 'rt-dispatcher-' + name);
  const ticks = process.env.RT_TICKS_HOME || process.env.HOME; const machine = path.join(ticks, process.env.STANDIN_STATE_HOME, 'deployments', name);
  g(...(fs.existsSync(wt) ? ['-C', wt, 'checkout', '-q', '--detach', 'origin/main'] : ['worktree', 'add', '-q', '--detach', wt, 'origin/main']));
  if (down && w.drift) { const f = path.join(ticks, '.config', 'rt-train', 'dispatch-' + name + '.env'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, 'RT_TIME_ZONE=UTC\\n'); }
  if (pin && !w.noRefresh && !(down && w.noRefreshDown)) {
    const before = fs.readFileSync(settings);
    for (const x of [['plugin', 'marketplace', 'remove', 'rational-delivery'], ['plugin', 'marketplace', 'add', pin.repo + '@' + pin.ref], ['plugin', 'install', 'rational-trains@rational-delivery', '--scope', 'project', '--json']]) spawnSync('claude', x, { encoding: 'utf8' });
    fs.writeFileSync(settings, before);
    fs.mkdirSync(path.join(root, 'plugin-refresh'), { recursive: true }); fs.writeFileSync(path.join(root, 'plugin-refresh', '0123456789abcdef.lock'), ''); fs.appendFileSync(path.join(root, 'plugin-refresh.log'), 'followed v' + to + '\\n');
  }
  const verdict = w.health ?? 'health_passed'; const failed = verdict === 'health_failed'; fs.mkdirSync(machine, { recursive: true });
  fs.writeFileSync(path.join(machine, 'update-migrations.json'), JSON.stringify({ applied: {}, history: [], ...(w.openLedger ? { update: { from: was, to } } : { migrated: to }) }));
  fs.writeFileSync(path.join(machine, 'health.json'), JSON.stringify({ version: to, verdict, check: verdict === 'health_passed' ? null : 'smoke', pushed: failed ? to : null, token: failed ? 't1' : null }));
  for (const f of failed ? ['dispatch-paused.json', 'dispatch-pause.lock'] : []) fs.writeFileSync(path.join(machine, f), JSON.stringify({ owner: 'health', token: 't1' }));
  say('What it did:'); say('  the change: ' + branch + ' pushed, PR #7 opened: https://github.com/o/r/pull/7'); say('  PR #7: merged');
  const mates = (down ? w.matesDown : w.mates) ?? []; if (mates.length) { say('What your teammates do:'); for (const l of mates) say('  ' + l); }
  left((down ? w.leftDown : w.left) ?? []);
} else if (rel === 'train/activate.mjs') {
  const clone = path.join(path.dirname(process.cwd()), name.replace(/^rt-dispatcher-/, ''));
  const target = execFileSync('git', ['-C', clone, 'show', 'origin/main:rational-trains/cloud-reviewer/car-report.mjs'], { encoding: 'utf8' });
  if (w.busy) { say('activation: nothing activated, a dispatcher\\'s tick runs'); say(JSON.stringify({ ok: false, state: 'busy' })); process.exit(3); }
  if (target.includes('injected activation failure') && !w.activates) { say('activation: FAILED at the smoke (FAILED imports cloud-reviewer/car-report.mjs)'); say(JSON.stringify({ ok: false, state: 'failed', step: 'smoke' })); process.exit(1); }
  execFileSync('git', ['checkout', '-q', '--detach', 'origin/main']); say(JSON.stringify({ ok: true, state: 'activated', step: null }));
} else if (rel === 'train/dispatch.mjs') { say('dry run, v' + fs.readFileSync('rational-trains/VERSION', 'utf8').trim() + ': nothing to start'); if (w.dryFails) { console.error('dispatch: the journal is not read'); process.exit(1); } }
else if (rel === 'train/uninstall.mjs') {
  const at = a[a.indexOf('--root') + 1]; const teammate = at.endsWith('.teammate'); const own = path.basename(at).replace(/\\.teammate$/, '');
  const skills = fs.existsSync(path.join(at, 'rational-trains', 'skills')) ? fs.readdirSync(path.join(at, 'rational-trains', 'skills')) : [];
  for (const p of ['rational-trains', 'rational-trains.copy', ...(w.keepsPin && !teammate ? [] : ['rational-trains.pin']), 'rational-trains.env.example', ...skills.map((n) => '.claude/skills/' + n)]) fs.rmSync(path.join(at, p), { recursive: true, force: true });
  if (process.env.CLAUDE_CONFIG_DIR?.startsWith(path.dirname(hub) + '/')) for (const n of skills) fs.rmSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'skills', n), { recursive: true, force: true });
  const f = path.join(at, '.claude', 'settings.json');
  if (fs.existsSync(f)) { const s = JSON.parse(fs.readFileSync(f, 'utf8')); delete s.extraKnownMarketplaces; delete s.enabledPlugins; delete s.skillOverrides; fs.writeFileSync(f, JSON.stringify(s)); }
  const ignore = path.join(at, '.gitignore'); const wt = path.join(path.dirname(at), '${MACHINE_NAMES.dispatcher}-' + own);
  if (fs.existsSync(ignore) && !(w.keepsPin && !teammate)) fs.writeFileSync(ignore, fs.readFileSync(ignore, 'utf8').split('\\n').filter((l) => l !== '${IGNORE_LINE}').join('\\n'));
  if (w.commits && !teammate) for (const x of [...(fs.existsSync(wt) ? [['worktree', 'remove', '--force', wt]] : []), ['switch', '-q', '-C', 'rational-trains/uninstall'], ['add', '-A'], ['commit', '-q', '--allow-empty', '-m', 'removed']]) execFileSync('git', ['-C', at, ...x]);
  for (const t of w.ticks ?? []) if (t.startsWith(process.env.HOME + '/')) fs.rmSync(t, { force: true });
  const account = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude');
  if (w.pointers && !teammate) { fs.mkdirSync(path.join(account, 'skills', own), { recursive: true }); fs.writeFileSync(path.join(account, 'skills', own, 'SKILL.md'), 'the pointers, reconciled\\n'); }
  const disposable = new RegExp(process.env.STANDIN_DISPOSABLE);
  for (const n of fs.existsSync(stateOf(own)) ? fs.readdirSync(stateOf(own)).filter((n) => disposable.test(n)) : []) fs.rmSync(path.join(stateOf(own), n));
  const conductors = path.join(stateOf(own), 'conductors'); if (fs.existsSync(conductors) && !fs.readdirSync(conductors).length) fs.rmdirSync(conductors);
  if (!w.keepsLock) fs.rmSync(path.join(root, 'plugin-refresh'), { recursive: true, force: true });
  if (w.uninstallFails && !teammate) { say('FAILED: the watchdog'); process.exit(1); }
  const tab = teammate ? null : spawnSync('crontab', ['-l'], { encoding: 'utf8' });
  if (tab?.status === 0 && !w.keepsSchedule) spawnSync('crontab', ['-'], { input: tab.stdout.split('\\n').filter((l) => l && !scheduled(l, own)).map((l) => l + '\\n').join('') });
  if (!teammate) spawnSync('systemctl', ['--user', 'disable', '--now', '${OLD_MACHINE_NAMES.watchdog}@' + own + '.timer']);
} else if (rel !== 'quality/telemetry.mjs') { console.error('no stand-in for ' + rel); process.exit(1); }
`;

// `rt upgrade --pin` and `--unpin`, and `rt tick`, as this system's own launcher runs them; every other word of rt is the real one's.
const RT = `import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { pathToFileURL } from 'node:url';
const [word, ...a] = process.argv.slice(2); const hub = process.env.STANDIN_HUB; const version = process.env.RT_VERSION; const home = process.env.HOME;
const from = (rel) => import(pathToFileURL(path.join(process.env.STANDIN_SYSTEM, rel)).href);
const w = JSON.parse(fs.readFileSync(path.join(hub, 'world.json'), 'utf8')); fs.appendFileSync(path.join(hub, 'calls.log'), 'rt ' + [word, ...a].join(' ') + ' at ' + version + '\\n');
const { PIN_FILE, IGNORE_LINE, pinText, readPin } = await from('lib/pin.mjs'); const { lay } = await from('lib/lay.mjs');
const root = process.cwd(); const name = path.basename(root); const wt = path.join(path.dirname(root), '${MACHINE_NAMES.dispatcher}-' + name); const system = 'rational-trains';
if (word === 'tick') {
  const at = a[a.indexOf('--checkout') + 1]; if (!w.tickSkips) lay(at, undefined, { home });
  console.log('2026-11-06T09:30:00Z | - | - | - | ' + (w.tickSkips ? 'skipped: the previous tick still runs' : fs.existsSync(path.join(at, system, 'train/dispatch.sh')) ? 'idle: no ready train' : 'FAILED: no release there')); process.exit(0);
}
const { beginUpgrade, endUpgrade, setEntry } = await from('train/upgrade-record.mjs'); const { sourceOf, releasesDir, COPY_FILE } = await from('lib/system-root.mjs'); const { sha256 } = await from('lib/laid.mjs');
const env = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.file://' + hub + '/.insteadOf', GIT_CONFIG_VALUE_0: 'https://github.com/' };
const g = (at, ...x) => execFileSync('git', ['-C', at, ...x], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const move = a.includes('--pin') ? 'pin' : 'copy'; const id = a[a.indexOf('--deployment') + 1]; const release = path.join(releasesDir(home), version);
const entry = { state: 'queued', stage: null, from: version, to: version, by: 'person', waits: null, pr: null, why: null, command: null, note: null, log: '', tail: null, trial: null, session: null, move };
const end = (more, code, line) => { setEntry(home, id, { ...entry, ...more }); endUpgrade(home); console.log(id + ': ' + line); process.exit(code); };
beginUpgrade(home, { to: version, by: 'person', queued: { [id]: entry }, kept: [] });
if (w.moveFails) end({ state: 'failed', stage: 'checks', why: 'the checks of the move failed' }, 1, 'failed at checks');
g(root, 'fetch', '-q', 'origin');
if ((readPin(root, { ref: 'origin/main' }) ? 'pin' : 'copy') !== move) {
  const trial = path.join(path.dirname(root), name + '-trial'); const branch = system + '/update-' + version + '-' + move; const source = sourceOf(root); const ignore = path.join(trial, '.gitignore');
  g(root, 'worktree', 'add', '-q', '-b', branch, trial, 'origin/main');
  if (move === 'pin') {
    fs.writeFileSync(path.join(trial, PIN_FILE), pinText({ release: version, manifest: sha256(fs.readFileSync(path.join(release, 'manifest.json'))), source })); fs.appendFileSync(ignore, IGNORE_LINE + '\\n');
    fs.rmSync(path.join(trial, COPY_FILE)); g(trial, 'rm', '-r', '-q', '--cached', system); g(trial, 'add', '-A'); if (w.leavesTracked) g(trial, 'add', '-f', system + '/VERSION');
  } else {
    fs.rmSync(path.join(trial, PIN_FILE)); fs.writeFileSync(ignore, fs.readFileSync(ignore, 'utf8').replace(IGNORE_LINE + '\\n', ''));
    execFileSync(process.execPath, [path.join(release, system, 'ci/copy-refresh.mjs'), '--root', trial, '--to', 'v' + version, '--source', source], { env, stdio: 'pipe' });
    if (w.editsCopy) { fs.appendFileSync(path.join(trial, system, 'README.md'), 'An edit.\\n'); execFileSync(process.execPath, [path.join(release, system, 'ci/copy-integrity.mjs'), '--write', '--source', source, '--commit', 'c0ffee1c0ffee1c0ffee1c0ffee1c0ffee1c0ffe', '--root', trial], { env, stdio: 'pipe' }); }
    g(trial, 'add', '-A');
  }
  g(trial, 'commit', '-q', '-m', 'the move'); g(trial, 'push', '-q', 'origin', branch);
  const repo = process.env.STANDIN_OWNER + '/' + name; const url = execFileSync('gh', ['pr', 'create', '--repo', repo, '--head', branch], { encoding: 'utf8' }).trim();
  g(root, 'worktree', 'remove', '--force', trial); const number = Number(url.split('/').at(-1));
  end({ state: 'waiting', stage: 'merge', waits: { for: 'owner', what: 'your merge of PR #' + number, train: null }, pr: { number, url } }, 0, 'waiting for your merge of PR #' + number);
}
if (move === 'copy') for (const at of [root, wt]) if (!g(at, 'ls-files', '--', system)) fs.rmSync(path.join(at, system), { recursive: true, force: true });
g(root, 'merge', '-q', '--ff-only', 'origin/main');
g(wt, 'checkout', '-q', '--detach', 'origin/main');
if (move === 'pin' && !g(root, 'ls-files', '--', system)) for (const at of [root, wt]) lay(at, undefined, { home });
end({ state: 'updated', to: version }, 0, 'on ' + (move === 'pin' ? 'a pin' : 'a committed copy') + ' of ' + version);
`;

export function world() {
  const root = fs.mkdtempSync(path.join(dir, 'world-'));
  const hub = path.join(root, 'hub');
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  for (const d of [hub, path.join(hub, OWNER), bin, home]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(hub, 'world.json'), JSON.stringify({ proof: 'none', canary: 'riding', go: false, checkRed: false }));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(hub, OWNER, 'my-product.git')]);
  for (const [name, text] of [['gh', GH], ['claude', CLAUDE], ['crontab', CRONTAB], ['systemctl', SYSTEMCTL], ['launchctl', LAUNCHCTL], ['tools.cjs', TOOLS], ['rt.mjs', RT]]) fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 });
  const gitconfig = path.join(root, 'gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = t\n\temail = t@t\n[protocol "file"]\n\tallow = always\n');
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|ANTHROPIC)/.test(k))), PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', STANDIN_HUB: hub, STANDIN_SYSTEM: systemRoot(), STANDIN_OWNER: OWNER, STANDIN_STATE_HOME: STATE_HOME, STANDIN_DISPOSABLE: DISPOSABLE.source, HOME: home };
  // The rehearsal's own clone and pushes reach the hub; bootstrap still reads a GitHub origin (git remote get-url expands insteadOf).
  const insteadOf = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.file://${hub}/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/' };
  /** @type {string[]} */
  const said = [];
  /** @type {string[]} */
  let typed = [];
  /** @type {[string, string][]} */
  const tools = [];
  /** @type {{ train: number, action: string, title: string }[]} */
  const steps = [];
  const io = {
    ...rehearsalIo(),
    run: (/** @type {string} */ file, /** @type {string[]} */ args, /** @type {any} */ o = {}) => {
      const stood = path.basename(file) === 'rt' && ['upgrade', 'tick'].includes(args[0]);
      const r = spawnSync(stood ? process.execPath : file, stood ? [path.join(bin, 'rt.mjs'), ...args] : args, { cwd: o.cwd, input: o.input, env: { ...(o.env ?? env), ...(file === 'git' ? insteadOf : {}) }, encoding: 'utf8', timeout: 120_000 });
      return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    env,
    gh: (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => execFileSync('gh', args, { input, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }),
    say: (/** @type {string} */ line) => said.push(line),
    ask: async () => (w.onAsk?.(), typed.join(' ')),
    tty: false,
    now: () => new Date(`${DATE}T09:30:00Z`),
    home,
    platform: 'linux',
    tool: (/** @type {string} */ system, /** @type {string} */ rel) => (tools.push([system, rel]), ['lib/plugin-version.mjs', 'ci/copy-integrity.mjs'].includes(rel) ? [process.execPath, path.join(system, rel)] : [process.execPath, path.join(bin, 'tools.cjs'), rel]),
    /** The system's own checkout, even where a product's lanes run these tests (#1100). @type {() => string | null} */
    copy: () => null,
    /** Never the machine's own journal (#2334). */
    manualStep: async (/** @type {any} */ o) => ({ ok: true, wrote: true, lines: [`== ${o.train}:m${steps.push(o)} added, open: ${o.title}`] }),
  };
  const scratch = path.join(root, 'scratch');
  const w = {
    io,
    hub,
    home,
    scratch,
    said,
    tools,
    steps,
    /** @type {(() => void) | null} */
    onAsk: null,
    /** The module whose main runs: the checkout's, or a built copy's. */
    main,
    type: (/** @type {string[]} */ names) => (typed = names),
    calls: () => fs.readFileSync(path.join(hub, 'calls.log'), 'utf8').trim().split('\n'),
    homes: () => fs.readFileSync(path.join(hub, 'homes.log'), 'utf8').trim().split('\n'),
    /** What ran of the owner's own crontab, systemctl and launchctl. */
    owner: () => (fs.existsSync(path.join(hub, 'owner.log')) ? fs.readFileSync(path.join(hub, 'owner.log'), 'utf8').trim().split('\n') : []),
    set: (/** @type {Record<string, unknown>} */ o) => fs.writeFileSync(path.join(hub, 'world.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(hub, 'world.json'), 'utf8')), ...o })),
    /** The person's terminal ran the commands: the crontab lines and the timers of `names`. @param {string[]} names @param {{ timers?: boolean }} [o] */
    install: (names, { timers = true } = {}) => {
      fs.writeFileSync(path.join(hub, 'crontab'), names.map((n) => `* * * * * ${scratch}/${OLD_MACHINE_NAMES.dispatcher}-${n}/rational-trains/train/dispatch.sh --tick\n`).join(''));
      fs.writeFileSync(path.join(hub, 'enabled'), timers ? names.map((n) => `${OLD_MACHINE_NAMES.watchdog}@${n}.timer\n`).join('') : '');
    },
    run: async (/** @type {string[]} */ args) => {
      const before = said.length;
      const code = await w.main([...args, '--scratch', scratch], { io: /** @type {any} */ (io) });
      return { code, text: said.slice(before).join('\n') };
    },
    report: (n = '') => fs.readFileSync(path.join(scratch, `rehearsal-${DATE}${n}.md`), 'utf8'),
  };
  return w;
}

/** #1190: gcloud's active account, which no report of the wizard holds. */
export const PERSON_ACCOUNT = 'owner@example.com';
// Each read answers NOT_FOUND, so every item reads missing; each call is logged with its account.
const GCLOUD = `#!/bin/sh\necho "\${CLOUDSDK_CORE_ACCOUNT:-}|gcloud $*" >>"$STANDIN_HUB/cloud.log"\n[ "$1 $2 $3" = "config get-value account" ] && { echo ${PERSON_ACCOUNT}; exit 0; }\necho "ERROR: (gcloud) NOT_FOUND: $*" >&2\nexit 1\n`;
const BQ = `#!/bin/sh\necho "\${CLOUDSDK_CORE_ACCOUNT:-}|bq $*" >>"$STANDIN_HUB/cloud.log"\necho "BigQuery error: Not found: $*" >&2\nexit 1\n`;
const TMUX = `#!/bin/sh\necho "tmux $*" >>"$STANDIN_HUB/calls.log"\necho "no server running on \${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)/default" >&2\nexit 1\n`;
// git over ssh to github.com reaches the hub, and the origin still reads as GitHub's.
const SSH = `#!/bin/sh\nfor last; do :; done\ncd "$STANDIN_HUB" && exec sh -c "git \${last#git-}"\n`;

/**
 * #1191: the installed candidate's own scripts, on the release check's machine of its own (#1063) and stand-ins of the other
 * external commands alone. @param {ReturnType<typeof world>} w @param {string} name
 */
export function integration(w, name) {
  const root = path.dirname(w.hub);
  const bin = path.join(root, 'integration-bin');
  fs.mkdirSync(path.join(root, 'tmux'), { recursive: true });
  fs.mkdirSync(bin);
  for (const [tool, text] of [['gcloud', GCLOUD], ['bq', BQ], ['tmux', TMUX], ['ssh', SSH]]) fs.writeFileSync(path.join(bin, tool), text, { mode: 0o755 });
  const c = /** @type {any} */ ({ io: { env: { ...w.io.env, PATH: `${bin}${path.delimiter}${w.io.env.PATH}` }, home: w.home }, scratch: w.scratch, state: { check: true } });
  layMachines(c, { name });
  const own = Object.entries(profileEnv(c, /** @type {any} */ ({ name }), 'profile')).filter(([k]) => !/^(?:RT|DISPATCH|TRAIN_WATCH|WATCHDOG|NTFY|GATE)_|^TMUX/.test(k));
  const env = { ...Object.fromEntries(own), TMUX_TMPDIR: path.join(root, 'tmux'), GIT_SSH_COMMAND: path.join(bin, 'ssh') };
  fs.mkdirSync(String(env.CLAUDE_CONFIG_DIR), { recursive: true });
  const run = (/** @type {string} */ cwd, /** @type {string} */ file, /** @type {string[]} */ args, /** @type {Record<string, string>} */ more = {}) => spawnSync(file, args, { cwd, env: { ...env, ...more }, encoding: 'utf8', timeout: 120_000 });
  return { home: String(env.HOME), env, run, cloud: () => (fs.existsSync(path.join(w.hub, 'cloud.log')) ? fs.readFileSync(path.join(w.hub, 'cloud.log'), 'utf8').trim().split('\n') : []) };
}

export const names = (/** @type {number} */ count) => Array.from({ length: count }, (_, i) => `${PREFIX}${DATE}-${i + 1}`);
export const uninstallOf = (/** @type {ReturnType<typeof world>} */ w, /** @type {string} */ name) => `node ${path.join(systemRoot(), 'train', 'uninstall.mjs')} --root ${path.join(w.scratch, name)}`;
export const install = (/** @type {ReturnType<typeof world>} */ w, /** @type {string[]} */ more = []) => w.run(['--install', '--from', SYSTEM, '--to', 'v0.1.0', ...more]);
export const stateOf = (/** @type {ReturnType<typeof world>} */ w) => JSON.parse(fs.readFileSync(path.join(w.scratch, STATE), 'utf8'));
export const viaPlugin = (/** @type {ReturnType<typeof world>} */ w, /** @type {string[]} */ more = []) => install(w, ['--via', 'plugin', ...more]);
export const onMain = (/** @type {ReturnType<typeof world>} */ w, /** @type {string} */ name, /** @type {string[]} */ args) => execFileSync('git', ['--git-dir', path.join(w.hub, OWNER, `${name}.git`), ...args], { encoding: 'utf8' });

/** Your own HOME as the person's commands leave it, all but `skip`: the crontab line, the timer's link, gh and claude, the push's no, the trust of the conductors' folder. */
export function yourMachine(/** @type {ReturnType<typeof world>} */ w, /** @type {string} */ name, skip = '') {
  const bin = path.join(w.home, '.local', 'bin');
  const wants = path.join(w.home, '.config', 'systemd', 'user', 'timers.target.wants');
  const conductors = path.join(w.home, '.rational-trains', 'deployments', name, 'conductors');
  const push = path.join(w.home, '.config', 'rt-train', `dispatch-${name}.env`);
  for (const p of [bin, wants, push, path.join(w.home, '.claude.json'), path.join(w.hub, 'crontab')]) fs.rmSync(p, { recursive: true, force: true });
  if (skip !== 'crontab') w.install([name]);
  for (const [what, file, text = ''] of [['tools', path.join(bin, 'gh')], ['tools', path.join(bin, 'claude')], ['timer', path.join(wants, `${OLD_MACHINE_NAMES.watchdog}@${name}.timer`)], ['push', push, 'WATCHDOG_NOTIFY_CMD=\n']]) {
    if (skip === what) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const trust = { projects: { [conductors]: { hasTrustDialogAccepted: true } } };
  fs.writeFileSync(skip === 'trust' ? path.join(w.scratch, `${name}.profiles`, 'profile', '.claude', '.claude.json') : path.join(w.home, '.claude.json'), JSON.stringify(trust));
}

export async function created() {
  const w = world();
  assert.equal((await w.run(['--create', '--owner', OWNER, '--count', '1'])).code, 0);
  return w;
}

/** N, the factory's v0.2.0 (or `n`), and N+1, the candidate's v0.3.0 (or `next`), installed through the plugin as a cloud repository (or a local one), at the update rung. */
export async function atTheUpdate(/** @type {Record<string, unknown>} */ more = {}, { n = '0.2.0', next = '0.3.0', local = false } = {}) {
  const w = world();
  const built = candidate(n, next);
  published(w, { n, from: built.candidate, artifact: built.n });
  const [one, own] = names(2);
  const made = await w.run(['--create', '--owner', OWNER, '--count', '1', '--initial', `v${n}`, '--target', `v${next}`, '--from', built.candidate, '--source', FACTORY]);
  assert.equal(made.code, 0, made.text);
  w.set({ proof: 'arrived', ...more });
  const first = await w.run(['--install', '--via', 'plugin', ...(local ? ['--mode', 'local'] : ['--mode', 'cloud', '--project', PROJECT])]);
  assert.equal(first.code, 3, first.text);
  yourMachine(w, one);
  const profile = path.join(w.scratch, `${one}.profiles`, 'profile');
  const clone = path.join(w.scratch, one);
  return { w, one, own, sys: path.join(w.scratch, own), profile, clone, copy: () => fs.readFileSync(path.join(clone, 'rational-trains', 'VERSION'), 'utf8').trim() };
}
