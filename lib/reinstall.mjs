// @ts-check
// The line that reinstalls a release an update cannot reach (#1982); apart from version.mjs, which the skill pointers read.
import path from 'node:path';

import { releaseRepo } from './release-names.mjs';
import { SYSTEM_FOLDER } from './system-root.mjs';
import { copyWord } from './version.mjs';

/**
 * #1982: the one remedy, run from a checkout of the system (`system`, else a clone of `source` at the target), since the copy's
 * own uninstall may predate --keep-journal; the bootstrap names the source and the release, which it would otherwise take as
 * the public one's latest. The journal, the install id and the settings carry on, and so does a committed copy (`copy`), which
 * `rt upgrade --pin` alone moves to a pin (#2830).
 * @param {{ to: string, root?: string, source?: string | null, system?: string | null, copy?: boolean }} o
 */
export function reinstallLine({ to, root = '<your product>', source = null, system = null, copy = false }) {
  const sys = system ?? (source ? path.join(path.dirname(root), `${SYSTEM_FOLDER}-v${to}`) : '<a checkout of the system at v{to}>'.replace('{to}', to));
  const clone = !system && source ? `git clone -q --branch v${to} ${releaseRepo(source)} ${sys}, then ` : '';
  const bootstrap = `node ${path.join(sys, 'train/setup/bootstrap.mjs')} --root ${root}${source ? ` --source ${source}` : ''} --to v${to}${copy ? copyWord(to) : ''}`;
  return `reinstall, keeping the journal: ${clone}node ${path.join(sys, 'train/uninstall.mjs')} --root ${root} --keep-journal, then ${bootstrap}, then /rt-setup, whose start question then keeps this installation's records`;
}
