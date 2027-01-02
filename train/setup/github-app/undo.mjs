#!/usr/bin/env node
// @ts-check
// node rational-trains/train/setup/github-app/undo.mjs [--root DIR]   the factory's GitHub App out of this checkout's settings (#2966)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { appFile, readApp, tokensIn } from '../../../lib/code-host/github/app/account.mjs';
import { checkoutRoot, ConfigError, ENV_FILE, isMainModule, loadSettings, primaryCheckout, readIfThere } from '../../../lib/settings.mjs';
import { applyFile, planFile } from '../../../lib/settings-file.mjs';
import { appAt, pageOf } from './github.mjs';
import { named } from './files.mjs';

const VARIABLE = 'RT_GITHUB_APP_FILE';

/** The App's page, where it is deleted; GitHub names whose it is. @param {string} file */
async function pageFor(file) {
  try {
    const { slug, owner, ownedBy } = await appAt(readApp(file));
    return pageOf(owner, ownedBy, slug);
  } catch {
    return null;
  }
}

/** @param {{ root: string, env?: Record<string, string | undefined>, say?: (line: string) => void }} o @returns {Promise<number>} */
export async function undo({ root, env = process.env, say = console.log }) {
  const home = env.HOME || os.homedir();
  const read = () => appFile(loadSettings({ env, root, repoRoot: root }), env);
  const file = read();
  if (!file) return say('no GitHub App is connected here: nothing to undo'), 0;
  const at = [root, primaryCheckout(root)].flatMap((dir) => (dir ? [path.join(dir, ENV_FILE)] : [])).find((f) => readIfThere(f) != null);
  if (at) applyFile(planFile({ file: at, level: 'local', entries: [{ variable: VARIABLE, value: null }] }));
  const left = read();
  if (left) return say(`❌ ${VARIABLE} is still set, outside ${ENV_FILE}: take it out of your shell, or of the machine's own settings files in ~/.config`), 1;
  fs.rmSync(tokensIn(env), { recursive: true, force: true });
  say(`✅ the App is out of ${ENV_FILE}, and its tokens are gone from this machine: the trains use your own login again`);
  say(`its key stays in ${named(home, file)}, which another installation here may use: delete the file where none does`);
  const page = await pageFor(file);
  say(`the App itself stays on GitHub until you delete it there${page ? `: ${page}/advanced` : ', on its page under Developer settings'}`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { root: { type: 'string' } } });
    const root = values.root ? path.resolve(values.root) : checkoutRoot();
    if (!root) throw new ConfigError('no checkout here: run it in your product, or give --root');
    process.exitCode = await undo({ root });
  } catch (error) {
    console.error(`❌ ${/** @type {Error} */ (error).message.split('\n')[0]}`);
    process.exitCode = 1;
  }
}
