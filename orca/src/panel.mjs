// @ts-check
// The Orca plugin's panel (#2873): it draws what view.mjs says, and the worker does everything else.
import { atom, Button, Callout, Card, Code, EmptyState, h, Heading, Input, plugin, read, RelativeTime, Row, Separator, set, shell, Spinner, Stack, Text } from 'orca';
import { viewOf } from './view.mjs';

const SILENT = "the plugin's worker did not answer";

/** @type {import('orca').Atom<import('./view.mjs').Told | null>} */
const told = atom(null);
/** @type {import('orca').Atom<string | null>} */
const said = atom(null);
/** Null while the person has not touched the field. @type {import('orca').Atom<string | null>} */
const address = atom(null);
// With the hub it was typed for, so it is never given for the next one. No `persist`: Orca keeps it nowhere but in the open field.
const token = atom({ origin: '', text: '' });
let asked = 0;

async function ask() {
  asked += 1;
  const mine = asked;
  const got = await plugin.request('state').catch(() => ({ address: '', hub: null, kept: false, base: null, answer: null, why: SILENT }));
  // An older question answered late would put the older state back.
  if (mine === asked) set(told, got);
}

/** True where the worker took it. @param {string} name @param {object | string} input */
async function tell(name, input) {
  const why = await plugin.request(name, input).catch(() => SILENT);
  set(said, why);
  return !why;
}

/** @param {string} url */
const opens = (url) => async () => {
  const answer = await shell.openExternal(url).catch(() => null);
  set(said, answer?.opened || answer?.reason === 'cancelled' ? null : `Orca did not open ${url}`);
};

async function saveAddress() {
  const given = read(address);
  if (given !== null && (await tell('address', given))) set(address, null);
}

/** @param {string} origin */
const typedFor = (origin) => (read(token).origin === origin ? read(token).text : '');

/** @param {string} origin */
async function keepToken(origin) {
  const given = typedFor(origin).trim();
  set(token, { origin: '', text: '' });
  if (given) await tell('token', { origin, token: given });
}

/** @param {import('./view.mjs').Block} b */
const blockDrawn = (b) =>
  h(
    Card,
    { key: b.id, title: b.name },
    h(
      Stack,
      { gap: 'sm' },
      b.lines.map((line, i) => h(Text, { key: String(i), tone: line.tone }, line.text)),
      b.release && h(Text, { weight: 'medium' }, b.release),
      b.at === null ? null : h(Text, { muted: true, size: 'xs' }, 'Read ', h(RelativeTime, { at: b.at })),
      b.page && h(Row, { gap: 'sm', wrap: true }, h(Button, { variant: 'outline', size: 'sm', icon: 'open-external', onPress: opens(b.page) }, 'Open'), b.update && h(Button, { size: 'sm', icon: 'download', onPress: opens(b.update) }, 'Update')),
    ),
  );

/** @param {ReturnType<typeof viewOf>} view */
function deploymentsDrawn({ reading, why, install, blocks }) {
  if (reading) return h(Spinner, { label: 'Reading the hub' });
  if (why) return h(Callout, { tone: 'warning', title: 'The trains were not read' }, h(Text, null, why));
  if (install) return h(EmptyState, { title: 'No deployment yet', description: "On the hub's machine, in your product's repository, run:" }, h(Code, null, 'rt setup'));
  return h(Stack, { gap: 'md' }, blocks.map(blockDrawn));
}

/** @param {ReturnType<typeof viewOf>['form']} form */
function tokenDrawn({ origin, kept, takes, refuses }) {
  if (!origin) return null;
  if (kept) return h(Row, { gap: 'sm', justify: 'between', wrap: true }, h(Text, null, `A token is kept for ${origin}`), h(Button, { variant: 'outline', size: 'sm', onPress: () => tell('token', { origin, token: null }) }, 'Remove'));
  if (refuses) return h(Text, { muted: true, size: 'sm' }, 'A token is sent to another machine over https alone.');
  return takes ? h(Stack, { gap: 'sm' }, h(Input, { key: origin, label: `Token for ${origin}`, type: 'password', value: typedFor(origin), onChange: (/** @type {string} */ text) => set(token, { origin, text }), onSubmit: () => keepToken(origin) }), h(Button, { variant: 'outline', size: 'sm', onPress: () => keepToken(origin) }, 'Keep the token')) : null;
}

/** @param {ReturnType<typeof viewOf>['form']} form */
const formDrawn = (form) =>
  h(
    Stack,
    { gap: 'sm' },
    h(Heading, { level: 3 }, 'The hub'),
    read(said) && h(Callout, { tone: 'warning' }, h(Text, null, read(said))),
    h(Input, { label: 'Address', value: read(address) ?? form.address, maxLength: 2048, onChange: (/** @type {string} */ v) => set(address, v), onSubmit: saveAddress }),
    h(Button, { variant: 'outline', size: 'sm', onPress: saveAddress }, 'Save the address'),
    tokenDrawn(form),
  );

/** Orca calls it once, before the first drawing. @param {{ subscriptions: { dispose(): void }[] }} ctx */
export function setup({ subscriptions }) {
  subscriptions.push(plugin.on('changed', ask));
  ask();
}

export default function panel() {
  const view = viewOf(read(told));
  return h(Stack, { gap: 'lg' }, deploymentsDrawn(view), h(Separator, null), formDrawn(view.form));
}
