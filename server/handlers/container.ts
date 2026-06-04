/**
 * Container commands — all stubbed (not available in web mode).
 */
import { notImplemented } from "../utils.ts";

export const containerStub = () => notImplemented();

// All 26 container command stubs are handled centrally via the router.
// Any request to /api/container_* or /api/docker_* returns 501.
