import { describe, expect, it } from "vitest";
import { initialArchiveQuery } from "./link-range";
describe("recording links", () => {
  it("preserves literal searches including punctuation", () => {
    expect(initialArchiveQuery("a (literal) string")).toEqual({ query: "a (literal) string", from: "", to: "" });
  });
  it("uses explicit ISO ranges without interpreting the search", () => {
    expect(initialArchiveQuery("example", "2026-01-01T01:00:00Z", "2026-01-01T02:00:00Z")).toEqual({
      query: "example", from: "2026-01-01T01:00:00Z", to: "2026-01-01T02:00:00Z" });
  });
  it("opens legacy time links as a recording interval", () => {
    const value = initialArchiveQuery("2026-01-01 from 1:00 PM to 2:00 PM");
    expect(value.query).toBe(""); expect(Date.parse(value.to)-Date.parse(value.from)).toBe(3600000);
  });
});
