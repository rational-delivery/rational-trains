const PUBLIC = 'called by its path from outside the repository';
const BY_PATH = "ci/lib.sh and the telemetry receiver's deploy take it by its path";
const COPIED = 'the installed session hook copies it by its path';
const PORT = "the code host's port gathers these calls (#1582, train #2542)";
const EXECUTOR = 'the executor runs the steps of ci/ itself';
const LOGIC = 'logic, not a name to move down';
const LAZY = 'a require() on call, so a reader of the names alone never loads it';

/** What lib/ still imports from above (#2120): each importer with its modules and why. ci/test/lib-stays-below-2120.test.mjs reads it through the rules. */
const LIB_DEBT = {
  'lib/bundle.mjs': { 'cloud-reviewer/lib/scrub.mjs': BY_PATH, 'quality/journal.mjs': LOGIC },
  'lib/code-host/fake.mjs': { 'ci/ci-status.mjs': PORT },
  'lib/code-host/github/batch.mjs': { 'quality/gh.mjs': PORT, 'quality/gh/pages.mjs': PORT, 'quality/gh/twin-parts.mjs': PORT },
  'lib/code-host/github/board.mjs': { 'quality/gh.mjs': PORT, 'quality/gh/pages.mjs': PORT, 'quality/gh/twin-parts.mjs': PORT },
  'lib/code-host/github/issues.mjs': { 'ci/static/deps.mjs': PORT, 'quality/gh.mjs': PORT, 'quality/gh/pages.mjs': PORT, 'quality/gh/twin-parts.mjs': PORT },
  'lib/code-host/github/owners.mjs': { 'quality/gh.mjs': PORT, 'quality/gh/pages.mjs': PORT },
  'lib/code-host/github/pr.mjs': { 'ci/ci-status.mjs': PORT, 'train/release-artifact.mjs': PORT },
  'lib/code-host/github/workflows.mjs': { 'ci/ci-status.mjs': PORT, 'quality/gh/twins/pr.mjs': PORT },
  'lib/command-result.mjs': { 'cloud-reviewer/lib/scrub.mjs': BY_PATH },
  'lib/config.mjs': { 'train/release-files.mjs': LAZY },
  'lib/issue-guard.mjs': { 'quality/gh.mjs': LOGIC, 'train/night-hazards.mjs': LOGIC },
  'lib/plugin-settings.mjs': { 'train/setup/claude-settings.mjs': PUBLIC },
  'lib/result-file.mjs': { 'cloud-reviewer/lib/scrub.mjs': BY_PATH, 'quality/journal.mjs': LOGIC },
  'lib/schedule.mjs': { 'train/watch/schedule-line.mjs': PUBLIC },
  'lib/seams/check-decisions.mjs': { 'ci/static/class-files.mjs': LOGIC, 'ci/static/on-path.mjs': LOGIC },
  'lib/session-hook.mjs': { 'train/status/mcp-sessions.mjs': COPIED },
  'lib/settings-page.mjs': { 'train/watch/schedule-line.mjs': PUBLIC },
  'lib/skill-pointers.mjs': { 'train/watch/schedule-line.mjs': PUBLIC },
  'lib/stops.mjs': { 'quality/gh/limit.mjs': PORT },
  'lib/test-executor/bundle.mjs': { 'ci/image-pins.mjs': EXECUTOR, 'ci/link-modules.mjs': EXECUTOR, 'ci/upload-report.mjs': EXECUTOR },
  'lib/test-executor/cloud-build.mjs': { 'ci/build-times.mjs': EXECUTOR },
  'lib/test-executor/coordinator.mjs': { 'ci/link-modules.mjs': EXECUTOR },
  'lib/test-executor/schedule.mjs': { 'ci/lcov.mjs': EXECUTOR, 'train/dispatch-cron.mjs': EXECUTOR },
};

const exactly = (rel) => `^${rel.replaceAll('.', '[.]')}$`;

/** One entry of lib-stays-below. A rule cannot pair an importer with a module, so each importer of the debt has an entry of its own under the one name. */
const libStaysBelow = (from, allowed, comment) => ({
  name: 'lib-stays-below',
  comment,
  severity: 'error',
  from,
  to: { path: '^(?:train|quality|ci|cloud-reviewer|move)/', ...(allowed.length ? { pathNot: allowed } : {}) },
});

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'import-cycle',
      comment: 'No import cycles. One finding is one import that is part of a cycle, so a cycle of three files is three.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'import-from-test',
      comment: 'Nothing outside a test/ folder imports from one. Test code is never what a command runs.',
      severity: 'error',
      from: { pathNot: '(^|/)test/' },
      to: { path: '(^|/)test/' },
    },
    libStaysBelow({ path: '^lib/', pathNot: Object.keys(LIB_DEBT).map(exactly) }, [], 'lib/ is the shared base: it imports nothing from the folders above it (#2122).'),
    ...Object.entries(LIB_DEBT).map(([importer, modules]) =>
      libStaysBelow({ path: exactly(importer) }, Object.keys(modules).map(exactly), `Of the folders above, ${importer} imports only ${Object.entries(modules).map(([rel, why]) => `${rel} (${why})`).join(', ')}.`),
    ),
    {
      name: 'reviewers-not-queue',
      comment: 'The reviewers never load the release queue (#2119): what both need lives in a module of its own.',
      severity: 'error',
      from: { path: '^cloud-reviewer/', pathNot: '^cloud-reviewer/test/' },
      to: { path: '^train/(?:release-queue|queue-[^/]+)[.]mjs$' },
    },
  ],
  options: {
    parser: 'tsc',
    doNotFollow: { path: 'node_modules' },
    // #881: a tree under a test's fixtures/ is another product's, read as data; above the root, the first product's files
    // a test reads only where the system is its rational-trains/.
    // `orca` alone is the module Orca gives its plugin's panel (#2873), not the folder of that name.
    exclude: { path: ['(^|/)test/fixtures/[^/]+/', '^[.][.]/', '^orca$'] },
    enhancedResolveOptions: {
      extensions: ['.mjs', '.js', '.ts', '.mts', '.json'],
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
  },
};
