#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/thinking-probe.mjs [gemini-4-argon gemini-3.1-pro-preview ...]
// What the pinned Gemini CLI sends per model under gemini-settings.json, to a stand-in endpoint: offline, no cost.
// Exit 0 when every model went out HIGH, temperature 1, the read-only tools alone; 1 otherwise; 2 with no gemini.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from '../lib/main.mjs';

const SETTINGS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'gemini-settings.json');

export function probe(model, { settings = SETTINGS, gemini = 'gemini', timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {}
        seen.push({ url: req.url.replace(/\?.*$/, ''), json });
        const reply = { candidates: [{ content: { role: 'model', parts: [{ text: 'NO FINDINGS' }] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 } };
        const stream = req.url.includes('streamGenerateContent');
        res.writeHead(200, { 'content-type': stream ? 'text/event-stream' : 'application/json' });
        res.end(stream ? `data: ${JSON.stringify(reply)}\n\n` : JSON.stringify(req.url.includes('countTokens') ? { totalTokens: 10 } : reply));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-probe-home-'));
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-probe-cwd-'));
      fs.mkdirSync(path.join(home, '.gemini'));
      fs.copyFileSync(settings, path.join(home, '.gemini', 'settings.json'));
      // Vertex express mode: an API key, so nothing is fetched from Google to sign the request.
      const env = { PATH: process.env.PATH, HOME: home, GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_API_KEY: 'stand-in', GOOGLE_VERTEX_BASE_URL: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`, GEMINI_CLI_NO_RELAUNCH: 'true' };
      const child = spawn(gemini, ['-m', model, '--approval-mode', 'plan', '--skip-trust', '-o', 'stream-json', '-p', 'Answer NO FINDINGS.'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d) => (stderr += d));
      child.stdout.resume();
      const kill = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      const done = (exit) => {
        clearTimeout(kill);
        server.close();
        fs.rmSync(home, { recursive: true, force: true });
        fs.rmSync(cwd, { recursive: true, force: true });
        const generate = seen.find((s) => /:(stream)?generateContent$/i.test(s.url));
        const config = generate?.json?.generationConfig ?? null;
        resolve({
          model,
          exit,
          sentTo: generate ? generate.url.split('/').pop().split(':')[0] : null,
          thinkingLevel: config?.thinkingConfig?.thinkingLevel ?? null,
          temperature: config?.temperature ?? null,
          tools: (generate?.json?.tools ?? []).flatMap((t) => (t.functionDeclarations ?? []).map((f) => f.name)).sort(),
          stderrTail: generate ? undefined : stderr.split('\n').filter((l) => l.trim()).slice(-3).join('\n'),
        });
      };
      child.on('error', () => done(null));
      child.on('exit', (code) => done(code));
    });
  });
}

const declaredTools = (settings = SETTINGS) => [...(JSON.parse(fs.readFileSync(settings, 'utf8')).tools?.core ?? [])].sort();

export const sound = (r, settings = SETTINGS) => r.exit === 0 && r.sentTo === r.model && r.thinkingLevel === 'HIGH' && r.temperature === 1 && r.tools.length > 0 && JSON.stringify(r.tools) === JSON.stringify(declaredTools(settings));

if (isMain(import.meta.url)) {
  const models = process.argv.slice(2).length ? process.argv.slice(2) : ['gemini-4-argon', 'gemini-3.1-pro-preview'];
  const version = spawnSync('gemini', ['--version'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-probe-v-')) } });
  if (version.error) {
    console.error('no gemini on PATH');
    process.exit(2);
  }
  console.error(`Gemini CLI ${version.stdout.trim()}, settings ${path.relative(process.cwd(), SETTINGS)}`);
  let ok = true;
  for (const model of models) {
    const r = await probe(model);
    ok &&= sound(r);
    console.log(JSON.stringify({ ...r, sound: sound(r) }));
  }
  process.exit(ok ? 0 : 1);
}
