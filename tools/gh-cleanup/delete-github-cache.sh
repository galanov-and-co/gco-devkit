#!/bin/bash

# --- CONFIGURATION ---
TARGET="galanov-and-co"  # Replace with your username or org name
DAYS_OLD=1
DRY_RUN=false               # Set to false to actually delete
# ---------------------

# Cross-platform date calculation (macOS and Linux)
if [[ "$OSTYPE" == "darwin"* ]]; then
  CUTOFF_DATE=$(date -v-${DAYS_OLD}d +%Y-%m-%d)
else
  CUTOFF_DATE=$(date --date="${DAYS_OLD} days ago" +%Y-%m-%d)
fi

echo "Target: $TARGET"
echo "Threshold: Caches not accessed since before $CUTOFF_DATE"
if [ "$DRY_RUN" = true ]; then echo "!!! DRY RUN MODE - NO DELETIONS !!!"; fi
echo "----------------------------------------------------"

# 1. Get all repositories for the target
repos=$(gh repo list "$TARGET" --limit 1000 --json nameWithOwner -q '.[].nameWithOwner')

for repo in $repos; do
  echo "Checking caches for: $repo"

  # Fetching cache list
  # Note: gh cache list returns a maximum of 100 per repo by default
  caches=$(gh cache list --repo "$repo" --limit 100 --json id,lastAccessedAt,key -q '.[] | "\(.id)|\(.lastAccessedAt)|\(.key)"')

  if [ -z "$caches" ]; then
    continue
  fi

  while IFS='|' read -r cache_id last_access cache_key; do
    access_date=$(echo "$last_access" | cut -d'T' -f1)

    if [[ "$access_date" < "$CUTOFF_DATE" ]]; then
      if [ "$DRY_RUN" = true ]; then
        echo "  [DRY RUN] Would delete cache: $cache_key ($access_date)"
      else
        echo "  DELETING cache: $cache_key ($access_date)"
        # REMOVED --silent flag. Using standard redirection to suppress output if needed
        gh cache delete "$cache_id" --repo "$repo" > /dev/null 2>&1
      fi
    fi
  done <<< "$caches"
done

echo "----------------------------------------------------"
echo "Cache cleanup complete."