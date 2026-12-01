/** Bare numbers are minutes, consistently in the add and edit forms. */
export function parseHumanDuration(value: string): number | null {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  let seconds: number;
  if (/^\d+(?:\.\d+)?$/.test(text)) seconds = Number(text) * 60;
  else if (/^\d+:[0-5]\d(?::[0-5]\d)?$/.test(text)) {
    const parts = text.split(":").map(Number);
    seconds = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 3600 + parts[1] * 60;
  } else {
    const pattern = /(\d+(?:\.\d+)?)\s*(h|m|s)/g;
    let total = 0, end = 0, rank = 4;
    for (const match of text.matchAll(pattern)) {
      if (text.slice(end, match.index).trim()) return null;
      const nextRank = { h: 3, m: 2, s: 1 }[match[2] as "h" | "m" | "s"];
      if (nextRank >= rank) return null;
      rank = nextRank;
      total += Number(match[1]) * ({ h: 3600, m: 60, s: 1 }[match[2] as "h" | "m" | "s"]);
      end = match.index! + match[0].length;
    }
    if (!end || text.slice(end).trim()) return null;
    seconds = total;
  }
  return Number.isFinite(seconds) && seconds >= 0 && Number.isSafeInteger(Math.round(seconds)) ? Math.round(seconds) : null;
}

export function humanDuration(seconds: number): string {
  const n = Math.max(0, Math.floor(seconds));
  return [Math.floor(n / 3600) ? `${Math.floor(n / 3600)}h` : "", Math.floor(n / 60) % 60 ? `${Math.floor(n / 60) % 60}m` : "", n % 60 ? `${n % 60}s` : ""].filter(Boolean).join(" ") || "0m";
}
