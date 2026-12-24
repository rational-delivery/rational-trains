# The release source for a shell with no Node (G10), on GitHub: the one place in shell that knows the host. bin/install.sh reads
# it beside itself in a copy, and a release's install.sh holds it.
RELEASES=https://github.com/rational-delivery/rational-trains/releases

# The newest release's version, from the redirect to its page: no API call, so no rate limit. A `location` in the person's
# ~/.curlrc would follow it.
release_newest() {
  page=$(curl -fsS --no-location --proto '=https' --connect-timeout 30 --retry 2 -o /dev/null -w '%{redirect_url}' "$RELEASES/latest") || return 1
  case $page in */tag/v*) printf '%s\n' "${page##*/tag/v}" ;; *) return 1 ;; esac
}

release_asset() { # <version> <name>: the asset's address
  printf '%s\n' "$RELEASES/download/v$1/$2"
}
