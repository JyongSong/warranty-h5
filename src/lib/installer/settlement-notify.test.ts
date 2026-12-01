import { beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
const sms = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  prisma: { installer: { findUnique: async () => ({ phone: "010-1234-5678" }) } },
}));
vi.mock("@/lib/installer/devices", () => ({ sendAssignmentPushToInstaller: (...a: unknown[]) => push(...a) }));
vi.mock("@/lib/sms", () => ({ sendSmsWithResult: (...a: unknown[]) => sms(...a) }));

const { notifyInstallerSettlement } = await import("./settlement-notify");
const msg = { title: "2026년 11월 정산서가 도착했습니다", body: "이력·정산 탭에서 확인해 주세요." };

describe("notifyInstallerSettlement", () => {
  beforeEach(() => {
    push.mockReset();
    sms.mockReset();
  });

  it("uses push only when a device received it", async () => {
    push.mockResolvedValue(1);
    expect(await notifyInstallerSettlement("i1", msg)).toEqual({ channel: "PUSH" });
    expect(sms).not.toHaveBeenCalled();
  });

  it("falls back to SMS with the web link when there is no app", async () => {
    push.mockResolvedValue(0);
    sms.mockResolvedValue({ ok: true });
    expect(await notifyInstallerSettlement("i1", msg)).toEqual({ channel: "SMS" });
    const [to, text] = sms.mock.calls[0];
    expect(to).toBe("010-1234-5678");
    expect(text).toContain(msg.title);
    expect(text).toContain("https://www.aqaralife-service.kr/installer");
  });

  it("falls back to SMS when push throws, and reports NONE when SMS fails too", async () => {
    push.mockRejectedValue(new Error("fcm down"));
    sms.mockResolvedValue({ ok: false, error: "SEND_FAILED" });
    expect(await notifyInstallerSettlement("i1", msg)).toEqual({ channel: "NONE" });
  });
});
