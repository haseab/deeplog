export function pageSize(value: string | null, fallback = 50, max = 100) {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value)) throw new Error("Invalid page size");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error("Invalid page size");
  return n;
}
export function dateBound(value: string | null) {
  if (value === null) return null;
  if (value.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error("Dates must be ISO timestamps");
  }
  return value;
}
export type ArchiveCursor = { time: string; id: string; ordinal?: number };
export function decodeCursor(value: string | null): ArchiveCursor | null {
  if (!value) return null;
  if (value.length > 4000) throw new Error("Invalid cursor");
  const j = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  if (typeof j.id !== "string" || !j.id || j.id.length > 2048 || !dateBound(j.time) ||
      (j.ordinal !== undefined && (!Number.isSafeInteger(j.ordinal) || j.ordinal < 0))) {
    throw new Error("Invalid cursor");
  }
  return { time: j.time, id: j.id, ...(j.ordinal === undefined ? {} : { ordinal: j.ordinal }) };
}
export function encodeCursor(value: ArchiveCursor) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}
