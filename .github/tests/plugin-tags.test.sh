#!/usr/bin/env bash
# plugin-tags.sh: adds a <name>--v<version> tag beside each <name>-v<version> tag release-please
# creates, because the Claude Code engine resolves plugin dependency ranges against the `--v` form.
# A stub `gh` keeps the tags in files under $TEST_DIR/refs (one file per tag holding "<type> <sha>")
# and logs every ref it creates to $TEST_DIR/created.
# Usage: plugin-tags.test.sh [name-fragment]   (runs the tests whose name contains it)
# shellcheck source=canary-report-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/canary-report-lib.sh"
# shellcheck source=../../scripts/plugin-tags.sh
source "$REPO_ROOT/scripts/plugin-tags.sh"

REPO=mikelane/thrift
SHA_C=cccccccccccccccccccccccccccccccccccccccc
SHA_D=dddddddddddddddddddddddddddddddddddddddd
SHA_M=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee

# stub_gh: a `gh` on PATH serving the tag refs API from $TEST_DIR/refs. A read of a missing tag fails
# with the 404 text the real gh prints; a read of any other missing route fails differently, so a test
# can tell "no such tag" from "the API broke" (GH_BROKEN=1 makes every call fail that way).
stub_gh() {
  mkdir -p "$TEST_DIR/refs" "$TEST_DIR/bin"
  : >"$TEST_DIR/created"
  {
    echo '#!/usr/bin/env bash'
    printf 'dir=%q\n' "$TEST_DIR"
    sed -n '/^: <<.STUB.$/,/^STUB$/p' "${BASH_SOURCE[0]}" | sed '1d;$d'
  } >"$TEST_DIR/bin/gh"
  chmod +x "$TEST_DIR/bin/gh"
  PATH="$TEST_DIR/bin:$PATH"
}

