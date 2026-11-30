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
SHA_E=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee

# stub_gh: a `gh` on PATH serving the tag refs API from $TEST_DIR/refs. A read of a missing tag fails
# with the 404 text the real gh prints; a read of any other missing route fails differently, so a test
# can tell "no such tag" from "the API broke" (GH_BROKEN=1 makes every call fail that way,
# GH_FAIL_TEXT makes every call fail printing that text, and
# GH_POST_BROKEN=1 only the call that creates a ref). A tag stored with type `raw` is served as its
# sha text verbatim, so a test can hand the script a reply that is not JSON.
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
[[ -z "${GH_FAIL_TEXT:-}" ]] || { printf '%s\n' "$GH_FAIL_TEXT" >&2; exit 1; }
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
  [[ -z "${GH_POST_BROKEN:-}" ]] || { echo "gh: Reference update failed (HTTP 422)" >&2; exit 1; }
  echo "$name $sha" >>"$dir/created"; echo "commit $sha" >"$dir/refs/$name"; exit 0
fi
case $route in
  repos/*/git/ref/tags/*)
    f=$dir/refs/${route##*/git/ref/tags/}
    [[ -r "$f" ]] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    read -r type sha <"$f"
    [[ "$type" != raw ]] || { echo "$sha"; exit 0; }
    out=$(jq -n --arg t "$type" --arg s "$sha" '{object: {type: $t, sha: $s}}') ;;
  repos/*/git/tags/*)
    f=$dir/tag-objects/${route##*/git/tags/}
    [[ -r "$f" ]] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    out=$(<"$f") ;;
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

seed_tag() { echo "${3:-commit} $2" >"$TEST_DIR/refs/$1"; }
created_tags() { cat "$TEST_DIR/created"; }
# assert_error_line_has <text>...: one ::error line of the output carries every <text>, so a failure
# names its tag, commit and cause in the annotation itself, not only somewhere in the log.
assert_error_line_has() {
  local line text
  while IFS= read -r line; do
    for text in "$@"; do [[ "$line" == *"$text"* ]] || continue 2; done
    return 0
  done < <(grep '^::error ' "$OUTPUT")
  fail "no ::error line has all of [$*] in [$(<"$OUTPUT")]"
}
count_workflow_commands() { grep -c '^::' "$OUTPUT"; }
# shellcheck disable=SC2034 # EXIT_CODE is read by assert_exit_code in canary-report-lib.sh
run_in_subshell() { # run_in_subshell <command...>: the output in $OUTPUT, the exit code in $EXIT_CODE
  EXIT_CODE=0
  ( "$@" ) >"$OUTPUT" 2>&1 || EXIT_CODE=$?
}

test_it_creates_the_double_dash_tag_at_the_release_commit() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code 0
  [[ "$(created_tags)" == "handoff--v0.3.9 $SHA_C" ]] || fail "created [$(created_tags)]"
}

test_it_leaves_an_existing_tag_at_the_same_commit_without_creating_anything() {
  stub_gh
  seed_tag handoff--v0.3.9 "$SHA_C"
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code 0
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_naming_both_commits_when_the_tag_exists_elsewhere() {
  stub_gh
  seed_tag handoff--v0.3.9 "$SHA_D"
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has "$SHA_D"
  assert_out_has "$SHA_C"
  assert_out_has handoff--v0.3.9
}

test_it_does_not_overwrite_a_tag_that_exists_elsewhere() {
  stub_gh
  seed_tag handoff--v0.3.9 "$SHA_D"
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_when_the_tag_lookup_fails_for_a_reason_other_than_not_found() {
  stub_gh
  GH_BROKEN=1 run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has 502
  assert_out_has 'cannot read handoff--v0.3.9'
}

test_it_follows_an_annotated_tag_to_the_commit_it_points_at() {
  stub_gh
  mkdir -p "$TEST_DIR/tag-objects"
  jq -n --arg s "$SHA_C" '{object: {type: "commit", sha: $s}}' >"$TEST_DIR/tag-objects/$SHA_E"
  seed_tag handoff--v0.3.9 "$SHA_E" tag
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code 0
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_refuses_a_component_with_a_character_outside_the_allowed_set() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" 'hand off' 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has "component 'hand off' cannot be part of a tag name"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_refuses_a_component_that_could_climb_out_of_the_tag_namespace() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" '../heads/main' 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has 'cannot be part of a tag name'
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_refuses_a_version_with_a_character_outside_the_allowed_set() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" handoff '0.3.9;rm' "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has "version '0.3.9;rm' cannot be part of a tag name"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_escapes_a_carriage_return_in_a_refused_version() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" handoff $'0.3.9\rx' "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has '0.3.9%0Dx'
  assert_out_lacks $'\r'
}

test_it_keeps_an_incomplete_release_output_from_starting_a_second_workflow_command() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" \
    "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" | jq -c 'del(.["plugins/handoff--sha"]) | .["plugins/handoff--tag_name"] = "x\n::add-mask::y"')"
  assert_exit_code_nonzero
  assert_out_lacks '::add-mask'
}

test_it_refuses_an_empty_component() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" '' 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has "component '' cannot be part of a tag name"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_keeps_a_refused_component_from_starting_a_second_workflow_command() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" $'x\n::warning::pwned' 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  [[ "$(grep -c '^::' "$OUTPUT")" == 1 ]] || fail "more than one workflow command in [$(<"$OUTPUT")]"
  assert_out_lacks '::warning'
}

