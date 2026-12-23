// @ts-check
// The model ids the code itself chooses, no setting's (#2594). It imports nothing, so the rates' inventory reads it too.

// One constant for the per-car review and the close-out, so they cannot drift onto two models.
export const CODEX_MODEL = 'gpt-6.1-sol';

/** The ids DeepSeek's endpoint serves for the Claude names it is sent. */
export const DEEPSEEK_SERVED = Object.freeze({ opus: 'deepseek-v4-pro', other: 'deepseek-flash' });

/** @param {string | null | undefined} alias */
export const servedBy = (alias) => (/^claude-opus/i.test(String(alias ?? '')) ? DEEPSEEK_SERVED.opus : DEEPSEEK_SERVED.other);
