/**
 * Guards for caller-supplied names that become paths under a fixed directory.
 */
import { resolve, sep } from "node:path";

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

function invalid(name: unknown): Error {
  return Object.assign(new Error(`Invalid name: ${JSON.stringify(name)}`), { status: 400 });
}

/** Throws a 400 unless `name` is a plain basename: no separators, no leading dot, no "..". */
export function assertSafeName(name: unknown): string {
  if (typeof name !== "string" || !SAFE_NAME.test(name) || name.includes("..")) throw invalid(name);
  return name;
}

/** True when `resolve(dir, name)` is strictly inside `dir`. */
export function isInside(dir: string, name: string): boolean {
  return resolve(dir, name).startsWith(resolve(dir) + sep);
}

/** Returns `resolve(dir, name)`, or throws a 400 if it would land outside `dir`. */
export function containedPath(dir: string, name: string): string {
  if (!isInside(dir, name)) throw invalid(name);
  return resolve(dir, name);
}
