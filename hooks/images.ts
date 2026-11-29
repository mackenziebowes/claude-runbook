// Images inside a tool's result, found by walking it (not by stringifying every result), each with a fingerprint of
// its data so the same screenshot twice doesn't re-arm the critic. Pure.

/** FNV-1a over a string: cheap, stable, enough to tell two screenshots apart. */
export function fnv(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return `fnv:${h.toString(16)}:${s.length}`
}

/** Fingerprints of every image block ({type: 'image'} with base64 data, directly or under `source`), depth 6. */
export function imagesIn(v: unknown, depth = 0): string[] {
  if (depth > 6 || v === null || typeof v !== 'object') return []
  if (Array.isArray(v)) return v.flatMap(x => imagesIn(x, depth + 1))
  const o = v as Record<string, unknown>
  if (o.type === 'image') {
    const src = (o.source ?? o) as Record<string, unknown>
    const data = typeof src.data === 'string' ? src.data : typeof o.data === 'string' ? o.data : ''
    return [data ? fnv(data) : 'image:no-data']
  }
  return Object.values(o).flatMap(x => imagesIn(x, depth + 1))
}
