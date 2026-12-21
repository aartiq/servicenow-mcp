#!/usr/bin/env bash
# Copy the canonical skills/ folder into every plugin package that carries its own copy.
# Plugin formats only load files inside the plugin folder (no ../ paths, no symlinks),
# so each package carries a copy. Run this after editing anything in skills/.
#   plugins/nowaikit/skills               Claude Code, Codex, Cursor, VS Code, Kiro (exact copy)
#   plugins/nowaikit-skills/skills        Claude directory skills-only plugin: the 40 Apex skills generated from
#                                         src/prompts/capabilities (needs a build) plus the curated skills with no
#                                         Apex equivalent (flow debugger, update set review)
#   clients/antigravity/nowaikit/skills   Antigravity (canonical skills plus its own extras,
#                                         such as servicenow-workspace, which are kept)
# The Gemini CLI extension reads skills/ at the repo root directly, so it needs no copy.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

copy_skills() {
  local dest="$1" mode="$2"
  if [ "$mode" = exact ]; then rm -rf "$dest"; fi
  mkdir -p "$dest"
  for d in skills/*/; do
    d="${d%/}"
    [ -f "$d/SKILL.md" ] || continue
    rm -rf "$dest/$(basename "$d")"
    cp -R "$d" "$dest/"
  done
  find "$dest" -name .DS_Store -delete
  echo "Synced skills into $dest ($(ls "$dest" | wc -l | tr -d ' ') folders)"
}

copy_skills plugins/nowaikit/skills exact
rm -rf plugins/nowaikit-skills/skills && mkdir -p plugins/nowaikit-skills/skills
node scripts/gen-apex-skills.mjs plugins/nowaikit-skills/skills >/dev/null
for d in servicenow-flow-debugger servicenow-update-set-review; do cp -R "skills/$d" plugins/nowaikit-skills/skills/; done
find plugins/nowaikit-skills -name .DS_Store -delete
echo "Synced skills into plugins/nowaikit-skills/skills ($(ls plugins/nowaikit-skills/skills | wc -l | tr -d ' ') folders)"
copy_skills clients/antigravity/nowaikit/skills merge
