#!/usr/bin/env node
// @ts-check
//   node quality/bench/container.mjs --serve <container> [--docker docker] [--timeout 600]
// The task container's one tool for an arm's agent: an MCP server on stdio whose `run` executes a command in it.
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { parseArgs } from 'node:util';

import { isMain, runMain } from '../../lib/main.mjs';

export const WORKDIR = '/testbed';
export const TOOL_NAME = 'run';
const OUTPUT_CAP = 30_000;

/** @typedef {{ code: number | null, stdout: string, all: string, seconds: number, timedOut: boolean }} Ran */

/**
 * @param {string} bin @param {string[]} args
 * @param {{ timeoutSec?: number, input?: string, cwd?: string, env?: NodeJS.ProcessEnv }} [o]
 * @returns {Promise<Ran>}
 */
export function run(bin, args, { timeoutSec = 0, input = '', cwd, env } = {}) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: timeoutSec > 0 });
    let stdout = '';
    let all = '';
    let timedOut = false;
    let done = false;
    const finish = (/** @type {number | null} */ code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, all, seconds: (Date.now() - t0) / 1000, timedOut });
    };
    // The whole group: the agent's MCP server and its docker exec go with it.
    const timer = timeoutSec > 0 ? setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-(child.pid ?? 0), 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutSec * 1000) : undefined;
    child.stdout.on('data', (d) => ((stdout += d), (all += d)));
    child.stderr.on('data', (d) => (all += d));
    child.on('error', (e) => ((all += e.message), finish(null)));
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** @param {string} text */
export const clip = (text) => (text.length > OUTPUT_CAP ? `[${text.length - OUTPUT_CAP} characters cut]\n${text.slice(-OUTPUT_CAP)}` : text);

/** By digest, never by tag. @param {{ image: string, digest: string }} task */
export const imageRef = (task) => `${task.image.replace(/:[^/@]*$/, '')}@${task.digest}`;

/** @param {string} name @param {string} command @param {number} timeoutSec */
export const execArgs = (name, command, timeoutSec) => ['exec', '-w', WORKDIR, name, 'timeout', '-k', '10', String(timeoutSec), 'bash', '-lc', command];

/** Copies the image's repository into `worktree`, then starts the container with it mounted and no network. @param {string} docker @param {{ image: string, digest: string }} task @param {{ name: string, worktree: string }} o */
export async function startTask(docker, task, { name, worktree }) {
  const ref = imageRef(task);
  const must = async (/** @type {string[]} */ args) => {
    const r = await run(docker, args);
    if (r.code !== 0) throw new Error(`docker ${args[0]} failed (exit ${r.code}): ${r.all.trim().slice(-400)}`);
  };
  await must(['pull', '-q', ref]);
  await must(['create', '--name', `${name}-src`, '--entrypoint', 'sleep', ref, 'infinity']);
  try {
    await must(['cp', `${name}-src:${WORKDIR}/.`, worktree]);
  } finally {
    await run(docker, ['rm', '-f', `${name}-src`]);
  }
  await must(['run', '-d', '--name', name, '--network', 'none', '-v', `${worktree}:${WORKDIR}`, '-w', WORKDIR, '--entrypoint', 'sleep', ref, 'infinity']);
}

/** Gives the files the container wrote back to this user, then removes it. @param {string} docker @param {string} name */
export async function removeTask(docker, name) {
  const owner = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
  await run(docker, ['exec', name, 'chown', '-R', owner, WORKDIR], { timeoutSec: 300 });
  const r = await run(docker, ['rm', '-f', name], { timeoutSec: 120 });
  if (r.code !== 0) throw new Error(`docker rm ${name} failed (exit ${r.code}): ${r.all.trim().slice(-200)}`);
}

export const TOOL = Object.freeze({
  name: TOOL_NAME,
  description: `Runs a bash command in the task's container (cwd ${WORKDIR}, the repository you edit, with its environment installed; no network). Returns its output and exit code.`,
  inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
});

/** @param {{ docker: string, name: string, timeoutSec: number, input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream }} o */
export function serve({ docker, name, timeoutSec, input = process.stdin, output = process.stdout }) {
  const send = (/** @type {object} */ msg) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  const lines = readline.createInterface({ input });
  lines.on('line', async (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params } = msg ?? {};
    if (id === undefined || id === null) return;
    if (method === 'initialize') return send({ id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'rtb-container', version: '1' } } });
    if (method === 'ping') return send({ id, result: {} });
    if (method === 'tools/list') return send({ id, result: { tools: [TOOL] } });
    const command = params?.arguments?.command;
    if (method === 'tools/call' && params?.name === TOOL_NAME && typeof command === 'string') {
      const r = await run(docker, execArgs(name, command, timeoutSec));
      return send({ id, result: { content: [{ type: 'text', text: `${clip(r.all)}\n[exit ${r.code}]` }], isError: r.code !== 0 } });
    }
    send({ id, error: { code: -32601, message: `no such method or tool: ${method} ${params?.name ?? ''}`.trim() } });
  });
  return new Promise((resolve) => lines.on('close', resolve));
}

async function main() {
  const { values: a } = parseArgs({ options: { serve: { type: 'string' }, docker: { type: 'string', default: 'docker' }, timeout: { type: 'string', default: '600' } } });
  if (!a.serve) throw new Error('usage: container.mjs --serve <container> [--docker docker] [--timeout 600]');
  await serve({ docker: a.docker, name: a.serve, timeoutSec: Number(a.timeout) || 600 });
}

if (isMain(import.meta.url)) runMain('rtb-container', main, { what: 'no container tool served' });
