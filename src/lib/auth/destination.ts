/** Accept only known application paths and bounded archive filters. */
export function loginDestination(value: unknown, fallback = "/pendant"): string {
  if (typeof value !== "string" || value.length > 2048 || !value.startsWith("/") || value.startsWith("//") || /[\\\r\n]/.test(value)) return fallback;
  const url = new URL(value, "https://app.example");
  if (!["/", "/pendant", "/pendant/search"].includes(url.pathname)) return fallback;
  const params = new URLSearchParams();
  if (url.pathname.startsWith("/pendant")) {
    for (const key of ["q", "from", "to"]) {
      const entry = url.searchParams.get(key);
      if (entry && entry.length <= 512) params.set(key, entry);
    }
  }
  return url.pathname + (params.size ? "?" + params : "");
}
