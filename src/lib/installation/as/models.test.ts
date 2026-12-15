import { describe, expect, it } from "vitest";
import { detectAsModel } from "./models";

describe("detectAsModel", () => {
  it("picks the doorlock model from ERP item names", () => {
    expect(detectAsModel("스마트 도어락 K100 x1 / 용역 도어락 설치비(K100) x1")).toBe("K100");
    expect(detectAsModel("스마트 도어락 K100 다크실버(CJ온스타일) x1")).toBe("K100");
    expect(detectAsModel("스마트 도어락 L100 SE x1")).toBe("L100 SE");
    expect(detectAsModel("스마트 도어락 L100 x1 / 스마트 비디오 도어벨 G4 x1")).toBe("L100");
    expect(detectAsModel("스마트 도어락 U100 x1")).toBe("U100");
    expect(detectAsModel("스마트 비디오 도어벨 G4(DLIVE) x1")).toBe("비디오 도어벨 G4");
  });

  it("returns null when nothing matches", () => {
    expect(detectAsModel("용역 도어락 설치비 x1")).toBeNull();
    expect(detectAsModel(null)).toBeNull();
  });
});
