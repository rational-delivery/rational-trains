// @ts-check
import path from 'node:path';

const MANAGED = Object.freeze({ darwin: '/Library/Application Support/ClaudeCode', linux: '/etc/claude-code' });

/**
 * managed-settings.json, then managed-settings.d/*.json in name order, as Claude Code merges them.
 * @param {{ platform: string | null, list: (dir: string) => string[] }} io list: [] for a folder not there @returns {string[]}
 */
export const managedFiles = ({ platform, list }) => {
  const dir = MANAGED[platform === 'darwin' ? 'darwin' : 'linux'];
  const drops = list(path.join(dir, 'managed-settings.d')).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort();
  return [path.join(dir, 'managed-settings.json'), ...drops.map((f) => path.join(dir, 'managed-settings.d', f))];
};
