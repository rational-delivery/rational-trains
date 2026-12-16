// @ts-check
// The runner image on this machine as the test executor (#2221): ci/local-run.sh by a container engine. A spec's
// immutable image runs as given; with none, local-run.sh prepares the image and runs it by its id.
import { localRun } from './local.mjs';
import { refused } from './port.mjs';

/** @param {import('./local.mjs').Place & { engine: string | null }} at @returns {import('./port.mjs').TestExecutor} */
export const imageExecutor = (at) => ({
  name: 'image',
  run: async (spec) =>
    at.engine
      ? localRun(at, spec, { RUN_RUNNER: 'image', RUN_ENGINE: at.engine, RUN_IMAGE: spec.image ?? '', RUN_RUNNER_LOCATION: spec.env.RUN_RUNNER_LOCATION || at.engine })
      : refused('the image executor runs by a container engine, and none is named'),
});
