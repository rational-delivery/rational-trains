// @ts-check
// The Kubernetes executor's Job (#2228): one Indexed Job a run, a completion a part; #2229 applies, watches and deletes it.
import crypto from 'node:crypto';

import { bootstrapCommand } from './bundle.mjs';

/** @typedef {import('./port.mjs').RunSpec} RunSpec */
/** @typedef {{ context: string, namespace: string, registry: string | null, pullSecret: string | null }} Cluster */

const APP = 'rational-trains-tests';
export const MACHINE = 'cpu=4,memory=8Gi';
// The runner image names no USER of its own, so without one the Pod would run as root.
const RUN_AS = 1000;
// The names Cloud Build's step gets (ci/cloudbuild-tests.yaml): the run's own, never a launcher's token or checkout.
const CLOUD_STEP_NAMES = new Set(['RT_GCP_PROJECT', 'RT_GCP_REGION', 'RT_DATASET', 'RT_REPO_OWNER', 'RT_REPO_NAME', 'RT_PRODUCT_FACTS', 'RT_DEPLOYMENT', 'RT_INSTALL_ID']);
const passed = (/** @type {string} */ name) => /^(?:RUN|VITEST)_/.test(name) || CLOUD_STEP_NAMES.has(name);
const PART = 'exec "$@" --part "$((JOB_COMPLETION_INDEX + 1))/';

/** @param {{ get: (key: string) => string | null | undefined }} settings @returns {Cluster} */
export function clusterOf(settings) {
  const [context, namespace, registry, pullSecret] = ['kubernetesContext', 'kubernetesNamespace', 'kubernetesRegistry', 'kubernetesPullSecret'].map((k) => settings.get(k) || null);
  const unset = [!context && 'RT_KUBERNETES_CONTEXT', !namespace && 'RT_KUBERNETES_NAMESPACE'].filter(Boolean);
  if (!context || !namespace) throw new Error(`RT_TEST_EXECUTOR=kubernetes runs in one namespace of one kubeconfig context, never kubectl's current one, and ${unset.join(' and ')} ${unset.length > 1 ? 'are' : 'is'} unset (#2228)`);
  return { context, namespace, registry, pullSecret };
}

/** Kubernetes expands $(NAME) and $$ in a container's command and env; $$ keeps a $ as written. @param {string} text */
const literal = (text) => text.replaceAll('$', () => '$$');

/** A DNS label with room for the Pod's `-<index>`; the hash keeps two runs of one slug apart. @param {string} run */
function jobName(run) {
  const slug = run.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');
  return ['rt', slug, crypto.createHash('sha256').update(run).digest('hex').slice(0, 8)].filter(Boolean).join('-');
}

/** @param {string | null} image @param {string | null} registry */
function imageOf(image, registry) {
  if (image && /^[^@\s]+@sha256:[0-9a-f]{64}$/.test(image)) return image;
  if (image && registry && /^sha256:[0-9a-f]{64}$/.test(image)) return `${registry}@${image}`;
  if (image && /^sha256:/.test(image)) throw new Error(`the run spec's image ${image} is a digest alone, and RT_KUBERNETES_REGISTRY names no repository the cluster pulls it from`);
  throw new Error(`the Kubernetes executor pulls the runner image by its digest, and the run spec names ${image ? `${image}, not a name and its @sha256 digest` : 'none'}`);
}

/** Requests and limits alike, so a ResourceQuota on either admits the Pod. @param {string | null} machine cpu=<cores>,memory=<n>Mi|Gi */
function resourcesOf(machine) {
  const m = /^cpu=(\d+(?:\.\d+)?|\d+m),memory=(\d+(?:Mi|Gi))$/.exec(machine ?? MACHINE);
  if (!m) throw new Error(`the run spec's machine ${machine} is not a Pod's cpu and memory, as cpu=4,memory=8Gi (cores or millicores, Mi or Gi)`);
  const amount = { cpu: m[1], memory: m[2] };
  return { requests: amount, limits: { ...amount } };
}

/** @param {RunSpec} spec @param {import('./bundle.mjs').Staged} staged */
function envOf(spec, staged) {
  const named = Object.entries({ ...spec.env, ...staged.env }).flatMap(([name, value]) => (passed(name) && value != null ? [{ name, value: literal(String(value)) }] : []));
  const secret = /** @type {import('./bundle.mjs').TestEnvironment} */ (JSON.parse(staged.env.RUN_TEST_ENV)).secret;
  // #2472: optional, so a missing Secret or key reaches the worker's own refusal, exit 64 naming it, never a Pod that cannot start.
  return secret ? [...named, { name: 'APP_ENV', valueFrom: { secretKeyRef: { name: secret, key: '.env', optional: true } } }] : named;
}

/**
 * `backoffLimit: 0` and `restartPolicy: Never`: a part's failed run is the run's, never run again (#2230 retries only a
 * Pod's start). One part runs whole; several run each its own `--part i/n`, i the 0-based completion index + 1.
 * @param {RunSpec} spec @param {Cluster & { staged: import('./bundle.mjs').Staged }} at
 */
export function renderJob(spec, at) {
  if (!Number.isInteger(spec.parts) || spec.parts < 1) throw new Error(`the run spec's parts (${spec.parts}) is not a whole number, 1 or more`);
  const boot = bootstrapCommand().map(literal);
  const command = spec.parts > 1 ? ['bash', '-c', `${PART}${spec.parts}"`, 'rt-part', ...boot] : boot;
  const labels = { 'app.kubernetes.io/name': APP };
  const container = { name: 'tests', image: imageOf(spec.image, at.registry), command, env: envOf(spec, at.staged), resources: resourcesOf(spec.resources.machine), securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } }, volumeMounts: at.staged.access?.volumeMounts ?? [] };
  const pod = {
    restartPolicy: 'Never',
    // The worker is the container's first process and reaps no orphan; the pause container does, as --init does for an image run.
    shareProcessNamespace: true,
    automountServiceAccountToken: false,
    securityContext: { runAsNonRoot: true, runAsUser: RUN_AS, runAsGroup: RUN_AS, seccompProfile: { type: 'RuntimeDefault' } },
    imagePullSecrets: at.pullSecret ? [{ name: at.pullSecret }] : [],
    containers: [container],
    volumes: at.staged.access?.volumes ?? [],
  };
  const metadata = { name: jobName(spec.run), namespace: at.namespace, labels, annotations: { 'rational-trains/run': spec.run } };
  return { apiVersion: 'batch/v1', kind: 'Job', metadata, spec: { completionMode: 'Indexed', completions: spec.parts, parallelism: spec.parts, backoffLimit: 0, template: { metadata: { labels }, spec: pod } } };
}
