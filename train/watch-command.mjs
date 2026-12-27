#!/usr/bin/env node
// node rational-trains/train/watch-command.mjs <train>   prints this deployment's command to watch the train, then the one to attach to it
import { isMain } from '../lib/main.mjs';
import { config } from './dispatch.mjs';
import { LEAVE, watchSaid } from './arrival.mjs';

if (isMain(import.meta.url)) {
  const n = process.argv[2] ?? '';
  if (!/^\d+$/.test(n)) {
    process.stderr.write('usage: watch-command.mjs <train number>\n');
    process.exit(64);
  }
  const said = watchSaid(config(), Number(n));
  process.stdout.write(`${said.watch}\n${said.attach}   (${LEAVE})\n`);
}
