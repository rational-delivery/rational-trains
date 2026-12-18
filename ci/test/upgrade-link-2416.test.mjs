import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';

const page = fs.readFileSync(path.join(systemRoot(), 'train/ops/index.html'), 'utf8');
const fn = (name) => {
  const src = page.match(new RegExp(`^const ${name} = .*`, 'm'))?.[0];
  assert.ok(src, `the page declares ${name}`);
  return new Function(`${src}\nreturn ${name};`)();
};

test('[2416-9ecdff] the header always links Upgrade to #upgrade; Open in browser starts hidden and shows only in a frame', () => {
  const header = page.slice(page.indexOf('<header>'), page.indexOf('</header>'));
  assert.match(header, /<a id="upLink" href="#upgrade" title="Upgrade[^"]*">/);
  assert.doesNotMatch(header, /id="upLink"[^>]*hidden/);
  assert.match(header, /<a id="openOut" hidden /);
  assert.match(page, /#openOut\[hidden\]\{display:none\}/);
  assert.match(page, /out\.hidden = !framed\(window\);/);
  const framed = fn('framed');
  const top = {}; top.top = top;
  assert.equal(framed(top), false);
  assert.equal(framed({ top }), true);
});

test('[2416-27a3e5] the icon carries the version line state while due, and is quiet but present when current', () => {
  const said = fn('upLinkSaid');
  assert.deepEqual(said({ title: 'Upgrade to 0.8.7' }, 0), { due: true, title: 'Upgrade: Upgrade to 0.8.7' });
  assert.deepEqual(said(null, 2), { due: true, title: 'Upgrade: 2 parts behind' });
  assert.deepEqual(said(null, 1), { due: true, title: 'Upgrade: 1 part behind' });
  const quiet = said(null, 0);
  assert.equal(quiet.due, false);
  assert.match(quiet.title, /^Upgrade: /);
  assert.match(page, /\$\('#upLink'\)\.classList\.toggle\('due', ul\.due\)/);
});
