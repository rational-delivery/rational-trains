// Imports nothing: the Gemini job's image copies lib/ alone. Nothing here may look like a secret: the upload scan reads it.
// A copy of lib/settings.mjs's `secret: true` names; brief-check.test.mjs fails when the two differ.
export const SECRET_SETTINGS = Object.freeze([
  'WATCHDOG_NOTIFY_CMD',
  'NTFY_TOPIC',
  'NTFY_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'GH_TOKEN',
  'SUPABASE_ACCESS_TOKEN',
  'POSTHOG_PERSONAL_API_KEY',
  'CLOUDFLARE_API_TOKEN',
]);

// One list for this scrub and ci/lib.sh's upload scan, never a copy.
export const SECRET_SHAPES = Object.freeze([
  // An App's token holds a JWT of some 500 characters, dots and all (#2959); a full stop after it is the sentence's.
  String.raw`\bgh[pousr]_[A-Za-z0-9_.-]{29,}[A-Za-z0-9_-]`,
  String.raw`\bgithub_pat_[A-Za-z0-9_]{30,}`,
  String.raw`\bsk-[A-Za-z0-9_-]{30,}`,
  String.raw`\bnpm_[A-Za-z0-9]{30,}`,
  String.raw`\bsb_secret_[A-Za-z0-9_-]{16,}`,
  String.raw`_authToken\s*=\s*\S+`,
  String.raw`SUPABASE_SERVICE_ROLE_KEY\s*=\s*\S+`,
  String.raw`\bsbp_[A-Za-z0-9]{40,}`,
  String.raw`\bphx_[A-Za-z0-9]{30,}`,
  // A value is a run of token characters (a name, `=$VAR` is none); `[ \t]` keeps the whole-file upload scan on one line.
  String.raw`\b(?:${SECRET_SETTINGS.join('|')})[ \t]*=[ \t]*["']?[A-Za-z0-9_-]{20,}`,
]);

const KEY_START = String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`;
const KEY_BLOCK = String.raw`${KEY_START}[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)`;
const JWT = String.raw`eyJ[A-Za-z0-9_-]{8,}\.([A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}`;
const FILE_MARKERS = [String.raw`"type"\s*:\s*"service_account"`, String.raw`"role"\s*:\s*"service_role"`];

export const SECRET_TEXT = new RegExp([KEY_BLOCK, ...SECRET_SHAPES, JWT].join('|'), 'g');

// Not global: `.test` keeps no state. Holds no JWT: the scan refuses only a service_role one (hasServiceRoleKey), anon keys are public.
export const SECRET_FILE_TEXT = new RegExp([KEY_START, ...SECRET_SHAPES, ...FILE_MARKERS].join('|'));

export const hasServiceRoleKey = (text) =>
  [...String(text ?? '').matchAll(new RegExp(JWT, 'g'))].some((m) => {
    try {
      return JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')).role === 'service_role';
    } catch {
      return false;
    }
  });

// The upload's name rule and scan, one for ci/lib.sh's pack_source and ci/runner-tag.mjs's install inputs (#1315).
const SECRET_NAME = /(^|\/)(\.env(\.[^/]*)?|[^/]*\.env(\.[^/]*)?|\.npmrc|\.netrc|\.pypirc|[^/]*(credential|secret|token|service[-_]?account)[^/]*|[^/]*\.(pem|key|p12|pfx)|id_(rsa|ed25519|ecdsa)[^/]*)$/i;
/** @param {string} rel */
export const secretNamed = (rel) => SECRET_NAME.test(rel) && !/\.example$/.test(rel);
/** @param {string} text */
export const holdsSecret = (text) => SECRET_FILE_TEXT.test(text) || hasServiceRoleKey(text);

export const scrub = (text) => String(text ?? '').replace(SECRET_TEXT, '[redacted]');
export const scrubPosted = (text) =>
  scrub(text).replace(/[A-Za-z0-9+/_=-]{32,}/g, (run) =>
    // base64 mixes cases and digits, or a run is all hex; a long path is neither and stays.
    (/[A-Z]/.test(run) && /[a-z]/.test(run) && /\d/.test(run)) || /^[0-9a-f]{32,}$/i.test(run) ? '[redacted]' : run,
  );
/** #1719: the same text, or one is the other's journal copy, scrubbed; two raw texts that merely scrub alike stay apart. */
export const sameText = (a, b) => a === b || (typeof a === 'string' && typeof b === 'string' && (scrubPosted(a) === b || a === scrubPosted(b)));
