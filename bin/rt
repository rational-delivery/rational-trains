#!/bin/sh
# @rt-launcher@
# rt <command> [arguments] | rt version
# Picks the release this folder's checkout runs and a Node for it, then starts the release's train/rt.mjs; rt version says
# which, and why, and starts nothing. RT_VERSION names another release. docs/designs/binary-install.md
# 1 no release or no Node to start; else the command's own exit.
set -eu

main() {
  # This file's own number, raised by hand with each change of it.
  launcher=1
  install='curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh'
  stop() {
    printf 'rt: %s\n' "$*" >&2
    exit 1
  }
  is_version() {
    case $1 in
      '' | *[!0-9.]* | .* | *. | *..*) return 1 ;;
      *.*.*) return 0 ;;
      *) return 1 ;;
    esac
  }
  newest_of() { sort -t. -k1,1n -k2,2n -k3,3n -k4,4n | tail -n 1; }

  case ${HOME:-} in /*) ;; *) stop "HOME names no folder, and the releases are under it" ;; esac
  data=$HOME/.local/share/rational-trains
  installed() {
    for each in "$data"/versions/*/manifest.json; do
      each=${each%/manifest.json}
      if is_version "${each##*/}"; then printf '%s\n' "${each##*/}"; fi
    done
  }
  newest=$(installed | newest_of)

  # Git's top level, found with no git, which a Mac without its tools lacks: an empty .git folder is none.
  checkout=$(pwd -P) || checkout=''
  while [ -n "$checkout" ] && [ ! -f "$checkout/.git" ] && [ ! -f "$checkout/.git/HEAD" ]; do checkout=${checkout%/*}; done

  is_system() { [ -f "$1/lib/system-root.mjs" ]; }
  laid() {
    version=$1 outside=1
    tree=$data/versions/$1/rational-trains
  }
  held() {
    tree=$1 outside=''
    version=$(cat "$1/VERSION" 2>/dev/null) || version='of no version'
  }
  absent() { [ -n "$outside" ] && [ ! -f "${tree%/*}/manifest.json" ]; }
  pick() { # <command>
    machine=''
    case $1 in setup | check | upgrade | prune) machine=1 ;; esac
    if [ -n "${RT_VERSION:-}" ]; then
      is_version "${RT_VERSION#v}" || stop "RT_VERSION takes a release, as 0.8.9: '$RT_VERSION' is none"
      laid "${RT_VERSION#v}"
      rule='RT_VERSION names it'
    elif [ -z "$machine" ] && [ -n "$checkout" ] && is_system "$checkout"; then
      held "$checkout"
      rule="this is the system's own checkout"
    elif [ -z "$machine" ] && [ -n "$checkout" ] && is_system "$checkout/rational-trains"; then
      held "$checkout/rational-trains"
      rule="this checkout's copy"
    else
      laid "$newest"
      rule='the newest installed release'
    fi
  }

  # A release's manifest and lib/node-release.json both hold this line, on every platform.
  node_named() { sed -n 's/.*"node-v\([0-9.]*\)-linux-x64\.tar\.gz".*/\1/p' "$1" 2>/dev/null || :; }
  meets() { [ "$(printf '%s\n%s\n' "$floor" "$1" | newest_of)" = "$1" ]; }
  # The tree's own Node, else its release's, else the newest release's, else the PATH's: each at least the tree's floor.
  find_node() {
    floor=$(sed -n 's/.*"node": *">= *\([0-9][0-9.]*\)".*/\1/p' "$tree/package.json" 2>/dev/null) || floor=''
    floor=$(printf '24\n%s\n' "$floor" | newest_of)
    for record in "$tree/lib/node-release.json" "$data/versions/$version/manifest.json" "$data/versions/$newest/manifest.json"; do
      has=$(node_named "$record")
      node=$data/runtimes/node-$has/bin/node
      if [ -n "$has" ] && [ -x "$node" ] && meets "$has"; then return 0; fi
    done
    node=$(command -v node) || node=''
    case $node in
      /*) has=$(NODE_OPTIONS='' "$node" --version 2>/dev/null) || has='of no version' ;;
      *)
        lacks='no Node on the PATH'
        return 1
        ;;
    esac
    has=${has#v}
    lacks="the PATH's Node is $has"
    is_version "${has%%-*}" && meets "${has%%-*}"
  }

  case ${1:-} in
    version | --version)
      pick ''
      printf 'launcher  %s\n' "$launcher"
      if [ -z "$version" ]; then
        printf 'release   none is installed: %s\n' "$install"
      elif absent; then
        printf 'release   %s (%s), not installed: the first command run on it fetches it\n' "$version" "$rule"
      else
        printf 'release   %s (%s)  %s\n' "$version" "$rule" "$tree"
        if find_node; then printf 'node      %s  %s\n' "$has" "$node"; else printf 'node      none that is %s or newer (%s): %s\n' "$floor" "$lacks" "$install"; fi
      fi
      return 0
      ;;
  esac

  pick "${1:-}"
  [ -n "$version" ] || stop "no release is installed. Install one: $install"
  if absent; then
    fetch=$data/versions/$newest/rational-trains/bin/install.sh
    [ -n "$newest" ] && [ -f "$fetch" ] || stop "release $version is not installed, and no installed release can fetch it. Install the newest first: $install"
    printf 'rt: release %s is not installed: fetching it\n' "$version" >&2
    RT_VERSION=$version sh "$fetch" --release-only >&2 || stop "release $version was not laid, for the reason above. If another install is running, run this again once it ends"
  fi
  find_node || stop "release $version needs Node $floor or newer, and none is here ($lacks). Install it with the newest release: $install"

  PATH=${node%/*}${PATH:+:$PATH}
  export PATH
  [ ! -f "$tree/train/rt.mjs" ] || exec "$node" "$tree/train/rt.mjs" ${checkout:+"--checkout=$checkout"} "$@"
  # A release from before the launcher has its doctor alone.
  [ "${1:-}" = doctor ] && [ -f "$tree/train/doctor.mjs" ] || stop "release $version ($rule) is older than rt, and answers rt doctor and rt version alone"
  shift
  [ -z "$outside" ] || [ -z "$checkout" ] || set -- --root "$checkout" "$@"
  exec "$node" "$tree/train/doctor.mjs" "$@"
}

main "$@"
