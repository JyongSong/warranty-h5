import { describe, expect, it } from "vitest";
import { formatAsMaterials, normalizeAsMaterials } from "./materials";

describe("normalizeAsMaterials", () => {
  it("drops empty rows, merges duplicates and keeps table order", () => {
    expect(
      normalizeAsMaterials([
        { code: "K100_MORTISE", qty: 1 },
        { code: "", qty: 1 },
        { code: "L100_OUTER", qty: 2 },
        { code: "K100_MORTISE", qty: 1 },
      ]),
    ).toEqual([
      { code: "L100_OUTER", qty: 2 },
      { code: "K100_MORTISE", qty: 2 },
    ]);
  });

  it("treats nothing as no materials", () => {
    expect(normalizeAsMaterials(undefined)).toEqual([]);
    expect(normalizeAsMaterials([])).toEqual([]);
  });

  it("rejects bad quantities", () => {
    expect(normalizeAsMaterials([{ code: "L100_INNER", qty: 1.5 }])).toBeNull();
    expect(normalizeAsMaterials([{ code: "L100_INNER", qty: 100 }])).toBeNull();
    expect(normalizeAsMaterials("x")).toBeNull();
  });
});

describe("formatAsMaterials", () => {
  it("formats labels with quantities", () => {
    expect(formatAsMaterials([{ code: "L100_OUTER", qty: 1 }, { code: "K100_INNER", qty: 2 }])).toBe(
      "L100 외측 ×1, K100 내측 ×2",
    );
    expect(formatAsMaterials([])).toBeNull();
  });
});
