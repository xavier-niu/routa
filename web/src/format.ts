export function bytes(n: number): string {
  if (n >= 2 ** 40) return `${(n / 2 ** 40).toFixed(1)} TB`;
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(1)} GB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1 << 10)
    return `${(n / (1 << 10)).toFixed(n >= 10 << 10 ? 0 : 1)} KB`;
  return `${Math.round(n)} B`;
}

export function speed(bps: number): string {
  return `${bytes(bps)}/s`;
}
