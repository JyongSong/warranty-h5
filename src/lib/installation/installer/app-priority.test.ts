import { describe, expect, it, vi } from "vitest";
import { normalizePhoneList, preferAppInstallers } from "@/lib/installation/installer/app-priority";
import { listDispatchCandidateInstallers } from "@/lib/installation/installer/source";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const c = (id: string, hasApp: boolean | undefined, matchTier: "EXACT_DISTRICT" | "REGION_ONLY" = "EXACT_DISTRICT") => ({
  id,
  hasApp,
  matchTier,
});

describe("preferAppInstallers", () => {
  it("puts app installers first and keeps the original order inside each group", () => {
    const result = preferAppInstallers([c("a", false), c("b", true), c("c", false), c("d", true)], "DISTANCE");
    expect(result.map((row) => row.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("falls back to installers without the app only when no app installer is eligible", () => {
    const result = preferAppInstallers([c("a", false), c("b", false)], "DISTANCE");
    expect(result.map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("treats unknown app status like the app (no reordering)", () => {
    const result = preferAppInstallers([c("a", undefined), c("b", true)], "DISTANCE");
    expect(result.map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("in region mode only reorders inside the district match group", () => {
    const result = preferAppInstallers(
      [c("exact-no-app", false), c("exact-app", true), c("region-app", true, "REGION_ONLY"), c("region-no-app", false, "REGION_ONLY")],
      "REGION",
    );
    expect(result.map((row) => row.id)).toEqual(["exact-app", "exact-no-app", "region-app", "region-no-app"]);
  });

  it("in distance mode an app installer outranks a district match without the app", () => {
    const result = preferAppInstallers([c("exact-no-app", false), c("region-app", true, "REGION_ONLY")], "DISTANCE");
    expect(result.map((row) => row.id)).toEqual(["region-app", "exact-no-app"]);
  });
});

describe("normalizePhoneList", () => {
  it("keeps digits and splits on comma, semicolon and newline", () => {
    expect([...normalizePhoneList("010-1111-2222, 01033334444;\n")]).toEqual(["01011112222", "01033334444"]);
    expect(normalizePhoneList(null).size).toBe(0);
  });
});

describe("listDispatchCandidateInstallers app status", () => {
  it("marks installers with a registered device or an exempt phone as app installers", async () => {
    const row = (id: string, phone: string, devices: Array<{ id: string }>) => ({
      id,
      name: id,
      phone,
      branch: null,
      region: "서울",
      coverage: "",
      serviceAreas: ["서울 강남구"],
      capabilities: ["DOORLOCK"],
      aqaraAppCapability: "NONE",
      monthlyDispatchCount: 0,
      active: true,
      devices,
    });
    const findUnique = vi.fn().mockResolvedValue({ value: "010-9999-0000" });
    const result = await listDispatchCandidateInstallers({}, {
      installer: {
        findMany: vi.fn().mockResolvedValue([
          row("with-device", "010-1111-1111", [{ id: "d1" }]),
          row("iphone", "01099990000", []),
          row("no-app", "010-2222-2222", []),
        ]),
      },
      installationInstallerAssignmentAttempt: { findMany: vi.fn().mockResolvedValue([]) },
      backofficeSetting: { findUnique },
    });
    expect(findUnique).toHaveBeenCalledWith({
      where: { key: "installation.dispatcher.appFirstExemptPhones" },
      select: { value: true },
    });
    expect(Object.fromEntries(result.map((installer) => [installer.businessNumber, installer.hasApp]))).toEqual({
      "with-device": true,
      iphone: true,
      "no-app": false,
    });
  });
});
