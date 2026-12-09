#!/usr/bin/env bash
# SHK-1872: redeploy old browser integration versions with the current definition and code.
# Each listed version is overwritten in place with what master builds, only the version string changes.
# See SHK-1872-findings.md for the behavior changes this causes for bots pinned to old versions.
#
# Prerequisite: build the workspace packages the integration depends on (cli, sdk, client).
# The integration itself is built by the script, once per version.
#
#   pnpm install && pnpm -F '@botpresshub/browser^...' build
#
# Usage (from anywhere in the repo):
#
#   BP_PROFILE=staging_bpteam \
#   SECRET_FIRECRAWL_API_KEY=... SECRET_SCREENSHOT_API_KEY=... \
#   SECRET_LOGO_API_KEY=... SECRET_POSTHOG_KEY=... \
#   ./integrations/browser/SHK-1872-redeploy-versions.sh [--dry-run] [version ...]
#
# Without version arguments, every deployed version except 0.8.8 is redeployed.
#
# Options (environment):
#   BP_PROFILE        CLI profile for the Botpress workspace (required)
#   BYPASS_BREAKING=1 pass --bypassBreakingChangeDetection to the CLI
#   ALLOW_CREATE=1    allow creating a version that does not exist yet (default: abort)
#
# For each version, the script builds and dry-runs first. Without --dry-run, it then
# deploys the same bundle (--noBuild). It stops at the first failure; rerun with the
# remaining versions as arguments.

set -euo pipefail

# v0/v1 versions first, highest traffic first (see SHK-1872), then the v2 versions
DEFAULT_VERSIONS=(
  0.7.0 0.4.1 0.2.2 0.4.2 0.1.1 0.1.0 0.3.0 0.5.1
  0.0.1 0.0.2 0.0.3 0.2.1 0.5.0 0.6.0
  0.8.0 0.8.1 0.8.2 0.8.3 0.8.4 0.8.5 0.8.6 0.8.7
)

dry_run=0
versions=()
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    -*) echo "Unknown option: $arg" >&2; exit 2 ;;
    *) versions+=("$arg") ;;
  esac
done
if [ ${#versions[@]} -eq 0 ]; then
  versions=("${DEFAULT_VERSIONS[@]}")
fi

: "${BP_PROFILE:?BP_PROFILE must be set to a CLI profile in the Botpress workspace}"
: "${SECRET_FIRECRAWL_API_KEY:?SECRET_FIRECRAWL_API_KEY must be set}"
: "${SECRET_SCREENSHOT_API_KEY:?SECRET_SCREENSHOT_API_KEY must be set}"
: "${SECRET_LOGO_API_KEY:?SECRET_LOGO_API_KEY must be set}"
: "${SECRET_POSTHOG_KEY:?SECRET_POSTHOG_KEY must be set}"

integration_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
definition="$integration_dir/integration.definition.ts"
version_pattern="^export const INTEGRATION_VERSION = '[0-9]+\.[0-9]+\.[0-9]+'$"

if [ "$(grep -cE "$version_pattern" "$definition")" -ne 1 ]; then
  echo "Expected exactly one INTEGRATION_VERSION line in $definition" >&2
  exit 1
fi

log_dir="$(mktemp -d)"
backup="$log_dir/integration.definition.ts.orig"
cp "$definition" "$backup"
restore_definition() { cp "$backup" "$definition"; }
trap restore_definition EXIT

secret_args=(
  --secrets "FIRECRAWL_API_KEY=$SECRET_FIRECRAWL_API_KEY"
  --secrets "SCREENSHOT_API_KEY=$SECRET_SCREENSHOT_API_KEY"
  --secrets "LOGO_API_KEY=$SECRET_LOGO_API_KEY"
  --secrets "POSTHOG_KEY=$SECRET_POSTHOG_KEY"
)
deploy_args=(-v -y --visibility public --allowDeprecated --profile "$BP_PROFILE")
if [ "${BYPASS_BREAKING:-0}" = "1" ]; then
  deploy_args+=(--bypassBreakingChangeDetection)
fi

echo "Profile:  $BP_PROFILE"
echo "Mode:     $([ "$dry_run" -eq 1 ] && echo 'dry run only' || echo 'DEPLOY')"
echo "Versions: ${versions[*]}"
echo "Logs:     $log_dir"

for version in "${versions[@]}"; do
  if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "Invalid version: $version" >&2
    exit 2
  fi

  echo -e "\n### browser v$version ###"
  sed -E "s/$version_pattern/export const INTEGRATION_VERSION = '$version'/" "$backup" > "$definition"

  log="$log_dir/$version.dry-run.log"
  (cd "$integration_dir" && pnpm exec bp deploy "${deploy_args[@]}" "${secret_args[@]}" --dryRun) 2>&1 | tee "$log"

  if ! grep -q 'Integration already exists' "$log" && [ "${ALLOW_CREATE:-0}" != "1" ]; then
    echo "browser v$version does not exist on this environment; the deploy would create it. Aborting (set ALLOW_CREATE=1 to allow)." >&2
    exit 1
  fi

  if [ "$dry_run" -eq 1 ]; then
    continue
  fi

  log="$log_dir/$version.deploy.log"
  (cd "$integration_dir" && pnpm exec bp deploy "${deploy_args[@]}" "${secret_args[@]}" --noBuild) 2>&1 | tee "$log"
done

echo -e "\nDone. Logs: $log_dir"
