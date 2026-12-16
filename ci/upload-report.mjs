//   node rational-trains/ci/upload-report.mjs <report dir> <bucket | folder:<dir>> <run folder> [<evidence folder>]
//   node rational-trains/ci/upload-report.mjs --evidence <label> <run>   (prints the evidence folder, or an empty line)
// Through the storage JSON API with the build's metadata token: a gcloud step cost about a minute a run.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from '../cloud-reviewer/lib/main.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
};
// About 600 coverage pages: a few at a time, so a run does not open hundreds of sockets.
const CONCURRENCY = 16;

/** Every file under `dir`, as paths relative to it ("summary.json", "coverage/src/index.html"). */
function filesUnder(dir, prefix = '') {
  return fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return filesUnder(dir, rel);
    return entry.isFile() ? [rel] : [];
  });
}

async function inBatches(items, n, work) {
  for (let i = 0; i < items.length; i += n) await Promise.all(items.slice(i, i + n).map(work));
}

/**
 * Where a car's run is kept past the bucket's 30 days, `evidence/<train>/<car>/<run>`; null for no car or no train.
 * @param {{ label?: string | null, run: string, train?: number | null }} options
 */
export function evidenceFolder({ label, run, train }) {
  const car = /^car-(\d+)$/.exec(String(label ?? ''))?.[1];
  return car && train ? `evidence/${Number(train)}/${car}/${run}` : null;
}

const FOLDER = 'folder:';

/** @param {string} dir @param {string} to @param {string | string[]} folders  every file is copied under each */
export function copyInto(dir, to, folders, { copy = fs.copyFileSync } = {}) {
  const names = filesUnder(dir);
  const put = (name) => {
    for (const folder of [folders].flat()) {
      const file = path.join(to, folder, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      copy(path.join(dir, name), file);
    }
  };
  for (const name of names.filter((n) => n !== 'summary.json')) put(name);
  if (names.includes('summary.json')) put('summary.json');
  return names;
}

/** @param {string} bucket @param {string} folder */
const reportLink = (bucket, folder) =>
  bucket.startsWith(FOLDER) ? `file://${path.resolve(bucket.slice(FOLDER.length), folder, 'report.html')}` : `https://storage.cloud.google.com/${bucket}/${folder}/report.html`;

/** A person's machine has no metadata server: its caller hands the token in (#1507). */
async function metadataToken(fetchImpl) {
  const meta = await fetchImpl('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!meta.ok) throw new Error(`no token from the metadata server (${meta.status})`);
  return (await meta.json()).access_token;
}

/** @param {string} dir @param {string} bucket  or `folder:<dir>` @param {string | string[]} folders  every file goes up under each */
export async function upload(dir, bucket, folders, { fetchImpl = fetch, token: given = null } = {}) {
  if (bucket.startsWith(FOLDER)) return copyInto(dir, bucket.slice(FOLDER.length), folders);
  const token = given ?? (await metadataToken(fetchImpl));
  const names = filesUnder(dir);
  const putIn = async (folder, name) => {
    const object = encodeURIComponent(`${folder}/${name}`);
    const res = await fetchImpl(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${object}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': TYPES[path.extname(name)] ?? 'application/octet-stream' },
      body: fs.readFileSync(path.join(dir, name)),
    });
    if (!res.ok) throw new Error(`${name}: ${res.status} ${await res.text()}`);
  };
  const put = (name) => Promise.all([folders].flat().map((folder) => putIn(folder, name)));
  // summary.json last, once everything else is up: the wrapper takes its presence to mean the report is there.
  await inBatches(names.filter((n) => n !== 'summary.json'), CONCURRENCY, put);
  if (names.includes('summary.json')) await put('summary.json');
  return names;
}

/** #2226: the run's one write. @param {string} dir the report folder @param {string} url its presigned PUT */
export async function putArchive(dir, url, { fetchImpl = fetch } = {}) {
  const packed = spawnSync('tar', ['-czf', '-', '-C', dir, '.'], { maxBuffer: 2 ** 30 });
  if (packed.status !== 0) throw new Error(`the report could not be packed: ${String(packed.stderr).trim()}`);
  const res = await fetchImpl(url, { method: 'PUT', body: packed.stdout });
  if (!res.ok) throw new Error(`the report did not go up: HTTP ${res.status}`);
}

if (isMain(import.meta.url) && process.argv[2] === '--evidence') {
  const [label, run] = process.argv.slice(3);
  let train = null;
  try {
    if (evidenceFolder({ label, run, train: 1 })) train = (await import('../quality/project-fields.mjs')).parentOf(Number(label.slice(4)));
  } catch (error) {
    console.error(`!! the car's train could not be read, so its evidence is not kept: ${error instanceof Error ? error.message : error}`);
  }
  console.log(evidenceFolder({ label, run, train }) ?? '');
} else if (isMain(import.meta.url)) {
  const [dir, bucket, ...folders] = process.argv.slice(2);
  upload(dir, bucket, folders)
    .then((names) => folders.forEach((folder) => console.log(`REPORT ${reportLink(bucket, folder)} (${names.length} files)`)))
    .catch((error) => {
      // A non-zero exit: run-tests.sh keeps the tests' verdict, and the wrapper says the report is missing.
      console.log(`REPORT upload failed: ${error.message}`);
      process.exitCode = 1;
    });
}
