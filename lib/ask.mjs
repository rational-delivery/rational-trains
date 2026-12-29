// @ts-check
import { createInterface } from 'node:readline/promises';

/** A yes to `question`, false with no terminal; one left with no answer at the input's end is a no. @param {string} question @returns {Promise<boolean>} */
export async function askTerminal(question) {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await Promise.race([rl.question(question), new Promise((resolve) => rl.once('close', () => resolve('')))]);
    return /^y(es)?$/i.test(String(answer).trim());
  } finally {
    rl.close();
  }
}