test_it_keeps_a_double_colon_in_a_refused_version_out_of_the_annotation() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" handoff '1::2' "$SHA_C"
  assert_exit_code_nonzero
  [[ "$(sed 's/^::error title=Plugin tags failed:://' "$OUTPUT")" != *::* ]] || fail "output [$(<"$OUTPUT")]"
}

test_it_escapes_a_percent_sign_in_an_annotation() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" handoff '100%0A' "$SHA_C"
  assert_out_has '100%250A'
}

test_it_refuses_a_sha_that_is_not_forty_hex_digits() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 'main'
  assert_exit_code_nonzero
  assert_out_has "'main' is not a commit sha"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_refuses_a_component_containing_a_double_dot() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" 'hand..off' 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has "component 'hand..off' cannot be part of a tag name"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_naming_the_tag_when_creating_it_fails() {
  stub_gh
  GH_POST_BROKEN=1 run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has "cannot create handoff--v0.3.9 at $SHA_C"
  assert_out_lacks 'created handoff--v0.3.9'
}

test_it_fails_when_the_tag_lookup_reply_is_not_json() {
  stub_gh
  seed_tag handoff--v0.3.9 'not-json' raw
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has 'cannot read handoff--v0.3.9'
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_when_an_annotated_tag_object_cannot_be_read() {
  stub_gh
  seed_tag handoff--v0.3.9 "$SHA_E" tag
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_has 'cannot read handoff--v0.3.9'
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_prints_the_tag_it_would_create_and_creates_none_in_a_dry_run() {
  stub_gh
  PLUGIN_TAGS_DRY_RUN=1 run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code 0
  assert_out_has "would create handoff--v0.3.9 $SHA_C"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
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
  [[ "$(created_tags)" == "handoff--v0.3.9 $SHA_C"$'\n'"meter--v0.4.3 $SHA_D" ]] || fail "created [$(created_tags)]"
}

test_it_tags_a_release_of_one_plugin_and_no_other() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/reread:1.0.6:$SHA_C")"
  assert_exit_code 0
  [[ "$(created_tags)" == "reread--v1.0.6 $SHA_C" ]] || fail "created [$(created_tags)]"
}

test_it_creates_nothing_when_no_plugin_was_released() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" '{"releases_created":"false","paths_released":"[]"}'
  assert_exit_code 0
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_when_the_release_tag_name_does_not_end_in_the_version() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" \
    "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" | jq -c '.["plugins/handoff--tag_name"] = "handoff-v9.9.9"')"
  assert_exit_code_nonzero
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_when_a_released_path_has_no_sha_output() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" \
    "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" | jq -c 'del(.["plugins/handoff--sha"])')"
  assert_exit_code_nonzero
  assert_out_has 'release output for plugins/handoff is incomplete'
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_when_the_outputs_are_not_json() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" 'not json'
  assert_exit_code_nonzero
  assert_out_has 'cannot read paths_released'
}

