import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PR_HEAD_FIELDS } from '../../../train/release-queue.mjs';
import { systemPrefix } from '../../../lib/system-root.mjs';
import { trackerAnswer } from '../../../ci/test/fixtures/tracker-gh.mjs';

export const CHANGELOG = (entries) => `# Changelog\n\n<!-- new entries go directly below this line -->\n${entries.map((e) => `\n${e}`).join('')}`;
export const WHATSNEW = (entries) => `<!--\n  rules\n-->\n${entries.map((e) => `\n${e}`).join('')}`;
export const entry = (v, text) => `## ${v} — 2026-10-08\n\n- ${text}\n`;
export const wn = (v, text) => `## ${v}\n\n${text}\n`;

export function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  };
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  w('VERSION', '0.1.10.0\n');
  w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.10"\n}\n');
  w('apps/web/src/utils/changelog.generated.json', '["0.1.10"]\n');
  w('CHANGELOG.md', CHANGELOG([entry('0.1.10', 'ten')]));
  w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.10', 'Ten.')]));
  w('apps/web/scripts/generate-changelog.mjs', "import fs from 'node:fs';\nconst v = fs.readFileSync('VERSION', 'utf8').trim().split('.').slice(0, 3).join('.');\nfs.writeFileSync('apps/web/src/utils/changelog.generated.json', JSON.stringify([v]) + '\\n');\n");
  w('src/shared.js', 'export const a = 1;\n');
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  return { dir, work, g, w, git, write };
}

export function shIn(work, { testsFail = false, headRefName = 'car', headOf = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim() } = {}) {
  const calls = [];
  let pushed = null;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === `${systemPrefix()}ci/cloud-test.sh`) {
      if (testsFail) throw new Error(`${systemPrefix()}ci/cloud-test.sh exited 1`);
      return '';
    }
    if (cmd === 'gh') {
      if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName, headRefOid: headOf(), title: 'v0.1.11.0 feat: ours (#9)' });
      if (args[1] === 'view' && args.includes('title')) return 'v0.1.11.0 feat: ours (#9)\n';
      if (args[1] === 'view' && args.includes('state')) return 'MERGED\n';
      if (args[1] === 'view' && args.includes('headRefName')) return 'car\n';
      if (args[1] === 'view' && args.includes('headRefOid')) return `${pushed}\n`;
      const tracked = trackerAnswer(args);
      if (tracked !== null) return tracked;
      return '';
    }
    if (cmd === 'node' && (args[0] === `${systemPrefix()}quality/prod-verify.mjs` || args[0] === `${systemPrefix()}train/preview-verify.mjs`)) return '';
    if (cmd === 'git' && args[0] === 'push') {
      pushed = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim();
      return '';
    }
    return execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  return { sh, calls };
}

export const inDir = async (dir, fn) => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(before);
  }
};

export function trainCar({ moved = false } = {}) {
  const r = repo();
  r.g('checkout', '-qb', 'train/0.5.x');
  r.g('push', '-q', 'origin', 'train/0.5.x');
  r.g('checkout', '-qb', 'feat/9-car');
  r.w('src/car.js', 'export const car = 1;\n');
  r.w('changelog.d/9.md', '- **A car.** It does a thing (#9).\n');
  r.g('add', '-A');
  r.g('commit', '-qm', 'car');
  if (moved) {
    r.g('checkout', '-q', 'train/0.5.x');
    r.w('src/other.js', 'export const other = 1;\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'another car');
    r.g('push', '-q', 'origin', 'train/0.5.x');
    r.g('checkout', '-q', 'feat/9-car');
  }
  return { ...r, head: r.g('rev-parse', 'HEAD').trim(), short: r.g('rev-parse', '--short', 'HEAD').trim() };
}
