import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { REPO } from '../../lib/test-names.mjs';
import { sourceRepo, templatesOf } from '../../lib/code-host/remotes.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { iconOf } from '../../train/ops/core/base.mjs';

const page = fs.readFileSync(path.join(systemRoot(), 'train/ops/index.html'), 'utf8');

function rendered(t) {
  const helpers = ['esc', 'fill', 'gh', 'outLink', 'link', 'stateTag', 'lagTag'].map((name) => {
    const source = page.match(new RegExp(`^const ${name} = .*`, 'm'))?.[0];
    assert.ok(source, `the page declares ${name}`);
    return source;
  });
  const card = page.slice(page.indexOf('const goSaid = '), page.indexOf('\nconst until = '));
  assert.ok(card.includes('function trainCard('), 'the page declares trainCard');
  const empty = () => '';
  const trainCard = new Function('URLS', 'store', 'V', 'progressLine', 'saidHtml', 'aliveHtml', 'ago',
    `${helpers.join('\n')}\n${card}\nreturn trainCard;`)(
    templatesOf(sourceRepo(REPO)), { open: { [t.n]: false } }, { details: {} }, empty, empty, empty, empty,
  );
  return trainCard(t);
}

for (const kind of ['standard', 'cart', 'ambulance']) {
  for (const [state, tail] of [['planned', false], ['ready', false], ['running', false], ['arrived', true], ['arrived', false], ['closed', false]]) {
    test(`[2272-95c515] ${kind}, ${state}${tail ? ' with an open tail' : ''}: the linked number sits beside the icon before the state`, () => {
      const t = {
        n: 2755, kind, icon: iconOf(kind), state, tail,
        version: '0.9.12', name: 'A train with a long short name',
        cars_done: 12, cars_total: 12, go_all: true, manual_open: 1,
      };
      const html = rendered(t);
      const head = html.match(/<div class="sum">([\s\S]*?)<\/div>/)?.[1];
      assert.ok(head, 'the rendered card has a head');
      const links = [...head.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g)]
        .filter((m) => m[2] === `#${t.n}`);
      assert.equal(links.length, 1, 'the head shows the train number once as a link');
      assert.equal(links[0][1], `https://github.com/${REPO}/issues/${t.n}`, 'the number links to the train issue');
      const text = head.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      const prefix = `${t.icon} #${t.n} ${tail ? 'tail' : state}`;
      assert.ok(text.startsWith(prefix), `the head must start with "${prefix}"; got "${text}"`);
      assert.ok(links[0].index < head.indexOf('class="name"'), 'the number is outside the truncating name cell');
    });
  }
}
