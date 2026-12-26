/**
 * A 64 × 64 blue noise mask (void and cluster, Ulichney 1993): every rank from
 * 0 to 4095 once, spread so that at any level the lit pixels sit evenly, with
 * no pattern the eye can catch. It tiles. Built on first use, always the same.
 */
export const BLUE_SIZE = 64;
const COUNT = BLUE_SIZE * BLUE_SIZE;
const REACH = 6;
const SIGMA = 1.5;

let mask: Uint16Array | null = null;

export function blueNoise(): Uint16Array {
  if (mask) return mask;
  const energy = new Float64Array(COUNT);
  const on = new Uint8Array(COUNT);
  const add = (p: number, sign: number) => {
    const x = p % BLUE_SIZE;
    const y = (p / BLUE_SIZE) | 0;
    for (let dy = -REACH; dy <= REACH; dy++) {
      for (let dx = -REACH; dx <= REACH; dx++) {
        const at = ((y + dy + BLUE_SIZE) % BLUE_SIZE) * BLUE_SIZE + ((x + dx + BLUE_SIZE) % BLUE_SIZE);
        energy[at]! += sign * Math.exp(-(dx * dx + dy * dy) / (2 * SIGMA * SIGMA));
      }
    }
  };
  /** The lit pixel with the most lit neighbours, or the dark one with the fewest. */
  const pick = (lit: 0 | 1) => {
    let best = -1;
    for (let p = 0; p < COUNT; p++) {
      if (on[p] !== lit) continue;
      if (best < 0 || (lit ? energy[p]! > energy[best]! : energy[p]! < energy[best]!)) best = p;
    }
    return best;
  };
  const set = (p: number, lit: 0 | 1) => {
    on[p] = lit;
    add(p, lit ? 1 : -1);
  };

  let seed = 1;
  let lit = 0;
  while (lit < COUNT / 10) {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    const p = (seed >>> 8) % COUNT;
    if (on[p]) continue;
    set(p, 1);
    lit++;
  }
  // Move the most crowded pixel into the largest gap until it is its own gap.
  for (let i = 0; i < COUNT; i++) {
    const from = pick(1);
    set(from, 0);
    const to = pick(0);
    set(to, 1);
    if (to === from) break;
  }

  const out = new Uint16Array(COUNT);
  const startOn = on.slice();
  const startEnergy = energy.slice();
  for (let rank = lit - 1; rank >= 0; rank--) {
    const p = pick(1);
    set(p, 0);
    out[p] = rank;
  }
  on.set(startOn);
  energy.set(startEnergy);
  for (let rank = lit; rank < COUNT; rank++) {
    const p = pick(0);
    set(p, 1);
    out[p] = rank;
  }
  mask = out;
  return out;
}
