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
echo "Threshold: Artifacts created before $CUTOFF_DATE"
if [ "$DRY_RUN" = true ]; then echo "!!! RUNNING IN DRY RUN MODE - NO DELETIONS WILL OCCUR !!!"; fi
echo "----------------------------------------------------"

# 1. Fetch all repositories for the target (User or Org)
# Using 'gh repo list' handles both users and orgs automatically
repos=$(gh repo list "$TARGET" --limit 1000 --json nameWithOwner -q '.[].nameWithOwner')

for repo in $repos; do
  echo "Checking: $repo"

  # Fetch artifacts with ID, Name, and Created Date
  artifacts=$(gh api "repos/$repo/actions/artifacts" --paginate -q '.artifacts[] | "\(.id)|\(.created_at)|\(.name)"')

  if [ -z "$artifacts" ]; then
    continue
  fi

  while IFS='|' read -r art_id art_date art_name; do
    # Extract just the date part (YYYY-MM-DD)
    created_date=$(echo "$art_date" | cut -d'T' -f1)

    if [[ "$created_date" < "$CUTOFF_DATE" ]]; then
      if [ "$DRY_RUN" = true ]; then
        echo "  [DRY RUN] Would delete: $art_name ($art_id) from $created_date"
      else
        echo "  DELETING: $art_name ($art_id) from $created_date"
        gh api -X DELETE "repos/$repo/actions/artifacts/$art_id" --silent
      fi
    fi
  done <<< "$artifacts"
done

echo "----------------------------------------------------"
echo "Cleanup check complete."