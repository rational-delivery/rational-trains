// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

import { treeFiles } from '../../lib/boundary.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { figures, graphOf, main, reachOf, report } from '../static/reach.mjs';

const ROOT = systemRoot();
const CRON = 'train/dispatch-cron.mjs';

/** @param {Record<string, string>} tree */
const graph = (tree) => graphOf(Object.keys(tree), (rel) => tree[rel]);

// protects: a kind of import left out of the closure, or a type, a package, a test or the module itself counted (unit)
test('[2122-35d022] the closure follows import, export from and import(), and counts only the own files it loads', () => {
  const g = graph({
    'a.mjs': "import fs from 'node:fs';\nimport ts from 'typescript';\nimport { b } from './lib/b.mjs';\nimport '../outside.mjs';\n/** @typedef {import('./typed.mjs').T} T */",
    'lib/b.mjs': "export * from './c.mjs';\nexport const quote = /[`'\"]/;\nexport const load = () => import('../d.mjs');\nexport const text = \"import('./typed.mjs')\";",
    'lib/c.mjs': "import '../a.mjs';\nimport './b.mjs';",
    'd.mjs': "import './e.ts';\nimport './test/helper.mjs';",
    'e.ts': '',
    'typed.mjs': '',
    'test/helper.mjs': "import '../typed.mjs';",
  });
  assert.deepEqual([...g.keys()], ['a.mjs', 'lib/b.mjs', 'lib/c.mjs', 'd.mjs', 'typed.mjs']);
  assert.deepEqual(['a.mjs', 'lib/b.mjs', 'd.mjs', 'typed.mjs'].map((rel) => reachOf(g, rel)), [4, 4, 1, 0]);
});

// protects: a figure off by one rank, or an import inside one folder or into a light module counted as across (unit)
test('[2122-35d022] the median, p90, the twenty largest and the imports across folders into a module of 100 files or more', () => {
  // A chain of 120 in one folder: chain/i loads the i below it.
  const chain = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`chain/${i}.mjs`, i ? `import './${i - 1}.mjs';` : '']));
  const f = figures(graph({ ...chain, 'top/heavy.mjs': "import '../chain/100.mjs';", 'top/light.mjs': "import '../chain/99.mjs';" }));
  assert.deepEqual([f.modules, f.median, f.p90], [122, 60, 107]);
  assert.equal(f.largest.length, 20);
  assert.deepEqual(f.largest.slice(0, 2), [['chain/119.mjs', 119], ['chain/118.mjs', 118]]);
  assert.deepEqual(f.across, [['top -> chain', 1]]);
});

// protects: the command printing other figures than it worked out, or a mistyped module read as one that loads nothing (unit)
test('[2122-35d022] the report prints each figure and the named modules, and refuses a module that is not there', () => {
  const g = graph({ 'a.mjs': "import './b.mjs';", 'b.mjs': '' });
  assert.equal(
    report(g, ['b.mjs']),
    ['files a module loads by its imports, over 2 modules outside the tests: median 0, p90 1', 'the 2 largest:', '    1  a.mjs', '    0  b.mjs', 'imports from another folder into a module that loads 100 files or more: 0', 'named:', '    0  b.mjs'].join('\n'),
  );
  assert.throws(() => report(g, ['b.mjs', 'c.mjs']), /^Error: no module outside the tests is c\.mjs$/);
  assert.throws(() => report(graph({})), /^Error: no module here$/);
});

// protects: the command's count drifting from the walk that holds dispatch-cron.mjs under 25 files, #2118's (integration)
test("[2122-35d022] over this repository, dispatch-cron.mjs's count is the one #2118's test takes", () => {
  const seen = new Set([CRON]);
  for (const rel of seen) {
    if (!rel.endsWith('.mjs')) continue;
    for (const i of ts.preProcessFile(fs.readFileSync(path.join(ROOT, rel), 'utf8')).importedFiles) if (i.fileName.startsWith('.')) seen.add(path.posix.join(path.posix.dirname(rel), i.fileName));
  }
  const lines = main([CRON]).split('\n');
  assert.equal(lines.at(-1), `${String(seen.size - 1).padStart(5)}  ${CRON}`);
  const modules = treeFiles(ROOT).filter((f) => f.endsWith('.mjs') && !/(?:^|\/)test\//.test(f)).length;
  assert.match(lines[0], new RegExp(`over ${modules} modules outside the tests: median \\d+, p90 \\d+$`));
});
