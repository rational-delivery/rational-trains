// @ts-check
// What a release is called on its host, and which of the repository's entries never ride in it.
import { sourceRepo, webOf } from './code-host/remotes.mjs';
import { SYSTEM_FOLDER } from './system-root.mjs';

/** The system repository's root entries that are its own, never a product's copy: rt#108 */
export const REPOSITORY_OWN = Object.freeze(['.github', '.claude', 'docs', 'LICENSE', 'EVALUATION.md', 'rational-trains.env.example', 'rational-trains.product.conf']);

/** @param {string} src @returns {string} */
export const releaseRepo = (src) => webOf(sourceRepo(src)).clone;

/** The copy's tarball, SHA256SUMS and manifest.json, as train/release-artifact.mjs names them. @param {string} version */
export const artifactFiles = (version) => [`${SYSTEM_FOLDER}-${version}-copy.tar.gz`, 'SHA256SUMS', 'manifest.json'];
