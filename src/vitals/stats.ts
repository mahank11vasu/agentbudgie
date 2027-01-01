// Plain statistics, no libraries: quantiles and a seeded resampling of slices.

/** The q-quantile (0..1) of numbers, by linear interpolation. NaN for an empty list. */
export function quantile(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** A small seeded random number generator (mulberry32), so the same history gives the same answer. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Pooled rates (sum of numerators over sum of denominators) of `draws` random samples of `size` parts,
 * drawn with replacement. Samples whose denominators add up to zero are skipped.
 */
export function resampledRates(parts: Array<[num: number, den: number]>, size: number, draws: number, seed: number): number[] {
  const rnd = seeded(seed);
  const out: number[] = [];
  if (!parts.length || size <= 0) return out;
  for (let d = 0; d < draws; d++) {
    let num = 0, den = 0;
    for (let i = 0; i < size; i++) {
      const [n, m] = parts[Math.floor(rnd() * parts.length)];
      num += n; den += m;
    }
    if (den > 0) out.push(num / den);
  }
  return out;
}
