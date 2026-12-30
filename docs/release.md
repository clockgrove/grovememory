# Releasing GroveMemory

Provenance needs a public repository. Before tagging, make the owner a required reviewer of the GitHub environment `npm-release` and configure npm trusted publishing for `clockgrove/grovememory`, workflow `release.yml`, environment `npm-release`. No npm token is needed.

1. Set the same version in `package.json`, `src/version.ts`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` and `plugin.json`. Run **Release** by hand to rehearse packing and testing on Linux and macOS without publishing.
2. Push a matching tag on that commit, for example `v1.0.0` for version `1.0.0`.
3. The workflow runs every test, also the long ones, on that commit. Review the two installs and approve `npm-release` within seven days. The workflow publishes that tarball with provenance, then creates the GitHub release.