test_it_tags_the_remaining_plugins_before_failing_on_one_that_exists_elsewhere() {
  stub_gh
  seed_tag handoff--v0.3.9 "$SHA_E"
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" "plugins/meter:0.4.3:$SHA_D")"
  assert_exit_code_nonzero
  [[ "$(created_tags)" == "meter--v0.4.3 $SHA_D" ]] || fail "created [$(created_tags)]"
}

test_it_names_the_backfill_command_that_recovers_a_failed_release() {
  stub_gh
  seed_tag handoff--v0.3.9 "$SHA_E"
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/handoff:0.3.9:$SHA_C")"
  assert_exit_code_nonzero
  assert_out_has 'Re-running the workflow does not retry the tags'
  assert_out_has "scripts/plugin-tags.sh backfill $REPO"
}

test_it_does_not_mention_the_backfill_after_a_successful_release() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/handoff:0.3.9:$SHA_C")"
  assert_exit_code 0
  assert_out_lacks backfill
}

test_it_fails_when_a_released_path_has_no_tag_name_output() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" \
    "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" | jq -c 'del(.["plugins/handoff--tag_name"])')"
  assert_exit_code_nonzero
  assert_out_has "release output for plugins/handoff is incomplete: tag ''"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_when_a_released_path_has_no_version_output() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" \
    "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" | jq -c 'del(.["plugins/handoff--version"])')"
  assert_exit_code_nonzero
  assert_out_has "version ''"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_tags_the_remaining_plugins_before_failing_on_one_with_incomplete_outputs() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" \
    "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" "plugins/meter:0.4.3:$SHA_D" | jq -c 'del(.["plugins/handoff--sha"])')"
  assert_exit_code_nonzero
  assert_out_has "scripts/plugin-tags.sh backfill $REPO"
  [[ "$(created_tags)" == "meter--v0.4.3 $SHA_D" ]] || fail "created [$(created_tags)]"
}

test_it_puts_a_placeholder_in_the_recovery_message_when_the_repo_is_not_owner_slash_name() {
  run_in_subshell plugin_tags_recovery_message 'evil$(x)/thrift'
  assert_exit_code 0
  assert_out_has 'scripts/plugin-tags.sh backfill <owner/repo> from a checkout of main'
  assert_out_lacks evil
}

test_it_backfills_a_double_dash_tag_at_the_commit_of_each_single_dash_tag() {
  stub_gh
  seed_tag handoff-v0.3.8 "$SHA_C"
  seed_tag meter-v0.4.2 "$SHA_D"
  run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code 0
  [[ "$(created_tags | sort)" == "handoff--v0.3.8 $SHA_C"$'\n'"meter--v0.4.2 $SHA_D" ]] || fail "created [$(created_tags)]"
}

