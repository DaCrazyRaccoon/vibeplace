/**
 * Flag ownership bitmap helpers.
 *
 * `flagsBitmap` is a base64 string of a byte-reversed big-endian bitmap:
 * flag id `i` sets bit `i % 8` of byte `bytes[len - 1 - floor(i / 8)]`.
 * Valid flag ids: 1..251 (0 = no flag equipped).
 *
 * Flag SVG assets live at /flags/{ISO2}.svg (public/flags).
 */

export const MIN_FLAG_ID = 1;
export const MAX_FLAG_ID = 251;

/** Decode a base64 flagsBitmap into the set of owned flag ids. */
export function decodeFlagsBitmap(flagsBitmap: string): number[] {
  if (!flagsBitmap) return [];
  let bytes: Uint8Array;
  try {
    const binary = atob(flagsBitmap);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } catch {
    return [];
  }
  const owned: number[] = [];
  const len = bytes.length;
  for (let id = MIN_FLAG_ID; id <= MAX_FLAG_ID; id++) {
    const byteIndex = Math.floor(id / 8);
    if (byteIndex >= len) break;
    if ((bytes[len - 1 - byteIndex] & (1 << (id % 8))) !== 0) owned.push(id);
  }
  return owned;
}

/** Encode owned flag ids into the base64 byte-reversed big-endian bitmap. */
export function encodeFlagsBitmap(flagIds: readonly number[]): string {
  const len = Math.ceil((MAX_FLAG_ID + 1) / 8);
  const bytes = new Uint8Array(len);
  for (const id of flagIds) {
    if (id < MIN_FLAG_ID || id > MAX_FLAG_ID) continue;
    bytes[len - 1 - Math.floor(id / 8)] |= 1 << (id % 8);
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Same answer as `decodeFlagsBitmap(flagsBitmap).includes(flagId)`, but it
 * reads the one byte of that flag (audit P-52m): the paint queue asks this on
 * every stroke segment.
 */
export function isFlagOwned(flagsBitmap: string, flagId: number): boolean {
  if (!flagsBitmap || !Number.isInteger(flagId) || flagId < MIN_FLAG_ID || flagId > MAX_FLAG_ID) return false;
  let binary: string;
  try {
    binary = atob(flagsBitmap);
  } catch {
    return false;
  }
  const byteIndex = Math.floor(flagId / 8);
  if (byteIndex >= binary.length) return false;
  return (binary.charCodeAt(binary.length - 1 - byteIndex) & (1 << (flagId % 8))) !== 0;
}
