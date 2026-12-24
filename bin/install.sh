#!/bin/sh
# install.sh [--dry-run] [--release-only | --link-node] | --newest
# Lays a checked release, the Node it runs on, a link to the newest release's Node and the rt launcher under ~/.local, with
# no Node, no gh and no administrator rights.
# --release-only leaves the link and the launcher alone; --link-node points the link alone, at the Node of the installed
# release RT_VERSION names; --newest prints the newest version; RT_VERSION names another release, and RT_NODE_MIRROR another
# https://nodejs.org/dist.
# 0 laid, or there already; 1 stopped, nothing half laid; 2 usage.
set -eu

# A shell runs a script as it reads it: all of it is inside main, so a download cut short runs nothing.
main() {
# @release-source@
  say() { printf '%s\n' "$*"; }
  stop() {
    printf 'install.sh: %s\n' "$*" >&2
    exit 1
  }

  if ! command -v release_asset >/dev/null 2>&1; then
    beside=$(dirname "$0")/../lib/code-host/github/release-source.sh
    [ -f "$beside" ] || stop "this is the script's source, which runs only inside a copy of the system: take install.sh from a release"
    . "$beside"
  fi

  dry='' only='' newest='' relink='' unknown=''
  for arg in "$@"; do
    case $arg in
      --dry-run) dry=1 ;;
      --release-only) only=1 ;;
      --link-node) relink=1 ;;
      --newest) newest=1 ;;
      *) unknown=1 ;;
    esac
  done
  if [ -n "$unknown" ] || { [ -n "$relink" ] && [ -n "$only" ]; }; then
    printf 'usage: install.sh [--dry-run] [--release-only | --link-node] | --newest\n' >&2
    exit 2
  fi

  is_version() {
    case $1 in
      '' | *[!0-9.]* | .* | *. | *..*) return 1 ;;
      *.*.*) return 0 ;;
      *) return 1 ;;
    esac
  }
  for tool in curl tar gzip; do
    command -v "$tool" >/dev/null 2>&1 || stop "$tool is not on this machine, and the install needs it"
  done
  sha256() {
    if command -v sha256sum >/dev/null 2>&1; then set -- $(sha256sum); else set -- $(shasum -a 256); fi
    printf '%s\n' "${1:-}"
  }
  [ -n "$(printf '' | sha256 2>/dev/null)" ] || stop "neither sha256sum nor shasum is on this machine, and the install checks every file with one"

  version=${RT_VERSION:-}
  version=${version#v}
  [ -z "$relink" ] || [ -n "$version" ] || stop "--link-node takes the installed release in RT_VERSION"
  if [ -n "$newest" ] || [ -z "$version" ]; then
    version=$(release_newest) && is_version "$version" || stop "the newest release could not be read: try again once the connection is back, or name a release in RT_VERSION"
  fi
  is_version "$version" || stop "RT_VERSION takes a release, as 0.8.9: '$version' is none"
  if [ -n "$newest" ]; then
    say "$version"
    return 0
  fi

  case ${HOME:-} in /*) ;; *) stop "HOME names no folder, and everything is laid under it" ;; esac
  case $(uname -s) in
    Linux) platform=linux ;;
    Darwin) platform=darwin ;;
    *) stop "Rational Trains runs on Linux and macOS, and this is $(uname -s): nothing is laid" ;;
  esac
  case $(uname -m) in
    x86_64 | amd64) platform=$platform-x64 ;;
    arm64 | aarch64) platform=$platform-arm64 ;;
    *) stop "Rational Trains runs on x64 and arm64, and this machine is $(uname -m): nothing is laid" ;;
  esac

  data=$HOME/.local/share/rational-trains
  bin=$HOME/.local/bin
  release=$data/versions/$version
  [ -z "$relink" ] || [ -f "$release/manifest.json" ] || stop "release $version is not installed: the link stays as it is"
  copy=rational-trains-$version-copy.tar.gz
  # The lock is the scratch folder too: what an install that was killed left goes with its lock.
  lock=$data/install.lock
  work=$lock/work

  get() { # <address> [curl's options]
    address=$1
    shift
    # An https address never redirects to a plain one.
    case $address in https://*) proto='=https' ;; *) proto='=http,https,file' ;; esac
    curl -fsSL --proto "$proto" --connect-timeout 30 --retry 2 "$@" "$address" || stop "$address could not be read: nothing is laid"
  }
  check() { # <name> <its sha256> <the recorded one> <where>
    [ -n "$2" ] && [ "$2" = "$3" ] || stop "$1: its sha256 is not the one $4 names: nothing is laid"
  }
  sum_of() { printf '%s\n' "$sums" | sed -n "s/^\([0-9a-f]*\)  $1\$/\1/p"; }

  sums=''
  if [ -f "$release/manifest.json" ]; then
    manifest=$(cat "$release/manifest.json")
  else
    sums=$(get "$(release_asset "$version" SHA256SUMS)") || exit 1
    manifest=$(get "$(release_asset "$version" manifest.json)") || exit 1
    check manifest.json "$(printf '%s\n' "$manifest" | sha256)" "$(sum_of manifest.json)" SHA256SUMS
    [ "$(printf '%s\n' "$manifest" | sed -n '1,/"version"/s/^ *"version": "\(.*\)",$/\1/p')" = "$version" ] || stop "manifest.json is not release $version's: nothing is laid"
  fi

  # The Node a manifest names for this machine, and its sha256.
  node_in() { sed -n "s/^ *\"\(node-v[0-9.]*-$platform\.tar\.gz\)\": \"\([0-9a-f]*\)\",\{0,1\}\$/\1 \2/p"; }
  node='' node_sum='' node_version='' why=''
  case $(ldd --version 2>&1) in
    *musl*) why='Node has no official build for musl' ;;
    *)
      line=$(printf '%s\n' "$manifest" | node_in)
      node=${line%% *} node_sum=${line##* }
      node_version=${node#node-v}
      node_version=${node_version%"-$platform.tar.gz"}
      [ -n "$node" ] || why="release $version names no Node for $platform"
      ;;
  esac
  runtime=$data/runtimes/node-$node_version
  mirror=${RT_NODE_MIRROR:-https://nodejs.org/dist}
  node_from=${mirror%/}/v$node_version/$node

  # The line that tells our launcher from another program of its name.
  ours() { [ -f "$1" ] && grep -qxF '# @rt-launcher@' "$1"; }
  open_to_us() { ours "$1" || { [ ! -e "$1" ] && [ ! -L "$1" ]; }; }
  vacant() { [ ! -e "$1" ] && [ ! -L "$1" ] || stop "$1 is there and is not whole: move it away, then run this again"; }
  newest_laid() {
    {
      say "$version"
      for each in "$data"/versions/*/manifest.json; do
        each=${each%/manifest.json}
        is_version "${each##*/}" && say "${each##*/}"
      done
    } | sort -t. -k1,1n -k2,2n -k3,3n -k4,4n | tail -n 1
  }
  no_launcher() { stop "release $top carries no launcher, bin/rt: nothing is laid; --release-only lays the release without it"; }
  # That release's Node as the link names it; empty where it has none here.
  newest_node() {
    if [ "$top" = "$version" ]; then
      [ -z "$node" ] || say "runtimes/node-$node_version"
    else
      each=$(node_in <"$data/versions/$top/manifest.json")
      each=${each#node-v}
      [ ! -x "$data/runtimes/node-${each%%-*}/bin/node" ] || say "runtimes/node-${each%%-*}"
    fi
  }
  # What is missing on this machine: lay_release, lay_node, the link's new target, the launcher's names to write, and the ones another program has.
  look() {
    lay_release='' lay_node='' link='' names='' foreign=''
    [ -f "$release/manifest.json" ] || lay_release=1
    [ -z "$lay_release" ] || vacant "$release"
    [ -z "$node" ] || [ -x "$runtime/bin/node" ] || lay_node=1
    [ -z "$lay_node" ] || vacant "$runtime"
    [ -z "$only" ] || return 0
    # An older release laid beside a newer one never puts its older launcher back.
    if [ -n "$relink" ]; then top=$version; else top=$(newest_laid); fi
    link=$(newest_node)
    [ "$link" != "$(readlink "$data/node" 2>/dev/null)" ] || link=''
    [ -z "$link" ] || [ -L "$data/node" ] || [ ! -e "$data/node" ] || stop "$data/node is there and is not the installer's link: move it away, then run this again"
    [ -z "$relink" ] || return 0
    launcher=$data/versions/$top/rational-trains/bin/rt
    if [ "$top" = "$version" ] && [ -n "$lay_release" ]; then
      launcher=$work/release/rational-trains/bin/rt
      launcher_sum=$(printf '%s\n' "$manifest" | sed -n 's/^ *"rational-trains\/bin\/rt": "\([0-9a-f]*\)".*/\1/p')
      [ -n "$launcher_sum" ] || no_launcher
    else
      ours "$launcher" || no_launcher
      launcher_sum=$(sha256 <"$launcher")
    fi
    for name in rt rational-trains; do
      if ! open_to_us "$bin/$name"; then
        foreign="$foreign $name"
      elif [ ! -x "$bin/$name" ] || [ "$(sha256 <"$bin/$name")" != "$launcher_sum" ]; then
        names="$names $name"
      fi
    done
    [ "$foreign" != ' rt rational-trains' ] || stop "rt and rational-trains in $bin are both other programs, so the launcher has no name there: nothing is laid; --release-only lays the release without it"
  }

  # Another install's process is gone. One that has just made its lock gets a second to write its number there.
  gone() {
    holder=$(cat "$lock/pid" 2>/dev/null) || holder=''
    [ -n "$holder" ] || { sleep 1; holder=$(cat "$lock/pid" 2>/dev/null) || holder=''; }
    [ -z "$holder" ] || ! kill -0 "$holder" 2>/dev/null
  }
  running() { stop "another install is running (process $holder, its lock $lock): run this again once it ends"; }
  held='' taking=''
  clean() {
    [ -z "$taking" ] || rmdir "$lock.takeover"
    [ -z "$held" ] || rm -rf "$lock" "$bin/.rt.$$" "$bin/.rational-trains.$$"
    # Where nothing was laid, its empty folder goes too.
    rmdir "$data" 2>/dev/null || :
  }
  take_lock() {
    trap clean EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM
    mkdir -p "$data"
    if ! mkdir "$lock" 2>/dev/null; then
      [ -d "$lock" ] || stop "$data cannot be written: nothing is laid"
      gone || running
      # One takeover at a time, the holder read again inside it, so a lock another install has just taken stays.
      mkdir "$lock.takeover" 2>/dev/null || stop "another install is taking over $lock: run this again once it ends, or remove $lock.takeover where none runs"
      taking=1
      gone || running
      rm -rf "$lock"
      mkdir "$lock" 2>/dev/null || stop "another install has just taken $lock: run this again once it ends"
    fi
    held=1
    printf '%s\n' "$$" >"$lock/pid"
    [ -z "$taking" ] || rmdir "$lock.takeover"
    taking=''
  }

  # Every entry is <folder> or under it, and none climbs out.
  within() { # <tarball> <folder>
    tar -tzf "$1" >"$work/entries" 2>/dev/null && [ -s "$work/entries" ] || return 1
    while IFS= read -r entry; do
      case "$entry/" in "$2"/*) ;; *) return 1 ;; esac
      case "/$entry/" in */../*) return 1 ;; esac
    done <"$work/entries"
  }
  lay() {
    take_lock
    # Another install may have laid some of it since the first look.
    look
    mkdir "$work"
    if [ -n "$lay_release" ]; then
      say "fetching $copy"
      get "$(release_asset "$version" "$copy")" -o "$work/$copy"
      check "$copy" "$(sha256 <"$work/$copy")" "$(sum_of "$copy")" SHA256SUMS
    fi
    if [ -n "$lay_node" ]; then
      say "fetching $node"
      get "$node_from" -o "$work/$node"
      check "$node" "$(sha256 <"$work/$node")" "$node_sum" manifest.json
    fi
    if [ -n "$lay_release" ]; then
      if ! within "$work/$copy" rational-trains || tar -tvzf "$work/$copy" | grep -v '^[-d]' >/dev/null; then
        stop "$copy is not only files and folders under rational-trains/: nothing is laid"
      fi
      mkdir "$work/release"
      tar -xzof "$work/$copy" -C "$work/release"
      printf '%s\n' "$manifest" >"$work/release/manifest.json"
    fi
    if [ -n "$lay_node" ]; then
      within "$work/$node" "${node%.tar.gz}" || stop "$node holds more than its own folder: nothing is laid"
      tar -xzof "$work/$node" -C "$work"
      [ "$(NODE_OPTIONS='' "$work/${node%.tar.gz}/bin/node" --version)" = "v$node_version" ] || stop "Node $node_version does not start on this machine: nothing is laid"
    fi
    if [ -n "$names" ]; then
      ours "$launcher" || no_launcher
      mkdir -p "$bin"
      for name in $names; do
        cp "$launcher" "$bin/.$name.$$"
        chmod 755 "$bin/.$name.$$"
      done
    fi

    # Only renames from here on, the release after its Node and before the launcher that runs it.
    mkdir -p "$data/runtimes" "$data/versions"
    [ -z "$lay_node" ] || mv "$work/${node%.tar.gz}" "$runtime"
    [ -z "$lay_release" ] || mv "$work/release" "$release"
    if [ -n "$link" ]; then
      ln -s "$link" "$work/link"
      # mv would move it into the folder the old link leads to, so the Node it names renames it.
      NODE_OPTIONS='' "$data/$link/bin/node" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$work/link" "$data/node" || stop "$data/node could not be linked: run this again"
    fi
    for name in $names; do
      # Asked again: another program may have taken the name during the downloads.
      if open_to_us "$bin/$name"; then
        mv -f "$bin/.$name.$$" "$bin/$name"
      else
        rm -f "$bin/.$name.$$"
        say "  $bin/$name is another program and stays as it is"
      fi
    done
  }

  look
  say "Rational Trains $version for $platform"
  for name in $foreign; do say "  $bin/$name is another program and stays as it is"; done
  [ -z "$why" ] || say "  no Node is laid: $why, so this machine's own Node 24 runs the release"
  [ -z "$lay_node" ] || say "  fetch $node_from, check its sha256, lay it as $runtime"
  [ -z "$lay_release" ] || say "  fetch $(release_asset "$version" "$copy"), check its sha256, lay it as $release"
  [ -z "$link" ] || say "  link $data/node to $link"
  for name in $names; do say "  write $bin/$name"; done
  if [ -n "$dry" ]; then
    say "--dry-run: nothing was written"
    return 0
  fi

  if [ -z "$lay_release$lay_node$link$names" ]; then
    say "it is installed already: nothing to do"
  else
    lay
    say "installed"
  fi
  [ -z "$only$relink" ] || return 0
  # The installed Node goes last: a node of the person's own stays the first.
  missing='' last=''
  case ":${PATH:-}:" in *":$bin:"*) ;; *) missing=$bin ;; esac
  if [ -x "$data/node/bin/node" ]; then
    last=:\$HOME/.local/share/rational-trains/node/bin
    case ":${PATH:-}:" in *":$data/node/bin:"*) ;; *) missing="${missing:+$missing and }$data/node/bin" ;; esac
  fi
  if [ -n "$missing" ]; then
    say "Not on your PATH: $missing. Add this line to your shell's profile (~/.zshrc, ~/.bashrc or ~/.profile), then open a new shell and start Claude Code from it:"
    say "  export PATH=\"\$HOME/.local/bin:\$PATH$last\""
  fi
}

{ main "$@"; }
