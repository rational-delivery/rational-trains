# Sourced by each tool in bin/ (lib/test-names.mjs puts bin/ first on PATH): a test reaches no real tool, so no account.
# Each call is a line of $RT_STUB_LOG; the answer is $RT_STUB_ANSWERS/<tool>.out, exit <tool>.status (0 without it),
# else exit 1, the call kept in $RT_STUB_REACHED for lib/test-names.mjs to name (#2808).
# RT_TEST_REAL_TOOLS=<tool>,... (or all) runs the real one, the next on PATH.
name=${0##*/}
case ",${RT_TEST_REAL_TOOLS:-}," in
  *",$name,"* | *,all,*)
    IFS=:
    for dir in $PATH; do
      if [ -x "$dir/$name" ] && ! [ -f "$dir/../stub.sh" ]; then
        unset IFS
        exec "$dir/$name" "$@"
      fi
    done
    unset IFS
    echo "$name: RT_TEST_REAL_TOOLS names it, and no real $name is on PATH" >&2
    exit 127
    ;;
esac
if [ -n "${RT_STUB_LOG:-}" ]; then printf '%s\n' "$name $*" >> "$RT_STUB_LOG"; fi
if [ -n "${RT_STUB_ANSWERS:-}" ] && [ -f "$RT_STUB_ANSWERS/$name.out" ]; then
  cat "$RT_STUB_ANSWERS/$name.out"
  exit "$(cat "$RT_STUB_ANSWERS/$name.status" 2>/dev/null || echo 0)"
fi
if [ -n "${RT_STUB_REACHED:-}" ]; then printf '%s\0' "$name $*" >> "$RT_STUB_REACHED"; fi 2>/dev/null
echo "$name: a test stub (rational-trains/ci/test/fixtures/bin/); RT_TEST_REAL_TOOLS=$name runs the real one" >&2
exit 1
