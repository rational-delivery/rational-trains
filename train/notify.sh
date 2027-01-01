#!/usr/bin/env bash
# echo "message" | rational-trains/train/notify.sh      exit 0 the server took it, 1 not, 2 no topic or held by the level, 64 usage
# echo "message" | rational-trains/train/notify.sh --urgent   what needs the owner (or RT_NOTIFY_URGENT=1): urgent, ⛔ BLOCK first
# echo "message" | RT_NOTICE_SEVERITY=info rational-trains/train/notify.sh   its severity, action (the default), warn or info (#1651)
# rational-trains/train/notify.sh --test                a test message naming this machine and the time
# The topic is a secret (readable by whoever knows it on ntfy.sh): never printed, never on a command line.
set -u

urgent=${RT_NOTIFY_URGENT:-}
case "${1:-}" in
  '') ;;
  --test) ;;
  --urgent) urgent=1 ;;
  *) echo "usage: notify.sh [--urgent | --test]   (the message on stdin)" >&2; exit 64 ;;
esac

# #1651: train/watch/ui-settings.mjs's notifications level and LETS_THROUGH, copied: notify-level-1651.test.mjs holds them equal.
if [ "${1:-}" != --test ]; then
  ui_root=$HOME/.rational-trains
  for mark in release.lock dispatch-tick.lock deployments; do
    if [ -e "$HOME/.gstack/$mark" ] && [ ! -L "$HOME/.gstack/$mark" ]; then ui_root=$HOME/.gstack; fi
  done
  level=$(grep -o '"notifications"[[:space:]]*:[[:space:]]*"[a-z]*"' "$ui_root/ui-settings.json" 2>/dev/null | head -n 1 | sed 's/.*"\([a-z]*\)"$/\1/')
  case "$level" in all | off) ;; *) level=important ;; esac
  severity=${RT_NOTICE_SEVERITY:-action}
  [ "$urgent" = 1 ] && severity=action
  case "$level:$severity" in
    off:* | important:warn | important:info) echo "notify.sh: held: notifications are $level, and this is $severity: nothing sent" >&2; exit 2 ;;
  esac
fi

# #608: RT_NOTIFY_ENV when it is set, else its old name, for one release; #496 retires it.
notify_env=${RT_NOTIFY_ENV-${RATIO_NOTIFY_ENV:-}}
conf=${notify_env:-$HOME/.config/rt-train/notify.env}
# #494: the folder's old name while only it holds the file (the update leaves a link there); #496 retires it.
if [ -z "$notify_env" ] && [ ! -e "$conf" ] && [ -e "$HOME/.config/ratio-train/notify.env" ]; then conf=$HOME/.config/ratio-train/notify.env; fi
loader="$(cd "$(dirname "$0")" && pwd -P)/../lib/settings.mjs"
if [ -z "$notify_env" ] && [ -r "$loader" ] && command -v node >/dev/null 2>&1; then
  # Through the settings loader; a value reaches this shell on a pipe, never a command line.
  setting() {
    local out
    if out=$(node "$loader" "$1" 2>&1); then printf '%s' "$out"; return 0; fi
    case "$out" in *" is not set: "*) return 0 ;; esac
    echo "notify.sh: the settings could not be read (${out%%$'\n'*}): nothing sent" >&2
    return 1
  }
  topic=$(setting NTFY_TOPIC) || exit 2
  from_checkout=1
  server=$(setting NTFY_SERVER) || exit 2
  token=$(setting NTFY_TOKEN) || exit 2
  deployment=$(setting RT_DEPLOYMENT) || exit 2
  name=$(setting RT_SYSTEM_NAME) || exit 2
else
  # The file read in a subshell, so it can set nothing else here; the environment's own values win.
  topic=${NTFY_TOPIC:-}; server=${NTFY_SERVER:-}; token=${NTFY_TOKEN:-}
  f_topic=''; f_server=''; f_token=''
  if [ -r "$conf" ]; then
    eval "$(
      # shellcheck disable=SC1090
      . "$conf" >/dev/null 2>&1
      printf 'f_topic=%q f_server=%q f_token=%q\n' "${NTFY_TOPIC:-}" "${NTFY_SERVER:-}" "${NTFY_TOKEN:-}"
    )"
    topic=${topic:-$f_topic}; server=${server:-$f_server}; token=${token:-$f_token}
  fi
  # From the environment alone, as its sender resolved them: notify.env never holds them.
  deployment=${RT_DEPLOYMENT:-}
  name=${RT_SYSTEM_NAME:-}
