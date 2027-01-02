// The clock the App's stand-in says it is (#2968), for each process started with this file as its `--import`: an hour passes
// for GitHub and for the machine at once, and nobody waits for it.
import { clockOf } from '../fixtures/github-app.mjs';

const worldFile = process.env.STAND_IN_CLOCK;
if (worldFile) {
  const now = () => clockOf({ worldFile });
  globalThis.Date = new Proxy(Date, {
    construct: (real, at, made) => Reflect.construct(real, at.length ? at : [now()], made),
    get: (real, name) => (name === 'now' ? now : Reflect.get(real, name)),
  });
}
