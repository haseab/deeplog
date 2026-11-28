import { describe, expect, it } from "vitest";
import { dateBound, decodeCursor, encodeCursor, pageSize } from "./parameters";

describe("archive query boundaries", () => {
  it("round-trips a deterministic page cursor", () => {
    const c = { time: "2026-01-01T00:00:00Z", id: "record-example", ordinal: 42 };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
  });
  it("rejects malformed and oversized cursors", () => {
    for (const v of ["bad", "x".repeat(5000), encodeCursor({ time: "invalid", id: "x" })]) {
      expect(() => decodeCursor(v)).toThrow();
    }
  });
  it("rejects unbounded page sizes and invalid dates", () => {
    for (const v of ["0", "101", "NaN", "1.5"]) expect(() => pageSize(v)).toThrow();
    expect(() => dateBound("not-a-date")).toThrow();
    expect(pageSize(null)).toBe(50);
  });
});
