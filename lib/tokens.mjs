// @ts-check
/** @param {unknown} text */
export const estimateTokens = (text) => Math.ceil(Buffer.byteLength(String(text ?? ''), 'utf8') / 3);
