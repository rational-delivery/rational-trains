// The traps (#2922): each tool that reaches an account stands first on PATH, and each way out of a process is refused; both
// write down what was asked, here and in every node child, which imports this file too. With RT_SMOKE_HERE a server of the test's
// own, on 127.0.0.1, is no way out (#2968).
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS = ['gh', 'gcloud', 'bq', 'curl', 'wget', 'ssh'];

if (!process.env.RT_SMOKE_ASKED) {
  const bin = path.join(process.env.HOME, 'traps');
  fs.mkdirSync(bin);
  process.env.RT_SMOKE_ASKED = path.join(process.env.HOME, 'asked');
  for (const tool of TOOLS) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "$RT_SMOKE_ASKED"\nexit 1\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--import=${fileURLToPath(import.meta.url)}`].filter(Boolean).join(' ');
}

const refuse = (what) => {
  fs.appendFileSync(process.env.RT_SMOKE_ASKED, `${what}\n`);
  throw new Error(`the network is refused: ${what}`);
};
const HERE = '127.0.0.1';
const [request, connection] = [globalThis.fetch, net.Socket.prototype.connect];
const isHere = (host) => Boolean(process.env.RT_SMOKE_HERE) && host === HERE;
globalThis.fetch = async (url, init) => (isHere(new URL(url?.url ?? url).hostname) ? request(url, init) : refuse(`request ${url?.url ?? url}`));
net.Socket.prototype.connect = new Proxy(connection, {
  apply: (connect, socket, args) => {
    const [to] = args.flat();
    return isHere(to?.host) ? Reflect.apply(connect, socket, args) : refuse(`connection ${typeof to === 'object' ? (to.host ?? to.path) : to}`);
  },
});

/** What was asked of an account or the network since it was last read, a line each. */
export function asked() {
  if (!fs.existsSync(process.env.RT_SMOKE_ASKED)) return '';
  const said = fs.readFileSync(process.env.RT_SMOKE_ASKED, 'utf8');
  fs.rmSync(process.env.RT_SMOKE_ASKED);
  return said;
}