# The stub's body, kept as a here-document that is never run; stub_gh copies it into bin/gh.
: <<'STUB'
[[ -z "${GH_BROKEN:-}" ]] || { echo "gh: HTTP 502 Bad Gateway" >&2; exit 1; }
route= paginated=0 jqf= post=0
while (( $# )); do
  case $1 in
    repos/*) route=$1 ;;
    --paginate) paginated=1 ;;
    --jq) shift; jqf=$1 ;;
    -X) post=1 ;;
    ref=refs/tags/*) name=${1#ref=refs/tags/} ;;
    sha=*) sha=${1#sha=} ;;
  esac
  shift
done
if (( post )); then
  echo "$name $sha" >>"$dir/created"; echo "commit $sha" >"$dir/refs/$name"; exit 0
fi
case $route in
  repos/*/git/ref/tags/*)
    f=$dir/refs/${route##*/git/ref/tags/}
    [[ -r "$f" ]] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    read -r type sha <"$f"
    out=$(jq -n --arg t "$type" --arg s "$sha" '{object: {type: $t, sha: $s}}') ;;
  repos/*/git/tags/*) out=$(<"$dir/tag-objects/${route##*/git/tags/}") ;;
  repos/*/git/matching-refs/tags/)
    (( paginated )) || { echo "gh stub: a list call needs --paginate" >&2; exit 1; }
    out=$(for f in "$dir"/refs/*; do
      [[ -e $f ]] || continue
      read -r type sha <"$f"
      jq -n --arg r "refs/tags/$(basename "$f")" --arg t "$type" --arg s "$sha" '{ref: $r, object: {type: $t, sha: $s}}'
    done | jq -s .) ;;
  *) echo "gh stub: unexpected route $route" >&2; exit 1 ;;
esac
if [[ -n "$jqf" ]]; then jq -r "$jqf" <<<"$out"; else echo "$out"; fi
STUB

have_tag() { echo "${3:-commit} $2" >"$TEST_DIR/refs/$1"; }
created() { cat "$TEST_DIR/created"; }
run_in_subshell() { # run_in_subshell <command...>: the output in $OUTPUT, the exit code in $EXIT_CODE
  EXIT_CODE=0
  ( "$@" ) >"$OUTPUT" 2>&1 || EXIT_CODE=$?
}

test_it_creates_the_double_dash_tag_at_the_release_commit() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code 0
  [[ "$(created)" == "handoff--v0.3.9 $SHA_C" ]] || fail "created [$(created)]"
}

test_it_leaves_an_existing_tag_at_the_same_commit_without_creating_anything() {
  stub_gh
  have_tag handoff--v0.3.9 "$SHA_C"
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code 0
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_it_fails_naming_both_commits_when_the_tag_exists_elsewhere() {
  stub_gh
  have_tag handoff--v0.3.9 "$SHA_D"
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has "$SHA_D"
  assert_out_has "$SHA_C"
  assert_out_has handoff--v0.3.9
}

test_it_does_not_overwrite_a_tag_that_exists_elsewhere() {
  stub_gh
  have_tag handoff--v0.3.9 "$SHA_D"
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_it_fails_when_the_tag_lookup_fails_for_a_reason_other_than_not_found() {
  stub_gh
  GH_BROKEN=1 run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has 502
}

test_it_follows_an_annotated_tag_to_the_commit_it_points_at() {
  stub_gh
  mkdir -p "$TEST_DIR/tag-objects"
  jq -n --arg s "$SHA_C" '{object: {type: "commit", sha: $s}}' >"$TEST_DIR/tag-objects/$SHA_M"
  have_tag handoff--v0.3.9 "$SHA_M" tag
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code 0
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_it_refuses_a_component_with_a_character_outside_the_allowed_set() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" 'hand off' 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_it_refuses_a_component_that_could_climb_out_of_the_tag_namespace() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" '../heads/main' 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_it_refuses_a_version_with_a_character_outside_the_allowed_set() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" handoff '0.3.9;rm' "$SHA_C"
  assert_exit_code_nonzero
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_it_refuses_an_empty_component() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" '' 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
}

test_it_refuses_a_sha_that_is_not_forty_hex_digits() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 'main'
  assert_exit_code_nonzero
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

# release_outputs <path:version:sha>...: the release-please action's outputs as toJson(steps.release.outputs)
release_outputs() {
  local entry path version sha json='{"releases_created":"true"}' paths='[]'
  for entry in "$@"; do
    IFS=: read -r path version sha <<<"$entry"
    json=$(jq -c --arg p "$path" --arg v "$version" --arg s "$sha" \
      '. + {($p + "--release_created"): "true", ($p + "--version"): $v, ($p + "--sha"): $s,
            ($p + "--tag_name"): ((($p | split("/") | last)) + "-v" + $v)}' <<<"$json")
    paths=$(jq -c --arg p "$path" '. + [$p]' <<<"$paths")
  done
  jq -c --argjson paths "$paths" '. + {paths_released: ($paths | tojson)}' <<<"$json"
}

test_it_tags_every_plugin_a_release_created() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" "plugins/meter:0.4.3:$SHA_D")"
  assert_exit_code 0
  [[ "$(created)" == "handoff--v0.3.9 $SHA_C"$'\n'"meter--v0.4.3 $SHA_D" ]] || fail "created [$(created)]"
}

test_it_tags_a_release_of_one_plugin_and_no_other() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/reread:1.0.6:$SHA_C")"
  [[ "$(created)" == "reread--v1.0.6 $SHA_C" ]] || fail "created [$(created)]"
}

test_it_creates_nothing_when_no_plugin_was_released() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" '{"releases_created":"false","paths_released":"[]"}'
  assert_exit_code 0
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_it_fails_when_the_release_tag_name_does_not_end_in_the_version() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" \
    "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" | jq -c '.["plugins/handoff--tag_name"] = "handoff-v9.9.9"')"
  assert_exit_code_nonzero
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_it_fails_when_a_released_path_has_no_sha_output() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" \
    "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" | jq -c 'del(.["plugins/handoff--sha"])')"
  assert_exit_code_nonzero
}

test_it_fails_when_the_outputs_are_not_json() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" 'not json'
  assert_exit_code_nonzero
}

test_it_tags_the_remaining_plugins_before_failing_on_one_that_exists_elsewhere() {
  stub_gh
  have_tag handoff--v0.3.9 "$SHA_M"
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" "plugins/meter:0.4.3:$SHA_D")"
  assert_exit_code_nonzero
  [[ "$(created)" == "meter--v0.4.3 $SHA_D" ]] || fail "created [$(created)]"
}

test_a_failed_release_names_the_backfill_command_that_recovers_it() {
  stub_gh
  have_tag handoff--v0.3.9 "$SHA_M"
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/handoff:0.3.9:$SHA_C")"
  assert_exit_code_nonzero
  assert_out_has 'Re-running the workflow does not retry the tags'
  assert_out_has "scripts/plugin-tags.sh backfill $REPO"
}

test_a_successful_release_does_not_mention_the_backfill() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/handoff:0.3.9:$SHA_C")"
  assert_out_lacks backfill
}

test_backfill_creates_a_double_dash_tag_at_the_commit_of_each_single_dash_tag() {
  stub_gh
  have_tag handoff-v0.3.8 "$SHA_C"
  have_tag meter-v0.4.2 "$SHA_D"
  run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code 0
  [[ "$(created | sort)" == "handoff--v0.3.8 $SHA_C"$'\n'"meter--v0.4.2 $SHA_D" ]] || fail "created [$(created)]"
}

test_backfill_ignores_tags_that_are_not_release_please_tags() {
  stub_gh
  have_tag v1.0.0 "$SHA_C"
  have_tag handoff--v0.3.8 "$SHA_C"
  run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code 0
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_backfill_fails_when_an_existing_double_dash_tag_is_at_another_commit() {
  stub_gh
  have_tag handoff-v0.3.8 "$SHA_C"
  have_tag handoff--v0.3.8 "$SHA_D"
  run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code_nonzero
  assert_out_has "$SHA_D"
}

test_backfill_dry_run_prints_the_tags_it_would_create_and_creates_none() {
  stub_gh
  have_tag reread-v1.0.5 "$SHA_C"
  PLUGIN_TAGS_DRY_RUN=1 run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code 0
  assert_out_has "reread--v1.0.5 $SHA_C"
  [[ -z "$(created)" ]] || fail "created [$(created)]"
}

test_the_script_run_directly_backfills_from_the_command_line() {
  stub_gh
  have_tag handoff-v0.3.8 "$SHA_C"
  EXIT_CODE=0
  GH_TOKEN=x "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" backfill "$REPO" >"$OUTPUT" 2>&1 || EXIT_CODE=$?
  assert_exit_code 0
  [[ "$(created)" == "handoff--v0.3.8 $SHA_C" ]] || fail "created [$(created)]"
}

test_the_script_run_directly_with_an_unknown_command_fails_with_usage() {
  stub_gh
  EXIT_CODE=0
  "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" nonsense >"$OUTPUT" 2>&1 || EXIT_CODE=$?
  assert_exit_code_nonzero
  assert_out_has Usage
}

run_tests "$@"
