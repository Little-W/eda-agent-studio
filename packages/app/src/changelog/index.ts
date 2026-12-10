/**
 * What's new: Studio release notes rendered in the app when a source is configured.
 *
 * Two things leave this module — the host the app shell mounts, and the command
 * every entry point calls. Where the document comes from, how it is parsed, and
 * how much of it renders at once stay inside; import from `@/changelog`, never
 * a path within it.
 */
export { isChangelogAvailable } from "./internal/changelog-source";
export { ChangelogHost } from "./changelog-host";
export { openChangelog } from "./open-changelog";
