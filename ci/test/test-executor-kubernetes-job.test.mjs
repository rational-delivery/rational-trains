import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { loadSettings } from '../../lib/settings.mjs';
import { bootstrapCommand, registryAccess } from '../../lib/test-executor/bundle.mjs';
import { clusterOf, renderJob } from '../../lib/test-executor/kubernetes-job.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const DIGEST = `sha256:${'ab'.repeat(32)}`;
const REGISTRY = 'registry.example.test/rt/test-runner';
const CLUSTER = { context: 'lab', namespace: 'rt-tests', registry: REGISTRY, pullSecret: 'rt-runner-pull' };
const STAGED = {
  env: { RUN_SOURCE_OCI: `${REGISTRY}-source@${DIGEST}`, RUN_SOURCE_REGISTRY_CONFIG: '/var/run/rt-bundle-registry/config.json', RUN_REPORT_PUT: 'https://store.example.test/1 https://store.example.test/2 https://store.example.test/3', RUN_TEST_ENV: JSON.stringify({ file: 'app/.env', names: ['API_URL'], secret: 'rt-app-env' }), RUN_REPORTS_AT: 'folder:/reports' },
  reports: [],
  access: registryAccess('rt-bundle-read'),
};
const spec = (over = {}) => ({ run: 'car-2228_Run:7', image: `${REGISTRY}@${DIGEST}`, source: '/tmp/source.tgz', env: {}, resources: { machine: null }, parts: 3, ...over });
const podOf = (job) => job.spec.template.spec;
/** As the kubelet reads a command: $$ is one $, and no $(NAME) of the Pod's names is in it. */
const expanded = (text) => text.replaceAll('$$', '$');

