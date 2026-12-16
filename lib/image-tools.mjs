// The runner image's analysers as a machine installs them by hand (#747): the pins are the Dockerfile's ARG lines.
import fs from 'node:fs';
import path from 'node:path';
import { systemRoot } from './system-root.mjs';
import { NO_ENGINE } from './test-executor/select.mjs';

export { chosenExecutor, elsewhere, engineOf, NO_ENGINE } from './test-executor/select.mjs';

export const DOCKERFILE = path.join(systemRoot(), 'ci', 'test-runner.Dockerfile');
/** The stage adapters that run a command from the machine (their FROM_PATH, FROM_DIRS). */
export const IMAGE_ADAPTERS = Object.freeze(['semgrep', 'gitleaks', 'osv', 'crapper', 'mutator']);

const BIN = '$HOME/.local/bin';
const TOOLS = '$HOME/.local/share/rational-trains-tools';

/** @param {string} text the Dockerfile @returns {Record<string, string>} */
function imagePins(text) {
  const pins = Object.fromEntries([...text.matchAll(/^ARG\s+([A-Z0-9_]+)=(\S+)\s*$/gm)].map((m) => [m[1], m[2]]));
  const rules = text.match(/cp -r --parents (.+?) \/opt\/semgrep-rules\//);
  if (rules) pins.SEMGREP_RULES_FOLDERS = rules[1];
  const unclebob = text.match(/\/opt\/unclebob\/bin\/pip install([\s\S]*?)\n\s*&&/);
  if (unclebob) pins.UNCLEBOB_PACKAGES = [...unclebob[1].matchAll(/"([^"]+)"/g)].map((m) => m[1].replace(/\$\{(\w+)\}/g, (_, name) => pin(pins, name))).join('\n');
  return pins;
}

/** @param {Record<string, string>} pins @param {string} name */
const pin = (pins, name) => {
  if (!pins[name]) throw new Error(`ci/test-runner.Dockerfile has no ${name}`);
  return pins[name];
};

/** @param {string} venv @param {string[]} packages @param {string[]} bins */
const venvInstall = (venv, packages, bins) =>
  `mkdir -p ${BIN} && python3 -m venv ${TOOLS}/${venv} && ${TOOLS}/${venv}/bin/pip install ${packages.map((p) => `"${p}"`).join(' ')} && ln -sf ${bins.map((b) => `${TOOLS}/${venv}/bin/${b}`).join(' ')} ${BIN}/`;

/**
 * The one command that installs what an adapter misses, at the image's pin; it is said, never run.
 * @param {string} missing a command from FROM_PATH, or a folder from FROM_DIRS
 * @param {{ pins: Record<string, string>, platform: string, arch: string }} where
 */
export function installCommand(missing, { pins, platform, arch }) {
  const goArch = arch === 'arm64' ? 'arm64' : 'amd64';
  // #2231: the image pins linux's amd64 and arm64 downloads alone.
  const pinned = platform === 'linux' && (arch === 'x64' || arch === 'arm64') ? `_${goArch.toUpperCase()}` : null;
  const unclebob = () => venvInstall('unclebob', pin(pins, 'UNCLEBOB_PACKAGES').split('\n'), ['crapper', 'mutator']);
  switch (missing) {
    case 'semgrep':
      return venvInstall('semgrep', [`semgrep==${pin(pins, 'SEMGREP_VERSION')}`], ['semgrep']);
    case 'crapper':
    case 'mutator':
      return unclebob();
    case 'osv-scanner': {
      const v = pin(pins, 'OSV_SCANNER_VERSION');
      const get = `mkdir -p ${BIN} && curl -fsSL "https://github.com/google/osv-scanner/releases/download/v${v}/osv-scanner_${platform}_${goArch}" -o ${BIN}/osv-scanner`;
      return `${get}${pinned ? ` && echo "${pin(pins, `OSV_SCANNER_SHA256${pinned}`)}  ${BIN}/osv-scanner" | sha256sum -c -` : ''} && chmod +x ${BIN}/osv-scanner`;
    }
    case 'gitleaks': {
      const v = pin(pins, 'GITLEAKS_VERSION');
      const url = `https://github.com/gitleaks/gitleaks/releases/download/v${v}/gitleaks_${v}_${platform}_${arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`;
      const tgz = '/tmp/gitleaks.tgz';
      return `mkdir -p ${BIN} && curl -fsSL "${url}" -o ${tgz}${pinned ? ` && echo "${pin(pins, `GITLEAKS_SHA256${pinned}`)}  ${tgz}" | sha256sum -c -` : ''} && tar -xzf ${tgz} -C ${BIN} gitleaks`;
    }
    default: {
      // #747: FROM_DIRS's one folder is semgrep's rules; the image's own are under /opt, root's.
      const commit = pin(pins, 'SEMGREP_RULES_COMMIT');
      const sudo = missing.startsWith('/opt/') ? 'sudo ' : '';
      const folders = pin(pins, 'SEMGREP_RULES_FOLDERS').split(/\s+/).map((f) => `semgrep-rules-${commit}/${f}`).join(' ');
      return `${sudo}mkdir -p ${missing} && curl -fsSL "https://codeload.github.com/semgrep/semgrep-rules/tar.gz/${commit}" | ${sudo}tar -xz -C ${missing} --strip-components=1 ${folders}`;
    }
  }
}

/**
 * This machine's analysers for the test executor's choice (#747, #2221): what each adapter misses, with its command; installs nothing.
 * @param {{ executor: string, engine: string | null, missing: Record<string, string | null>, pins: Record<string, string>, platform: string, arch: string, show: string }} o show: the command that prints the install commands (#1105)
 * @returns {{ ok: boolean, note: string, warn?: true, commands?: string[] }} not ok: an image no engine runs, which stops every run (#2168)
 */
export function analysersVerdict({ executor, engine, missing, pins, platform, arch, show }) {
  if (executor === 'cloud-build' || executor === 'kubernetes') return { ok: true, note: `in the runner image, where RT_TEST_EXECUTOR=${executor} runs the step` };
  const imaged = executor === 'image' || executor === 'image,local';
  if (imaged && engine) return { ok: true, note: `in the runner image (RT_TEST_EXECUTOR=${executor}, ${engine})` };
  if (executor === 'image') return { ok: false, note: `RT_TEST_EXECUTOR=image, and ${NO_ENGINE}: every run on this machine stops, exit 64, until one answers; RT_TEST_EXECUTOR=image,local runs on this machine's tools then` };
  const lacking = Object.values(missing).flatMap((m) => (m ? m.split(', ') : []));
  const present = Object.entries(missing).filter(([, m]) => !m).map(([tool]) => tool);
  if (!lacking.length) return { ok: true, note: `${present.join(', ')} on this machine` };
  const commands = [...new Set(lacking.map((m) => installCommand(m, { pins, platform, arch })))];
  const image = engine && executor === 'local' ? `; or RT_TEST_EXECUTOR=image runs the step in the runner image, which has them all (${engine})` : '';
  const noEngine = imaged ? ` (RT_TEST_EXECUTOR=image,local, and ${NO_ENGINE})` : '';
  return { ok: true, warn: true, note: `missing ${lacking.join(', ')}${noEngine}: \`${show}\` prints the ${commands.length === 1 ? 'command that installs it' : `${commands.length} commands that install them`}${image}${present.length ? `; present: ${present.join(', ')}` : ''}`, commands };
}

/** @param {string} [file] */
export const readImagePins = (file = DOCKERFILE) => imagePins(fs.readFileSync(file, 'utf8'));
