// Small music-theory helpers used by the setlist validator.

const PITCH: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export interface ParsedKey {
  root: number; // pitch class 0-11
  minor: boolean;
}

export function parseKey(key: string): ParsedKey | undefined {
  const m = key.trim().match(/^([A-Ga-g])([#b]?)(m|min|minor)?$/);
  if (!m) return undefined;
  let root = PITCH[m[1].toUpperCase()];
  if (m[2] === "#") root += 1;
  if (m[2] === "b") root -= 1;
  return { root: (root + 12) % 12, minor: Boolean(m[3]) };
}

/** Position on the circle of fifths, using the relative major for minor keys. */
function fifthsIndex(k: ParsedKey): number {
  const major = k.minor ? (k.root + 3) % 12 : k.root;
  return (major * 7) % 12;
}

export type KeyRelation = "same" | "relative" | "neighbor" | "parallel" | "jump" | "unknown";

export function keyRelation(a: string, b: string): { relation: KeyRelation; distance: number } {
  const ka = parseKey(a);
  const kb = parseKey(b);
  if (!ka || !kb) return { relation: "unknown", distance: 0 };
  if (ka.root === kb.root && ka.minor === kb.minor) return { relation: "same", distance: 0 };
  const diff = Math.abs(fifthsIndex(ka) - fifthsIndex(kb));
  const distance = Math.min(diff, 12 - diff);
  if (distance === 0) return { relation: "relative", distance };
  if (ka.root === kb.root) return { relation: "parallel", distance };
  return { relation: distance <= 2 ? "neighbor" : "jump", distance };
}

/** Jam bands live on smooth key flow; a jump of 3+ steps on the circle is jarring. */
export function isSmoothTransition(a: string, b: string): boolean {
  const { relation } = keyRelation(a, b);
  return relation !== "jump";
}
