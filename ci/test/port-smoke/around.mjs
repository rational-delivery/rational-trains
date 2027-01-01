// What stands around a ride (#2922): the settings' check, the scheduled jobs' check, the scheduled builds and the neutral
// command, each on a forge of another name, tool and address.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { renderBuild } from '../../cloud-checkout.mjs';
import { NAMES_ENV, REPO } from '../../../lib/test-names.mjs';
import { chosenHost, valueOf } from '../../../lib/code-host/hosts.mjs';
import { wordsOf } from '../../../lib/code-host/words.mjs';
import { checkSettings, loadConfig } from '../../../lib/config.mjs';
import { systemRoot } from '../../../lib/system-root.mjs';
import { hostRefusal } from '../../../train/car-identity.mjs';
import { checkDeployment } from '../../../train/deployment.mjs';
import { main } from '../../../train/host.mjs';

const GITHUB = chosenHost();
export const HOST = 'code.example';
const REMOTE = `ssh://git@${HOST}:2222/${REPO}.git`;
const TRUST = `[${HOST}]:2222 ssh-ed25519 AAAAfake1`;

/** A code host of its own name, tool, sign-in, address and key, with no board; its pull requests and issues are `ports`. @param {object} ports */
export const forgeOver = (ports) => ({
  ...GITHUB,
  host: HOST,
  origin: `https://${HOST}/`,
  needs: { name: 'Code Example', tools: ['ce'], login: { key: 'ce', label: 'ce logged in', variables: [], ask: ['/bin/true'] } },
  words: { ...wordsOf(GITHUB), newPr: 'ce pull open', mergePr: (n, repo) => `ce pull merge ${n} of ${repo}` },
  checkout: { remote: () => REMOTE, knownHosts: TRUST },
  ownPr: () => { throw new Error('no pull requests found for the branch'); },
  runner: ([noun, verb, n]) => (noun === 'issue' && verb === 'view' ? valueOf(ports.tracker.issue(Number(n), ['title'])).title : assert.fail(`${noun} ${verb}`)),
  boards: null,
  ports: () => ports,
});

/** The settings' check of a deployment on the forge. @param {string} root @param {ReturnType<typeof forgeOver>} forge */
export function settingsSaid(root, forge) {
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains.env'), 'RT_REPO_OWNER=acme\nRT_REPO_NAME=shop\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n');
  const probes = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
  return checkSettings({ env: {}, root, localDir: null, probes, needs: forge.needs, logins: { claude: () => 'a login', gcloud: () => null, codex: () => null } });
}

/** The check of what the scheduled jobs find, on a machine that has every command but those `missing`. @param {string} root @param {ReturnType<typeof forgeOver>} forge @param {string[]} [missing] */
export async function scheduledSaid(root, forge, missing = []) {
  const refuse = () => { throw new Error('not read here'); };
  const looked = [];
  const run = (file, args) => {
    const tool = file === 'sh' ? path.basename(String(args.at(-1))) : null;
    if (!tool) return null;
    looked.push(tool);
    return missing.includes(tool) ? null : `/usr/bin/${tool}\n`;
  };
  const { lines } = await checkDeployment({ host: forge, env: { HOME: root, RT_PLATFORM_STANDIN: 'linux' }, root, home: root, codeRoot: root, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: { gcloud: () => null }, gh: refuse, run, query: async () => refuse(), secret: refuse, httpStatus: async () => 0, codexSandbox: () => ({ ok: true }) });
  return { lines, looked };
}

/** Both scheduled builds, rendered and not sent. @param {ReturnType<typeof forgeOver>} forge */
export const buildsOf = (forge) =>
  ['ci/coverage-daily-build.json', 'ci/nightly-train-build.json'].map((file) => {
    const text = renderBuild(fs.readFileSync(path.join(systemRoot(), file), 'utf8'), loadConfig({ root: null, env: NAMES_ENV }), { host: forge });
    return JSON.parse(text).steps.find((s) => s.id === 'clone').args[1];
  });

/** The one command of an agent, as the car's identity lets it through: refused before it runs, or run on the forge. @param {ReturnType<typeof forgeOver>} forge @param {string[]} args */
export function carSays(forge, args) {
  const refused = hostRefusal(args, REPO);
  if (refused) return { refused };
  const said = { out: '', err: '' };
  const code = main(args, { host: forge, repo: REPO, spawn: (cmd) => assert.fail(`${cmd} was started`), out: (t) => (said.out += t), err: (t) => (said.err += t) });
  return { code, ...said };
}
export { REMOTE, TRUST };
