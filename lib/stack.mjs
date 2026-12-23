// @ts-check
// The stack a repository is built on (#2602): the manifests it tracks, by kind and folder. A decision made on one stack is
// asked again on another, and newIn() names what is new.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { SYSTEM_FOLDER } from './system-root.mjs';

const NAMED = Object.freeze(['package.json', 'Cargo.toml', 'pyproject.toml', 'go.mod', 'pom.xml', 'Gemfile', 'composer.json', 'mix.exs', 'Package.swift', 'pubspec.yaml']);
/** A test's fixture holds a manifest that is data, nothing the repository builds. */
const FIXTURE = /(?:^|\/)(?:fixtures|__fixtures__|testdata)\//;

/** @param {string} name @returns {string | null} */
const kindOf = (name) => (NAMED.includes(name) ? name : /^build\.gradle(?:\.kts)?$/.test(name) ? 'build.gradle' : name.endsWith('.csproj') ? '*.csproj' : null);

/**
 * Each manifest among `files` as its folder and kind (`crates/core/Cargo.toml`, `src/App/*.csproj`), with the install's own
 * `inputs` (RT_INSTALL_INPUTS); the system's copy is left out (#404).
 * @param {readonly string[]} files @param {string | null} [inputs] @returns {string[]}
 */
export function manifestsIn(files, inputs = null) {
  const manifests = files.flatMap((file) => {
    const kind = file.startsWith(`${SYSTEM_FOLDER}/`) || FIXTURE.test(file) ? null : kindOf(path.posix.basename(file));
    return kind ? [path.posix.join(path.posix.dirname(file), kind)] : [];
  });
  return [...new Set([...manifests, ...(inputs?.split(' ').filter(Boolean) ?? [])])].sort();
}

/** The stack of the repository at `root`, from the files git tracks; throws where git lists none. @param {string} root @param {string | null} [inputs] */
export const stackOf = (root, inputs) => manifestsIn(execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, maxBuffer: 256 * 1024 * 1024 }).split('\0'), inputs);

/** What the stack of now holds that the one a decision was made on did not; a manifest that went away is nothing new. @param {readonly string[]} then @param {readonly string[]} now */
export const newIn = (then, now) => now.filter((manifest) => !then.includes(manifest));
