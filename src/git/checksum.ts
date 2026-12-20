// The checksum lines shared by every binary view. No VS Code dependency.
import { T } from './i18n';

/**
 * Lines after "stored ...": when the value the viewer computed equals the stored one it is not
 * shown a second time, only "result OK"; otherwise the computed value and "result MISMATCH".
 * @param what how the viewer computed it, e.g. "SHA-1 of all preceding bytes"
 */
export function checksumResultLines(computed: string, ok: boolean, what: string): string[] {
  if (ok) {
    return [T`result       OK  (the ${what}, computed by this viewer, equals the stored value)`];
  }
  return [T`computed     ${computed}  (${what})`, T`result       MISMATCH`];
}

/** "SHA-1 of all preceding bytes" or "SHA-256 of all preceding bytes". */
export function trailingHashWhat(hashLength: number): string {
  return T`${hashLength === 32 ? T`SHA-256` : T`SHA-1`} of all preceding bytes`;
}
