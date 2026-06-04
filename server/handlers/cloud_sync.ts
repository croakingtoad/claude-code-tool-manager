/**
 * Cloud sync commands — all stubbed (not available in web mode).
 */
import { notImplemented } from "../utils.ts";

export const cloudSyncStub = () => notImplemented();

// All 14 cloud_sync command stubs are handled centrally via the router.
// Any request to /api/cloud_sync_* or related returns 501.
