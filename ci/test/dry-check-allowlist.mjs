// Every place under rational-trains/ that may still name a product path, each with its argument; dry-check-1080 fails on
// any other, and on an entry that covers nothing. product.mjs and comments are never hits. `phrase` narrows to lines.
/** @typedef {'fixture' | 'schema' | 'record' | 'boundary' | 'old-path' | 'couples' | 'prose'} DryKind */
/** @typedef {{ path: string, phrase?: string, kind: DryKind, imports?: false, followUp?: number, why: string }} DryEntry */

export const OLD_PATHS_FOLLOW_UP = 1581;
export const COUPLINGS_FOLLOW_UP = 1582;

/** @type {DryEntry[]} */
export const ALLOWED = [
  {
    path: 'rational-trains/cloud-reviewer/test/',
    kind: 'fixture',
    imports: false,
    why: "The reviewers', the queue's and the journal's tests build made-up trees and plan tables in a scratch folder (a car touching `apps/web/src/pages/…`, a release writing release-notes.md, a review naming a file and a line): the first product's shapes, because they are the shapes the tools were written against, and nothing reads them as configuration. A test that imports the app's real code is not a sample, and needs an entry of its own.",
  },
  {
    path: 'rational-trains/ci/test/',
    kind: 'fixture',
    imports: false,
    why: "The cloud runner's tests, the same as the reviewers' above: Vitest reports with `/app/apps/web/src/…` names, coverage summaries, a made-up workspace for the runner's tag, a planted file for the format and secret checks. Samples in a scratch folder or a fixture file; an import of the product's real code needs an entry of its own.",
  },
  {
    path: 'rational-trains/quality/pr-size-check.mjs',
    kind: 'fixture',
    why: "The PR-size view's self-check (#1254): sample paths and the class each must get, run against BigQuery's copy of the same patterns. They are the first product's paths because the view classifies its history; the classifier itself (pr-size.mjs) names none of them.",
  },
  {
    path: 'rational-trains/quality/railgun-check.mjs',
    kind: 'fixture',
    why: "The railgun view's self-check (#1085), as the PR-size check's above: sample paths with the class each must get, compared with the SQL view's answer. The classifier (railgun.mjs) is held to the same samples; neither reads them as configuration.",
  },
  {
    path: 'rational-trains/quality/backfill/close-out-verdicts-986.json',
    kind: 'record',
    why: "A one-time backfill's evidence (#986), compiled on 2026-10-15 from the first product's close-out issues: each finding's `where` is the file a reviewer named then. Rewriting the places would cut the evidence from what it proves; names-allowlist.mjs keeps it for the same reason.",
  },
  {
    path: 'rational-trains/lib/boundary.mjs',
    kind: 'boundary',
    why: "The boundary's SEAMS list (#950) names each product file that calls the system, with why: its job is to name them, and boundary-950.test.mjs fails when one is missing or stale. The list is the product's data in the system's file until the folder leaves (step 9 of #1079), when the product's own boundary keeps it.",
  },
  {
    path: 'rational-trains/train/setup/steps/40-product.mjs',
    phrase: "dir('supabase/",
    kind: 'boundary',
    why: "The setup wizard's product step (#199) looks for Supabase's usual folders in the product's own tree, and proposes that path as RT_MIGRATIONS_DIR, RT_FUNCTIONS_DIR and RT_IMPORT_ROOTS only where it finds one; a product without them gets none. It detects the product's layout and never reads the first product's.",
  },
  {
    path: 'rational-trains/ci/adapters/supabase-migrations/supabase-migrations.json',
    phrase: '"supabase/migrations"',
    kind: 'boundary',
    why: "The reference declaration of the Supabase migrations check (#1504): the file a product copies into its own RT_STATIC_ADAPTERS folder and runs from there. Its last argument is Supabase's usual migrations folder, which the product writes as its own RT_MIGRATIONS_DIR (an adapter sees no factory variable it is not granted); the system never runs this copy, and nothing reads it as the system's configuration.",
  },
  {
    path: 'rational-trains/train/hot-files.json',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "The old copy of the hot files (#704): the product's files where cars met. Since #1550 the queue reads .rational/hot-files.json (RT_HOT_FILES); this copy is read only under RT_PRODUCT_FACTS=off, through OLD_PLACES, which is the first product's way back until the pilot and the move.",
  },
  {
    path: 'rational-trains/train/release-files.mjs',
    phrase: ": '",
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "OLD_RELEASE_FILES (#1548): each release key's file as the first product had it, what an unset key reads as and every key under RT_PRODUCT_FACTS=off. The product's file names the same values since #1550; the record stays as the way back until the pilot and the move.",
  },
  {
    path: 'rational-trains/train/train-release.mjs',
    phrase: 'OLD_TEXT_CHECK = ',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "The doctrine's two modules, the release text check an unset RT_RELEASE_TEXT_CHECK reads (#1549), loaded dynamically so the system has no static import of the product. The product names its own module since #1550; this stays as the way back.",
  },
  {
    path: 'rational-trains/train/train-release.mjs',
    phrase: 'WHATS_NEW = ',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "The path the doctrine's allowlist names What's new entries by, which the old inline check (bannedInWhatsNew) passes to isAllowed as the doctrine's word-list test does. It belongs to the old text check above and goes with it; where the entry is written is RT_NOTES_CLIENT.",
  },
  {
    path: 'rational-trains/quality/tile-check.mjs',
    phrase: 'OLD_ANALYTICS_SOURCE = ',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "The tile check's old source folder (#1549), what an unset RT_ANALYTICS_SOURCE reads. The product names its own since #1550; this stays as the way back.",
  },
  {
    path: 'rational-trains/ci/runner-tag.mjs',
    phrase: 'const OLD_INSTALL_',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "The first product's selectors and the note its runner image was built with (#1936), out of the system's Dockerfile, which names no product: the selectors under RT_PRODUCT_FACTS=off, and the note beside the first product's own selectors, so its rendered Dockerfile and image tag stay byte for byte. Any other product's image takes its own RT_INSTALL_FILTERS, or the whole workspace, and no note.",
  },
  {
    path: 'rational-trains/ci/test/e2e.test.mjs',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "Tests the product's end-to-end code (its QA folder, the app's source-block reader) beside the wrapper that runs it. Since #1550 the QA-only parts are also in the QA folder's own test/, the product's `qa` lane (RT_TEST_LANES); the copies here go with the move. The second-visit flow's bounded wait (#1004) joined them from cloud-reviewer/test/closeout-1004.test.mjs (#1597): the old copy of the lane's second-visit.test.mjs (#1598), which runs when the facts are off and the lane does not.",
  },
  {
    path: 'rational-trains/ci/test/sweep.test.mjs',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "Tests the product's sweep and serve code beside the wrapper's lines, as e2e.test.mjs above: the QA-only parts are copied to the product's `qa` lane since #1550, and the copies here go with the move.",
  },
  {
    path: 'rational-trains/cloud-reviewer/test/release-pr-checks.test.mjs',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "Imports the doctrine's word list and allowlist to hold the old inline release text check (bannedInWhatsNew) to the app's own test, on the first product's real What's new. It tests the old path, and goes or is rewritten against the handed-in check with it.",
  },
  {
    path: 'rational-trains/cloud-reviewer/test/first-product-facts-1550.test.mjs',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "Proves the first product's handed-in values equal the old literals reader by reader (#1550), on its real files, and skips where the checkout holds none of them. Once there is no old path it has nothing to compare with, and goes.",
  },
  {
    path: 'rational-trains/ci/static/osv.mjs',
    phrase: 'OLD_IMPORT_ROOTS = ',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "The OSV check's import roots before #1596 (the Supabase functions and the Pages Functions): what an unset RT_IMPORT_ROOTS reads. The product names its own in #1599; this stays as the way back.",
  },
  {
    path: 'rational-trains/quality/tile-check.mjs',
    phrase: 'OLD_ANALYTICS_LANDING = ',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "The tile check's second source before #1596, the landing page's folder: what an unset RT_ANALYTICS_LANDING reads. The product names its own in #1599; this stays as the way back.",
  },
  {
    path: 'rational-trains/quality/tile-check.mjs',
    phrase: 'sent by the ',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "OLD_SENT_ELSEWHERE (#1596): the two events the tile check knows are sent from code it does not read, each naming its sender (the landing page's Pages Function, the MCP Worker). What an unset RT_ANALYTICS_ELSEWHERE reads; the product's own JSON file says the same from #1599, and this stays as the way back.",
  },
  {
    path: 'rational-trains/lib/config.mjs',
    phrase: 'OLD_REPORT_PRODUCT_FOLDERS = ',
    kind: 'old-path',
    followUp: OLD_PATHS_FOLLOW_UP,
    why: "The weekly report's product folder inside tools/ before #1596, the first product's QA folder: what an unset RT_REPORT_PRODUCT_FOLDERS renders into query 8. The product names its own in #1599; this stays as the way back.",
  },
];
