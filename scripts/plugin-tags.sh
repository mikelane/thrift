#!/usr/bin/env bash
# Adds a <component>--v<version> tag beside each <component>-v<version> tag release-please creates.
# The Claude Code engine resolves a plugin dependency's version range against `<name>--v<version>`
# tags (`claude plugin tag`), and release-please's own tag format must not change, so both exist.
# Sourced by .github/tests/plugin-tags.test.sh; run directly by .github/workflows/release-please.yml:
#   plugin-tags.sh release <owner/repo>    reads the release-please action's outputs from $OUTPUTS
#   plugin-tags.sh backfill <owner/repo>   tags every existing <component>-v<version> tag
#                                          (PLUGIN_TAGS_DRY_RUN=1 only prints what it would create)
# Needs gh, jq and GH_TOKEN with contents: write. Tags are made through the refs API, so no clone
# and no git identity are needed.

plugin_tags_error() {
  echo "::error title=Plugin tags failed::$*"
}

# plugin_tags_is_name_part <string>: succeeds when <string> is a non-empty run of letters, digits, `.`,
# `_` and `-`, so it can be part of a tag ref without climbing out of refs/tags/.
plugin_tags_is_name_part() {
  [[ "$1" =~ ^[A-Za-z0-9._-]+$ && "$1" != *..* ]]
}

# plugin_tags_commit_of <repo> <tag>: prints the commit <tag> points at. Returns 3 when the tag does
# not exist and 1 for any other failure, so a broken API never reads as a missing tag.
plugin_tags_commit_of() {
  local response type sha
  response=$(gh api "repos/$1/git/ref/tags/$2" 2>&1) || {
    [[ "$response" == *'HTTP 404'* ]] && return 3
    echo "cannot read tag $2: $response" >&2
    return 1
  }
  type=$(jq -r '.object.type' <<<"$response") && sha=$(jq -r '.object.sha' <<<"$response") || return 1
  if [[ "$type" == tag ]]; then
    sha=$(gh api "repos/$1/git/tags/$sha" --jq '.object.sha') || return 1
  fi
  echo "$sha"
}

# plugin_tags_ensure <repo> <component> <version> <sha>: makes <component>--v<version> point at <sha>.
# An existing tag at <sha> is left alone; one anywhere else is an error naming both commits.
plugin_tags_ensure() {
  local repo=$1 component=$2 version=$3 sha=$4 tag existing status=0
  plugin_tags_is_name_part "$component" || { plugin_tags_error "component '$component' is not a name"; return 1; }
  plugin_tags_is_name_part "$version" || { plugin_tags_error "version '$version' is not a version"; return 1; }
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { plugin_tags_error "'$sha' is not a commit sha"; return 1; }
  tag=$component--v$version
  existing=$(plugin_tags_commit_of "$repo" "$tag") || status=$?
  if (( status == 0 )); then
    [[ "$existing" == "$sha" ]] && { echo "$tag already at $sha"; return 0; }
    plugin_tags_error "$tag already exists at $existing, not at $sha"
    return 1
  fi
  (( status == 3 )) || { plugin_tags_error "cannot read $tag"; return 1; }
  if [[ -n "${PLUGIN_TAGS_DRY_RUN:-}" ]]; then
    echo "would create $tag $sha"
    return 0
  fi
  gh api -X POST "repos/$repo/git/refs" -f "ref=refs/tags/$tag" -f "sha=$sha" >/dev/null \
    || { plugin_tags_error "cannot create $tag at $sha"; return 1; }
  echo "created $tag at $sha"
}

# plugin_tags_release <repo> <outputs-json>: tags each plugin the release-please action released.
# <outputs-json> is toJson(steps.<id>.outputs): `paths_released` is a JSON array held in a string, and
# each path has `<path>--tag_name`, `<path>--version` and `<path>--sha`. The component is the tag name
# without its `-v<version>` suffix. A plugin that fails does not stop the others; the call fails.
plugin_tags_release() {
  local repo=$1 outputs=$2 paths path tag_name version sha component status=0
  paths=$(jq -r '.paths_released | fromjson | .[]' <<<"$outputs") \
    || { plugin_tags_error "cannot read paths_released from the release-please outputs"; return 1; }
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    tag_name=$(jq -r --arg k "$path--tag_name" '.[$k] // empty' <<<"$outputs")
    version=$(jq -r --arg k "$path--version" '.[$k] // empty' <<<"$outputs")
    sha=$(jq -r --arg k "$path--sha" '.[$k] // empty' <<<"$outputs")
    component=${tag_name%"-v$version"}
    if [[ -z "$tag_name" || -z "$version" || -z "$sha" || "$component" == "$tag_name" ]]; then
      plugin_tags_error "release output for $path is incomplete: tag '$tag_name', version '$version', sha '$sha'"
      status=1
      continue
    fi
    plugin_tags_ensure "$repo" "$component" "$version" "$sha" || status=1
  done <<<"$paths"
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

# plugin_tags_backfill <repo>: runs plugin_tags_ensure for every <component>-v<version> tag, at the
# commit that tag points at (not at HEAD).
plugin_tags_backfill() {
  local repo=$1 names name component version sha status=0
  names=$(gh api --paginate "repos/$repo/git/matching-refs/tags/" | jq -r '.[].ref | ltrimstr("refs/tags/")') \
    || { plugin_tags_error "cannot list the tags of $repo"; return 1; }
  while IFS= read -r name; do
    [[ "$name" != *--v* && "$name" =~ ^(.+)-v([0-9].*)$ ]] || continue
    component=${BASH_REMATCH[1]}
    version=${BASH_REMATCH[2]}
    sha=$(plugin_tags_commit_of "$repo" "$name") || { status=1; continue; }
    plugin_tags_ensure "$repo" "$component" "$version" "$sha" || status=1
  done <<<"$names"
  return "$status"
}

plugin_tags_main() {
  case "${1:-}" in
    release) plugin_tags_release "${2:?Usage: plugin-tags.sh release <owner/repo>}" "${OUTPUTS:?OUTPUTS is not set}" ;;
    backfill) plugin_tags_backfill "${2:?Usage: plugin-tags.sh backfill <owner/repo>}" ;;
    *) echo "Usage: plugin-tags.sh release|backfill <owner/repo>" >&2; return 2 ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  plugin_tags_main "$@"
fi
