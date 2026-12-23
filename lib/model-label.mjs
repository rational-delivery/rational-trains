// @ts-check
const CLAUDE_ID = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[\w+\])?$/;

/** A Claude model's name from its id (`claude-opus-5-6` is Opus 5.6), dated or `[1m]` alike; an id it cannot read is the id. @param {string} id */
export function modelLabel(id) {
  const [, family, major, minor] = CLAUDE_ID.exec(id) ?? [];
  return family ? `${family[0].toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}` : id;
}

/** An id with no date and no `[1m]`: the model it names is the same, at the same price. */
export const undated = (/** @type {string} */ name) => name.toLowerCase().replace(/\[\w+\]$/, '').replace(/-\d{8}$/, '');

/** Whether `name`, dated or `[1m]`, may be the model `id`; a name that is no exact id (`sonnet`, `sonnet-5-6`) may be any of its family. @param {string} id @param {string} name */
export function mayBeModel(id, name) {
  const [one, said] = [undated(id), undated(name)];
  const family = /^claude-[\d-]*([a-z]+)/.exec(one)?.[1];
  return one === said || (family != null && !CLAUDE_ID.test(said) && said.includes(family));
}
