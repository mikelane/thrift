#!/usr/bin/env bash
# Adds a <name>--v<version> tag beside each <name>-v<version> tag release-please creates. In this
# script the `component` is the plugin name.
# The Claude Code engine resolves a plugin dependency's version range against `<name>--v<version>`
# tags (`claude plugin tag`), and release-please's own tag format must not change, so both exist.
# Sourced by .github/tests/plugin-tags.test.sh; run directly by .github/workflows/release-please.yml:
#   plugin-tags.sh release <owner/repo>    reads the release-please action's outputs from $RELEASE_PLEASE_OUTPUTS
#   plugin-tags.sh backfill <owner/repo>   tags every existing <name>-v<version> tag
#                                          (PLUGIN_TAGS_DRY_RUN=1 only prints what it would create)
# Needs gh, jq and GH_TOKEN with contents: write. Tags are made through the refs API, so no clone
# and no git identity are needed.

# plugin_tags_error <message...>: one error annotation. The message carries values that failed
# validation (or came from the API), so `%`, CR and LF are escaped as the runner expects and every `::`
# is broken up: no value can end the annotation, start a second line or read as a workflow command.
plugin_tags_error() {
  local message="$*"
  message=${message//\%/%25}
  message=${message//$'\r'/%0D}
  message=${message//$'\n'/%0A}
  while [[ "$message" == *::* ]]; do
    message=${message//::/: :}
  done
  printf '::error title=Plugin tags failed::%s\n' "$message"
}

# plugin_tags_is_ref_safe <string>: succeeds when <string> is a non-empty run of letters, digits, `.`,
# `_` and `-`, so it can be part of a tag ref without climbing out of refs/tags/.
plugin_tags_is_ref_safe() {
  [[ "$1" =~ ^[A-Za-z0-9._-]+$ && "$1" != *..* ]]
}

# plugin_tags_commit_of <repo> <tag>: prints the commit <tag> points at. Returns 3 when the tag does
# not exist and 1 for any other failure, so a broken API never reads as a missing tag. On a failure
# it prints the cause instead of a commit (its caller captures stdout and puts the cause in the
# annotation; nothing goes to stderr, where a line of gh's output could read as a workflow command).
plugin_tags_commit_of() {
  local response object_type sha
  response=$(gh api "repos/$1/git/ref/tags/$2" 2>&1) || {
    [[ "$response" == *'HTTP 404'* ]] && return 3
    echo "${response:-gh api failed with no output}"
    return 1
  }
  object_type=$(jq -r '.object.type // empty' <<<"$response" 2>/dev/null) \
    && sha=$(jq -r '.object.sha // empty' <<<"$response" 2>/dev/null) \
    || { echo "the ref API reply is not JSON: $response"; return 1; }
  if [[ "$object_type" == tag ]]; then
    response=$(gh api "repos/$1/git/tags/$sha" 2>&1) \
      || { echo "cannot read the annotated tag object $sha: ${response:-gh api failed with no output}"; return 1; }
    object_type=$(jq -r '.object.type // empty' <<<"$response" 2>/dev/null) \
      && sha=$(jq -r '.object.sha // empty' <<<"$response" 2>/dev/null) \
      || { echo "the annotated tag object reply is not JSON: $response"; return 1; }
  fi
  [[ "$object_type" == commit && "$sha" =~ ^[0-9a-f]{40}$ ]] \
    || { echo "it points at a ${object_type:-missing} object '$sha', not a commit"; return 1; }
  echo "$sha"
}

# plugin_tags_ensure <repo> <component> <version> <sha>: makes <name>--v<version> point at <sha>.
# An existing tag at <sha> is left alone; one anywhere else is an error naming both commits.
plugin_tags_ensure() {
  local repo=$1 component=$2 version=$3 sha=$4 tag existing_sha reply lookup_status=0
  local wanted="tag $component--v$version at $sha"
  plugin_tags_is_ref_safe "$component" || { plugin_tags_error "component '$component' cannot be part of a tag name, so no $wanted"; return 1; }
  plugin_tags_is_ref_safe "$version" || { plugin_tags_error "version '$version' cannot be part of a tag name, so no $wanted"; return 1; }
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { plugin_tags_error "'$sha' is not a commit sha, so no $wanted"; return 1; }
  tag=$component--v$version
  existing_sha=$(plugin_tags_commit_of "$repo" "$tag") || lookup_status=$?
  if (( lookup_status == 0 )); then
    [[ "$existing_sha" == "$sha" ]] && { echo "$tag already at $sha"; PLUGIN_TAGS_KEPT="${PLUGIN_TAGS_KEPT:-} $tag"; return 0; }
    plugin_tags_error "$tag already exists at $existing_sha, not at $sha; it was left alone"
    return 1
  fi
  (( lookup_status == 3 )) || { plugin_tags_error "cannot read $tag to create it at $sha: $existing_sha"; return 1; }
  if [[ -n "${PLUGIN_TAGS_DRY_RUN:-}" ]]; then
    echo "would create $tag $sha"
    PLUGIN_TAGS_CREATED="${PLUGIN_TAGS_CREATED:-} $tag"
    return 0
  fi
  reply=$(gh api -X POST "repos/$repo/git/refs" -f "ref=refs/tags/$tag" -f "sha=$sha" 2>&1) \
    || { plugin_tags_error "cannot create $tag at $sha: ${reply:-gh api failed with no output}"; return 1; }
  echo "created $tag at $sha"
  PLUGIN_TAGS_CREATED="${PLUGIN_TAGS_CREATED:-} $tag"
}

# plugin_tags_summary <status>: one closing line listing the tags created (or, in a dry run, the tags
# it would create) and the ones already in place, so a green step shows what it did. Resets both lists.
plugin_tags_summary() {
  local verb=created
  [[ -z "${PLUGIN_TAGS_DRY_RUN:-}" ]] || verb='would create'
  echo "Plugin tags: $verb:${PLUGIN_TAGS_CREATED:- none}; already in place:${PLUGIN_TAGS_KEPT:- none}$([[ "$1" == 0 ]] || echo '; some failed, see the errors above')"
  PLUGIN_TAGS_CREATED='' PLUGIN_TAGS_KEPT=''
}

# plugin_tags_release <repo> <outputs-json>: tags each plugin the release-please action released.
# <outputs-json> is toJson(steps.<id>.outputs): `paths_released` is a JSON array held in a string, and
# each path has `<path>--tag_name`, `<path>--version` and `<path>--sha`. The component is the tag name
# without its `-v<version>` suffix. A plugin that fails does not stop the others; the call fails.
plugin_tags_release() {
  local repo=$1 outputs=$2 paths path tag_name version sha component status=0
  # A failure here still gets the recovery annotation: release-please has already cut the releases.
  paths=$(jq -r '.paths_released | fromjson | .[]' <<<"$outputs" 2>&1) || {
    plugin_tags_error "cannot read paths_released from the release-please outputs, so no tag was created: $paths"
    paths='' status=1
  }
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    tag_name=$(jq -r --arg k "$path--tag_name" '.[$k] // empty' <<<"$outputs")
    version=$(jq -r --arg k "$path--version" '.[$k] // empty' <<<"$outputs")
    sha=$(jq -r --arg k "$path--sha" '.[$k] // empty' <<<"$outputs")
    component=${tag_name%"-v$version"}
    if [[ -z "$tag_name" || -z "$version" || -z "$sha" ]]; then
      plugin_tags_error "release output for $path is incomplete: tag '$tag_name', version '$version', sha '$sha'"
      status=1
      continue
    fi
    if [[ "$component" == "$tag_name" ]]; then
      plugin_tags_error "release tag '$tag_name' for $path does not end in -v$version, so no --v tag was created at $sha"
      status=1
      continue
    fi
    plugin_tags_ensure "$repo" "$component" "$version" "$sha" || status=1
  done <<<"$paths"
  plugin_tags_summary "$status"
  (( status == 0 )) || plugin_tags_error "$(plugin_tags_recovery_message "$repo")"
  return "$status"
}

# plugin_tags_recovery_message <repo>: how to finish a release whose tag step failed. release-please has
# already labelled the release PR `autorelease: tagged`, so a re-run of the workflow creates no release
# and skips the tag step; only the backfill (which leaves a tag already in place alone) retries it.
plugin_tags_recovery_message() {
  local repo=$1
  [[ "$repo" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || repo='<owner/repo>'
  echo "Re-running the workflow does not retry the tags. Run GH_TOKEN=\$(gh auth token) scripts/plugin-tags.sh backfill $repo from a checkout of main."
}

# plugin_tags_backfill <repo>: runs plugin_tags_ensure for every <name>-v<version> tag, at the
# commit that tag points at (not at HEAD).
plugin_tags_backfill() {
  local repo=$1 tag_names tag_name component version sha read_status status=0
  # --jq rather than a pipe into jq: sourced by its test, this runs without pipefail, and a failed
  # listing must not read as a repository with no tags.
  tag_names=$(gh api --paginate "repos/$repo/git/matching-refs/tags/" --jq '.[].ref | ltrimstr("refs/tags/")' 2>&1) \
    || { plugin_tags_error "cannot list the tags of $repo: ${tag_names:-gh api failed with no output}"; return 1; }
  while IFS= read -r tag_name; do
    [[ "$tag_name" != *--v* && "$tag_name" =~ ^(.+)-v([0-9].*)$ ]] || continue
    component=${BASH_REMATCH[1]}
    version=${BASH_REMATCH[2]}
    read_status=0
    sha=$(plugin_tags_commit_of "$repo" "$tag_name") || read_status=$?
    if (( read_status != 0 )); then
      (( read_status != 3 )) || sha='not found (deleted after the tag list was read?)'
      plugin_tags_error "cannot read tag $tag_name, so $component--v$version was not created: $sha"
      status=1
      continue
    fi
    plugin_tags_ensure "$repo" "$component" "$version" "$sha" || status=1
  done <<<"$tag_names"
  plugin_tags_summary "$status"
  return "$status"
}

plugin_tags_main() {
  case "${1:-}" in
    release) plugin_tags_release "${2:?Usage: plugin-tags.sh release <owner/repo>}" "${RELEASE_PLEASE_OUTPUTS:?RELEASE_PLEASE_OUTPUTS is not set}" ;;
    backfill) plugin_tags_backfill "${2:?Usage: plugin-tags.sh backfill <owner/repo>}" ;;
    *) echo "Usage: plugin-tags.sh release|backfill <owner/repo>" >&2; return 2 ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  plugin_tags_main "$@"
fi