fi
server=${server:-https://ntfy.sh}
if [ -z "$topic" ]; then
  if [ -n "${from_checkout:-}" ]; then
    echo "notify.sh: no NTFY_TOPIC (set it in $conf, which the watchdog's installed copy reads too; rational-trains.env serves a checkout's run alone): nothing sent" >&2
  else
    echo "notify.sh: no NTFY_TOPIC (set it in $conf): nothing sent" >&2
  fi
  exit 2
fi
case "$topic" in *[!A-Za-z0-9_-]*) echo "notify.sh: NTFY_TOPIC may hold only letters, digits, - and _: nothing sent" >&2; exit 2 ;; esac

if [ "${1:-}" = "--test" ]; then
  message="Test of the trains' push channel (#984) from $(hostname) at $(date '+%Y-%m-%d %H:%M:%S %Z'). If this reached the phone, the watchdog and the dispatcher can reach it too."
else
  message=$(cat)
fi
[ -n "${message//[[:space:]]/}" ] || { echo "notify.sh: an empty message: nothing sent" >&2; exit 64; }
if [ "$urgent" = 1 ]; then
  priority=urgent
  case "$message" in '⛔ BLOCK'* | '⏳ DECIDE'*) ;; *) message="⛔ BLOCK: $message" ;; esac
else
  priority=default
fi

# ntfy turns a body over 4096 bytes into an attachment; cut it well under, by bytes, and say so.
if [ "$(printf '%s' "$message" | wc -c)" -gt 3800 ]; then
  message="$(printf '%s' "$message" | head -c 3700 | iconv -c -f UTF-8 -t UTF-8 2>/dev/null || printf '%s' "$message" | head -c 3700) [cut: the whole text is on the train issue]"
fi
# #1651: every notification says where its level is set.
case "$message" in *'notifications: the train panel') ;; *) message="$message"$'\n\n''notifications: the train panel' ;; esac

# RT_ISSUE_URL is an issue's address as its host writes it, {n} the number (#2914); without it the push goes with no link.
issue=$(printf '%s' "$message" | grep -o '#[0-9][0-9]*' | head -n 1 | tr -d '#')
# A name that is not a deployment's never reaches the header; the fallback names no product (#596).
title='trains'
case "${RT_REPO_NAME:-}" in ''|*[!A-Za-z0-9._-]*) ;; *) [ "${#RT_REPO_NAME}" -le 100 ] && title="$RT_REPO_NAME trains" ;; esac
case "$deployment" in
  [a-z] | [a-z]*[a-z0-9])
    case "$deployment" in *[!a-z0-9-]*) ;; *) [ "${#deployment}" -le 40 ] && title="$deployment trains" ;; esac ;;
esac
# The display name (#470): printable ASCII as it is, other UTF-8 as an RFC 2047 word, which ntfy decodes (#1823).
case "$name" in *[[:cntrl:]]*) name='' ;; esac
if [ -n "${name// /}" ]; then
  if ! printf '%s' "$name" | LC_ALL=C grep -q '[^ -~]'; then
    [ "${#name}" -le 100 ] && title="$name trains"
  elif [ "$(printf '%s' "$name" | wc -c)" -le 400 ] && printf '%s' "$name" | iconv -f UTF-8 -t UTF-8 >/dev/null 2>&1; then
    title="=?UTF-8?B?$(printf '%s trains' "$name" | base64 | tr -d '\n')?="
  fi
fi
headers=(-H "Title: $title" -H "Priority: $priority")
[ "$priority" = urgent ] && headers+=(-H "Tags: rotating_light")
link=${RT_ISSUE_URL:-}
case "$link" in *[!A-Za-z0-9._:/{}~-]*) link='' ;; http://*'{n}'* | https://*'{n}'*) ;; *) link='' ;; esac
[ -n "$issue" ] && [ -n "$link" ] && headers+=(-H "Click: ${link%%'{n}'*}$issue${link#*'{n}'}")

# The topic's URL and token reach curl as a -K config on a printf pipe: `ps` shows any process's command line.
conf_value() {
  local v=${1//[$'\r\n']/}
  v=${v//\\/\\\\}
  v=${v//\"/\\\"}
  printf '"%s"' "$v"
}
secrets() {
  printf 'url = %s\n' "$(conf_value "${server%/}/$topic")"
  if [ -n "$token" ]; then printf 'header = %s\n' "$(conf_value "Authorization: Bearer $token")"; fi
}

if printf '%s' "$message" | curl -fsS --max-time 30 --retry 2 --retry-delay 3 -o /dev/null "${headers[@]}" --data-binary @- -K <(secrets); then
  exit 0
fi
echo "notify.sh: the server did not take the message (curl failed): not delivered" >&2
exit 1
