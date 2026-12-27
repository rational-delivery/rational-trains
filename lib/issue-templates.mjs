// @ts-check
// The train issues' templates: their names, their folder and the side label's place in each.
import { OLD_PRODUCT_LABEL } from './product.mjs';

export const TEMPLATES = Object.freeze(['autopilot-train.md', 'ambulance-train.md', 'train-close-out.md']);
export const TEMPLATE_DIR = '.github/ISSUE_TEMPLATE';

/** The side label's place in a shipped template; a release before 0.7.21 shipped the core's fallback there (#800). */
export const LABEL_PLACEHOLDER = '<side-label>';
const PLACE = '(^labels: |side label `|--label )';
const END = '(?![A-Za-z0-9._-])';
const escaped = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The label's places in a shipped text, by the placeholder or an older release's own label. */
export const SHIPPED = new RegExp(`${PLACE}(?:${escaped(LABEL_PLACEHOLDER)}|${OLD_PRODUCT_LABEL}${END})`, 'gm');

/** @param {string} text @param {string} label @param {string} [token] the legacy token for an older release's fingerprint */
export const unlabelled = (text, label, token = LABEL_PLACEHOLDER) => text.replace(new RegExp(`${PLACE}${escaped(label)}${END}`, 'gm'), `$1${token}`);