test('[2228-cc8246] a spec of three parts renders an Indexed Job of three completions, completion index i running --part i+1/3', () => {
  const job = renderJob(spec(), { ...CLUSTER, staged: STAGED });
  assert.deepEqual([job.apiVersion, job.kind, job.metadata.namespace], ['batch/v1', 'Job', 'rt-tests']);
  assert.deepEqual([job.spec.completionMode, job.spec.completions, job.spec.parallelism], ['Indexed', 3, 3]);
  const [command] = podOf(job).containers.map((c) => c.command.map(expanded));
  assert.deepEqual(command.slice(4), bootstrapCommand(), 'the bootstrap #2226 made for the Job, its own arguments untouched');
  for (const index of [0, 1, 2]) {
    const ran = spawnSync(command[0], [...command.slice(1, 4), 'printf', '%s\\n'], { env: { PATH: process.env.PATH, JOB_COMPLETION_INDEX: String(index) }, encoding: 'utf8' });
    assert.equal(ran.stdout, `--part\n${index + 1}/3\n`, ran.stderr);
  }
  const whole = renderJob(spec({ parts: 1 }), { ...CLUSTER, staged: STAGED });
  assert.deepEqual([whole.spec.completions, podOf(whole).containers[0].command.map(expanded)], [1, bootstrapCommand()], 'one part runs whole, with no --part');
  assert.throws(() => renderJob(spec({ parts: 0 }), { ...CLUSTER, staged: STAGED }), /the run spec's parts \(0\) is not a whole number, 1 or more/);
});

// protects: a part that fails, and would pass on another execution, still fails the run: no second execution
test('a part run once: backoffLimit 0, restartPolicy Never, and no per-index or pod failure policy that would run it again', () => {
  const job = renderJob(spec(), { ...CLUSTER, staged: STAGED });
  assert.equal(job.spec.backoffLimit, 0);
  assert.equal(podOf(job).restartPolicy, 'Never');
  for (const key of ['backoffLimitPerIndex', 'maxFailedIndexes', 'podFailurePolicy', 'podReplacementPolicy']) assert.equal(job.spec[key], undefined, key);
});

test('[2228-802e3f] the Job runs as non-root, its image by digest, pulled with the pull secret, the bundle\'s handles and APP_ENV from its Secret', () => {
  const launcherOnly = { RT_GITHUB_ALERTS_TOKEN: 'never-sent', RT_PRODUCT_ROOT: '/home/someone/checkout', RT_TEST_BUNDLE_SIGNER: 'cmd:sign', RT_GATES: 'tests lint', GH_TOKEN: 'never-sent', HOME: '/home/someone', APP_ENV: 'API_URL=launcher-only' };
  const env = { ...launcherOnly, RT_DATASET: 'example_dataset', VITEST_WORKERS: '4', RUN_GATES: 'tests', RUN_ODD: 'cmd:echo $(HOME) $$', RUN_UNSET: undefined };
  const job = renderJob(spec({ env }), { ...CLUSTER, staged: STAGED });
  const pod = podOf(job);
  const [container] = pod.containers;
  assert.deepEqual(pod.securityContext, { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } });
  assert.deepEqual(container.securityContext, { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } });
  assert.equal(pod.automountServiceAccountToken, false, 'the run gets no credential of the cluster');
  assert.equal(pod.shareProcessNamespace, true, "the pause container reaps a test's orphans, as an image run's --init does");
  assert.equal(container.image, `${REGISTRY}@${DIGEST}`);
  assert.deepEqual(pod.imagePullSecrets, [{ name: 'rt-runner-pull' }]);
  assert.deepEqual([pod.volumes, container.volumeMounts], [STAGED.access.volumes, STAGED.access.volumeMounts], "#2227's read-only registry login, mounted where the bootstrap's oras reads it");

  const byName = Object.fromEntries(container.env.map((e) => [e.name, e]));
  assert.deepEqual(Object.keys(byName).sort(), ['APP_ENV', 'RT_DATASET', 'RUN_GATES', 'RUN_ODD', 'RUN_REPORTS_AT', 'RUN_REPORT_PUT', 'RUN_SOURCE_OCI', 'RUN_SOURCE_REGISTRY_CONFIG', 'RUN_TEST_ENV', 'VITEST_WORKERS']);
  for (const [name, value] of Object.entries(STAGED.env)) assert.equal(byName[name].value, value, name);
  assert.deepEqual(byName.APP_ENV, { name: 'APP_ENV', valueFrom: { secretKeyRef: { name: 'rt-app-env', key: '.env', optional: true } } }, "the Secret's text, never the launcher's");
  assert.equal(expanded(byName.RUN_ODD.value), 'cmd:echo $(HOME) $$', 'a $ reaches the run as written');

  const step = fs.readFileSync(path.join(systemRoot(), 'ci/cloudbuild-tests.yaml'), 'utf8');
  const cloudNames = [...step.matchAll(/^\s*- '(RT_\w+)=/gm)].map((m) => m[1]).sort();
  const given = Object.fromEntries(cloudNames.map((n) => [n, 'x']));
  const rtNames = podOf(renderJob(spec({ env: { ...launcherOnly, ...given } }), { ...CLUSTER, staged: STAGED })).containers[0].env.map((e) => e.name).filter((n) => n.startsWith('RT_')).sort();
  assert.deepEqual(rtNames, cloudNames, "the RT_ names Cloud Build's step gets, and no other: no token, no launcher's checkout");

  const named = (image, cluster = CLUSTER) => podOf(renderJob(spec({ image }), { ...cluster, staged: STAGED })).containers[0].image;
  assert.equal(named(DIGEST), `${REGISTRY}@${DIGEST}`, 'a digest alone, from the registry setting');
  assert.throws(() => named(DIGEST, { ...CLUSTER, registry: null }), /the run spec's image sha256:\w+ is a digest alone, and RT_KUBERNETES_REGISTRY names no repository the cluster pulls it from/);
  assert.throws(() => named(`${REGISTRY}:latest`), /pulls the runner image by its digest, and the run spec names registry\.example\.test\/rt\/test-runner:latest, not a name and its @sha256 digest/);
  assert.throws(() => named(null), /pulls the runner image by its digest, and the run spec names none/);

  const open = podOf(renderJob(spec(), { ...CLUSTER, pullSecret: null, staged: { ...STAGED, access: undefined, env: { ...STAGED.env, RUN_TEST_ENV: JSON.stringify({ file: '.env', names: [], secret: null }) } } }));
  assert.deepEqual([open.imagePullSecrets, open.volumes, open.containers[0].volumeMounts], [[], [], []], 'a public image, a source by URL');
  assert.equal(open.containers[0].env.find((e) => e.name === 'APP_ENV'), undefined);
});

// protects: a Pod a ResourceQuota admits, and a Job name the API takes
test('resources: requests and limits alike, the adapter\'s own by default; the name a DNS label per run', () => {
  const resources = (machine) => podOf(renderJob(spec({ resources: { machine } }), { ...CLUSTER, staged: STAGED })).containers[0].resources;
  assert.deepEqual(resources(null), { requests: { cpu: '4', memory: '8Gi' }, limits: { cpu: '4', memory: '8Gi' } });
  assert.deepEqual(resources('cpu=1500m,memory=512Mi'), { requests: { cpu: '1500m', memory: '512Mi' }, limits: { cpu: '1500m', memory: '512Mi' } });
  assert.throws(() => resources('E2_HIGHCPU_8'), /the run spec's machine E2_HIGHCPU_8 is not a Pod's cpu and memory, as cpu=4,memory=8Gi \(cores or millicores, Mi or Gi\)/);

  const named = (run) => renderJob(spec({ run }), { ...CLUSTER, staged: STAGED }).metadata;
  const [a, b, long] = [named('car-2228_Run:7'), named('car-2228-run-7'), named(`x${'Y'.repeat(199)}`)];
  for (const m of [a, b, long]) assert.match(m.name, /^[a-z0-9]([-a-z0-9]{0,50}[a-z0-9])?$/, m.name);
  assert.notEqual(a.name, b.name, 'two runs of one slug stay apart');
  assert.equal(a.annotations['rational-trains/run'], 'car-2228_Run:7');
});

// protects: a run that never lands in kubectl's current context, and a setting refused at its form
test('the settings: the context and the namespace are required, the registry and pull secret are not, each held to its form', () => {
  const settings = (values) => ({ get: (key) => values[key] ?? null });
  assert.throws(() => clusterOf(settings({})), /RT_TEST_EXECUTOR=kubernetes runs in one namespace of one kubeconfig context, never kubectl's current one, and RT_KUBERNETES_CONTEXT and RT_KUBERNETES_NAMESPACE are unset/);
  assert.throws(() => clusterOf(settings({ kubernetesContext: 'lab' })), /and RT_KUBERNETES_NAMESPACE is unset/);
  assert.deepEqual(clusterOf(settings({ kubernetesContext: 'lab', kubernetesNamespace: 'rt-tests' })), { context: 'lab', namespace: 'rt-tests', registry: null, pullSecret: null });

  const read = (env, key) => loadSettings({ env, root: null, localDir: null }).get(key);
  assert.equal(read({ RT_KUBERNETES_CONTEXT: 'arn:aws:eks:eu-west-1:123456789012:cluster/rt' }, 'kubernetesContext'), 'arn:aws:eks:eu-west-1:123456789012:cluster/rt');
  assert.equal(read({ RT_KUBERNETES_REGISTRY: REGISTRY }, 'kubernetesRegistry'), REGISTRY);
  for (const [variable, key, bad] of [['RT_KUBERNETES_CONTEXT', 'kubernetesContext', 'my context'], ['RT_KUBERNETES_NAMESPACE', 'kubernetesNamespace', 'RT_Tests'], ['RT_KUBERNETES_REGISTRY', 'kubernetesRegistry', 'Registry.example/x'], ['RT_KUBERNETES_PULL_SECRET', 'kubernetesPullSecret', 'pull_secret']]) {
    assert.throws(() => read({ [variable]: bad }, key), new RegExp(`\\(${variable}\\) is not`), variable);
  }
});
