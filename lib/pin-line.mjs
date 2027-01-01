// @ts-check
// The one text that lays a pinned release where no rt is installed: the nightly builds' bodies (ci/*-build.json), a product's own CI.
import fs from 'node:fs';
import path from 'node:path';

import { PIN_FILE } from './pin.mjs';
import { releasesDir, SYSTEM_FOLDER, systemRoot } from './system-root.mjs';

/** The release source for a shell, which alone knows the host and the repository a release is taken from. */
export const RELEASE_SOURCE = 'lib/code-host/github/release-source.sh';

/** Where the installer itself takes releases from. */
const releases = () => /^RELEASES=(\S+)$/m.exec(fs.readFileSync(path.join(systemRoot(), RELEASE_SOURCE), 'utf8'))?.[1];

/**
 * @public POSIX sh for a checkout's root, with curl, tar and Node 24: the release its pin names, installed under HOME, then laid by its
 * own code, which checks the pin's digest. Nothing with no pin; a failure names the release and exits 1. #2759
 */
export const laySnippet = () => `if [ -f ${PIN_FILE} ]; then
  release=$(sed -n 's/^RT_PIN_RELEASE=v//p' ${PIN_FILE})
  installer=$(mktemp)
  curl -fsSL --proto '=https' --connect-timeout 30 --retry 2 -o "$installer" "${releases()}/download/v$release/install.sh" &&
    RT_VERSION="$release" sh "$installer" --release-only &&
    node "${releasesDir('$HOME')}/$release/${SYSTEM_FOLDER}/train/rt.mjs" lay --root . || {
    echo "release $release, which ${PIN_FILE} names, is not laid: nothing else runs" >&2
    exit 1
  }
fi`;
