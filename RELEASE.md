# Releasing NowAIKit

1. Run `node scripts/bump-version.mjs <x.y.z>` and add the release to `CHANGELOG.md`.
2. Run `npm run build`, `npm run lint` and `npm test`.
3. Push `main`, then run `scripts/sync-mirror.sh` so both public repositories match.
4. Run the **Publish to npm** workflow, then the **MCP Registry** workflow.
5. Push the tag `v<x.y.z>` to build the desktop apps and create the GitHub release.
