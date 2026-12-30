import resizeScript from "./frame-scripts/resize.js?raw"
import findScript from "./frame-scripts/find.js?raw"
import linkScript from "./frame-scripts/link.js?raw"

/**
 * Frame-side scripts, imported verbatim with Vite `?raw`.
 *
 * Why raw strings instead of serializing TS functions with
 * `Function.prototype.toString()`: the Tauri CSP pins inline-script
 * SHA-256 hashes. A serialized function's source changes under
 * minification in production builds, so its hash can never be pinned —
 * the script would be blocked in packaged builds. Raw file contents are
 * byte-identical in dev and production, so the hashes in
 * src-tauri/tauri.conf.json are stable. `frame-scripts.test.ts` computes
 * the hashes from these exact strings and fails if the CSP drifts, and
 * exercises the scripts in jsdom.
 *
 * The hardcoded message-type/attr literals inside the .js files are
 * guarded by the same test against the exported constants in
 * find-session.ts and safe-email-frame.tsx.
 */
export const RESIZE_SCRIPT: string = resizeScript
export const FIND_SCRIPT: string = findScript
export const LINK_SCRIPT: string = linkScript