test_it_backfills_nothing_for_tags_that_are_not_release_please_tags() {
  stub_gh
  seed_tag v1.0.0 "$SHA_C"
  seed_tag handoff--v0.3.8 "$SHA_C"
  run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code 0
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_a_backfill_when_an_existing_double_dash_tag_is_at_another_commit() {
  stub_gh
  seed_tag handoff-v0.3.8 "$SHA_C"
  seed_tag handoff--v0.3.8 "$SHA_D"
  run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code_nonzero
  assert_out_has "$SHA_D"
}

test_it_fails_a_backfill_when_the_tags_cannot_be_listed() {
  stub_gh
  seed_tag handoff-v0.3.8 "$SHA_C"
  GH_BROKEN=1 run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code_nonzero
  assert_out_has "cannot list the tags of $REPO"
}

test_it_prints_the_tags_a_backfill_dry_run_would_create_and_creates_none() {
  stub_gh
  seed_tag reread-v1.0.5 "$SHA_C"
  PLUGIN_TAGS_DRY_RUN=1 run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code 0
  assert_out_has "would create reread--v1.0.5 $SHA_C"
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_skips_a_backfill_tag_whose_version_does_not_start_with_a_digit() {
  stub_gh
  seed_tag handoff-vnext "$SHA_C"
  run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code 0
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_backfills_the_other_tags_before_failing_on_one_it_cannot_read() {
  stub_gh
  seed_tag handoff-v0.3.8 "$SHA_E" tag
  seed_tag meter-v0.4.2 "$SHA_D"
  run_in_subshell plugin_tags_backfill "$REPO"
  assert_exit_code_nonzero
  [[ "$(created_tags)" == "meter--v0.4.2 $SHA_D" ]] || fail "created [$(created_tags)]"
}

test_it_backfills_when_the_script_is_run_directly() {
  stub_gh
  seed_tag handoff-v0.3.8 "$SHA_C"
  GH_TOKEN=x run_in_subshell "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" backfill "$REPO"
  assert_exit_code 0
  [[ "$(created_tags)" == "handoff--v0.3.8 $SHA_C" ]] || fail "created [$(created_tags)]"
}

test_it_fails_with_usage_when_the_script_is_run_directly_with_an_unknown_command() {
  stub_gh
  run_in_subshell "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" nonsense
  assert_exit_code 2
  assert_out_has Usage
}

test_it_tags_the_release_in_outputs_when_the_script_runs_directly_with_release() {
  stub_gh
  RELEASE_PLEASE_OUTPUTS=$(release_outputs "plugins/handoff:0.3.9:$SHA_C") GH_TOKEN=x \
    run_in_subshell "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" release "$REPO"
  assert_exit_code 0
  [[ "$(created_tags)" == "handoff--v0.3.9 $SHA_C" ]] || fail "created [$(created_tags)]"
}

test_it_fails_naming_outputs_when_the_script_runs_release_without_outputs() {
  stub_gh
  run_in_subshell env -u RELEASE_PLEASE_OUTPUTS "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" release "$REPO"
  assert_exit_code_nonzero
  assert_out_has 'RELEASE_PLEASE_OUTPUTS is not set'
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_fails_with_usage_when_the_script_runs_release_without_a_repo() {
  stub_gh
  RELEASE_PLEASE_OUTPUTS='{"paths_released":"[]"}' run_in_subshell "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" release
  assert_exit_code_nonzero
  assert_out_has 'Usage: plugin-tags.sh release <owner/repo>'
}

test_it_fails_with_usage_when_the_script_runs_backfill_without_a_repo() {
  stub_gh
  run_in_subshell "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" backfill
  assert_exit_code_nonzero
  assert_out_has 'Usage: plugin-tags.sh backfill <owner/repo>'
}

test_it_names_the_tag_the_commit_and_the_cause_in_one_annotation_when_a_lookup_fails() {
  stub_gh
  GH_BROKEN=1 run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_error_line_has handoff--v0.3.9 "$SHA_C" 'HTTP 502'
}

test_it_keeps_a_multi_line_gh_failure_on_the_one_annotation_line() {
  stub_gh
  GH_FAIL_TEXT=$'gh: boom\n::warning::pwned %0A::add-mask::x' run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  [[ "$(wc -l <"$OUTPUT" | tr -d ' ')" == 1 ]] || fail "expected one line in [$(<"$OUTPUT")]"
  assert_out_lacks '::warning'
  assert_out_lacks '::add-mask'
  assert_out_has 'pwned %250A'
}

test_it_names_the_cause_from_gh_when_a_create_fails() {
  stub_gh
  GH_POST_BROKEN=1 run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_error_line_has "cannot create handoff--v0.3.9 at $SHA_C" 'HTTP 422'
}

test_it_names_the_version_and_commit_of_a_refused_component() {
  stub_gh
  run_in_subshell plugin_tags_ensure "$REPO" 'hand off' 0.3.9 "$SHA_C"
  assert_error_line_has 'hand off--v0.3.9' "$SHA_C"
}

test_it_fails_on_a_tag_whose_ref_names_no_sha_instead_of_reading_a_commit_named_null() {
  stub_gh
  seed_tag handoff--v0.3.9 '{"object":{"type":"commit"}}' raw
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_exit_code_nonzero
  assert_out_lacks 'already exists at null'
  assert_error_line_has 'cannot read handoff--v0.3.9' 'not a commit'
  [[ -z "$(created_tags)" ]] || fail "created [$(created_tags)]"
}

test_it_names_the_object_when_an_annotated_tag_object_is_unreadable() {
  stub_gh
  seed_tag handoff--v0.3.9 "$SHA_E" tag
  run_in_subshell plugin_tags_ensure "$REPO" handoff 0.3.9 "$SHA_C"
  assert_error_line_has 'cannot read handoff--v0.3.9' "$SHA_E" 'HTTP 404'
}

test_it_names_a_release_tag_that_lacks_the_version_suffix() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" \
    "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" | jq -c '.["plugins/handoff--tag_name"] = "handoff-v9.9.9"')"
  assert_error_line_has "'handoff-v9.9.9'" 'does not end in -v0.3.9' "$SHA_C"
}

test_it_names_the_backfill_command_when_the_release_outputs_are_unreadable() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" 'not json'
  assert_exit_code_nonzero
  assert_error_line_has "scripts/plugin-tags.sh backfill $REPO"
}

test_it_ends_a_successful_release_with_a_summary_of_the_tags_it_created() {
  stub_gh
  seed_tag meter--v0.4.3 "$SHA_D"
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" "plugins/meter:0.4.3:$SHA_D")"
  assert_exit_code 0
  [[ "$(tail -n 1 "$OUTPUT")" == 'Plugin tags: created: handoff--v0.3.9; already in place: meter--v0.4.3' ]] \
    || fail "last line [$(tail -n 1 "$OUTPUT")]"
}

test_it_says_it_created_none_for_a_release_with_no_paths() {
  stub_gh
  run_in_subshell plugin_tags_release "$REPO" '{"releases_created":"true","paths_released":"[]"}'
  assert_exit_code 0
  assert_out_has 'Plugin tags: created: none; already in place: none'
}

test_it_says_some_failed_in_the_summary_of_a_failed_release() {
  stub_gh
  seed_tag handoff--v0.3.9 "$SHA_E"
  run_in_subshell plugin_tags_release "$REPO" "$(release_outputs "plugins/handoff:0.3.9:$SHA_C" "plugins/meter:0.4.3:$SHA_D")"
  assert_out_has 'Plugin tags: created: meter--v0.4.3; already in place: none; some failed'
}

test_it_lists_what_it_would_create_in_the_summary_of_a_backfill_dry_run() {
  stub_gh
  seed_tag reread-v1.0.5 "$SHA_C"
  PLUGIN_TAGS_DRY_RUN=1 run_in_subshell plugin_tags_backfill "$REPO"
  assert_out_has 'Plugin tags: would create: reread--v1.0.5; already in place: none'
}

test_it_names_the_cause_when_the_tag_listing_fails() {
  stub_gh
  GH_BROKEN=1 run_in_subshell plugin_tags_backfill "$REPO"
  assert_error_line_has "cannot list the tags of $REPO" 'HTTP 502'
}

test_it_annotates_a_backfill_tag_it_cannot_read_with_the_tag_it_would_have_made() {
  stub_gh
  seed_tag handoff-v0.3.8 "$SHA_E" tag
  run_in_subshell plugin_tags_backfill "$REPO"
  assert_error_line_has 'cannot read tag handoff-v0.3.8' 'handoff--v0.3.8 was not created' "$SHA_E"
}

test_it_annotates_the_failure_and_the_recovery_of_a_failed_direct_release_run() {
  stub_gh
  seed_tag handoff--v0.3.9 "$SHA_E"
  RELEASE_PLEASE_OUTPUTS=$(release_outputs "plugins/handoff:0.3.9:$SHA_C") GH_TOKEN=x \
    run_in_subshell "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" release "$REPO"
  assert_exit_code 1
  assert_error_line_has handoff--v0.3.9 "$SHA_E" "$SHA_C"
  assert_error_line_has "scripts/plugin-tags.sh backfill $REPO"
  [[ "$(count_workflow_commands)" == 2 ]] || fail "expected two annotations in [$(<"$OUTPUT")]"
}

test_it_prints_the_summary_of_a_successful_direct_release_run() {
  stub_gh
  RELEASE_PLEASE_OUTPUTS=$(release_outputs "plugins/handoff:0.3.9:$SHA_C") GH_TOKEN=x \
    run_in_subshell "$BASH" "$REPO_ROOT/scripts/plugin-tags.sh" release "$REPO"
  assert_exit_code 0
  assert_out_has 'Plugin tags: created: handoff--v0.3.9; already in place: none'
}

run_tests "$@"
