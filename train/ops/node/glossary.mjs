// @ts-check
// The words' page on the system's own source, wherever the product is (#2924). The hub reads it for the model, which the plugin's hooks module loads too and so imports no Node module.
import { sourceRepo, webOf } from '../../../lib/code-host/remotes.mjs';
import { FACTORY_REPO } from '../../../lib/system-root.mjs';

export const GLOSSARY_URL = webOf(sourceRepo(FACTORY_REPO)).file('docs/glossary.md', 'main');
