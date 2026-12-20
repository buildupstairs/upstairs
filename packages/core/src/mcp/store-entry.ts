// `@upstairs/core/store`: the folder store and its refusals without the MCP server. The CLI's
// write commands (`upstairs team`, `desk`, `parked`) take the folder's lock through it, so they
// never load the MCP SDK, which only `upstairs mcp` starts (packages/cli/src/main.ts).
export { FolderStore, type FolderStoreOptions, type HeldLock } from "./folder-store.ts";
export { StoreError, type StoreErrorCode } from "./store.ts";
