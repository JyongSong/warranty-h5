import { beforeEach, describe, expect, it, vi } from "vitest";
import { decryptPii, encryptPii, hmacPii } from "@/lib/piiCrypto";
import {
  isOrderSourceEditableByAdmin,
  updateInstallationOrderSourceByAdmin,
} from "@/lib/installation/orders/source/admin-edit";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  findOrder: vi.fn(),
  updateOrder: vi.fn(),
  updateSource: vi.fn(),
  createStatusEvent: vi.fn(),
  findIssues: vi.fn(),
  updateIssue: vi.fn(),
  countIssues: vi.fn(),
}));

function createTx() {
  return {
    installationOrder: { findUnique: mocks.findOrder, update: mocks.updateOrder },
    installationOrderSource: { update: mocks.updateSource },
    installationOrderStatusEvent: { create: mocks.createStatusEvent },
    installationIssue: { findMany: mocks.findIssues, update: mocks.updateIssue, count: mocks.countIssues },
  };
}

vi.mock("@/lib/prisma", () => ({
  prisma: { $transaction: mocks.transaction },
}));

const NOW = new Date("2026-12-10T01:00:00.000Z");

function baseInput(overrides: Partial<Parameters<typeof updateInstallationOrderSourceByAdmin>[0]> = {}) {
  return {
    adminId: "admin-1",
    orderId: "order-1",
    customerName: "김미나",
    customerPhone: "010-1234-5678",
    address: "서울특별시 강남구 역삼로 306 102동 204호",
    reason: "고객 휴대폰 번호 확인",
    now: NOW,
    ...overrides,
  };
}

function storedOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: "order-1",
    status: "CUSTOMER_INPUT_SMS_REQUIRED",
    activeCustomerRequestId: null,
    source: {
      id: "source-1",
      customerNameEncrypted: encryptPii("김미나"),
      phoneEncrypted: encryptPii("02-567-2145"),
      addressEncrypted: encryptPii("서울특별시 강남구 역삼로 306 102동 204호"),
    },
    ...overrides,
  };
}

describe("isOrderSourceEditableByAdmin", () => {
  it("allows only before the customer input SMS is created", () => {
    expect(isOrderSourceEditableByAdmin({ status: "CUSTOMER_INPUT_SMS_REQUIRED", activeCustomerRequestId: null })).toBe(true);
    expect(isOrderSourceEditableByAdmin({ status: "CUSTOMER_INPUT_SMS_REQUIRED", activeCustomerRequestId: "r-1" })).toBe(false);
    expect(isOrderSourceEditableByAdmin({ status: "WAITING_CUSTOMER_INPUT", activeCustomerRequestId: "r-1" })).toBe(false);
    expect(isOrderSourceEditableByAdmin({ status: "WAITING_ADMIN_REVIEW", activeCustomerRequestId: "r-1" })).toBe(false);
  });
});

describe("updateInstallationOrderSourceByAdmin", () => {
  beforeEach(() => {
    process.env.PII_ENCRYPTION_KEY = "test-pii-key";
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.transaction.mockImplementation(async (callback) => callback(createTx()));
    mocks.findOrder.mockResolvedValue(storedOrder());
    mocks.findIssues.mockResolvedValue([]);
    mocks.countIssues.mockResolvedValue(0);
  });

  it("fixes the phone, closes the phone-format issue and clears hasOpenIssue", async () => {
    mocks.findIssues.mockResolvedValue([{ id: "issue-1", title: "고객 전화번호 형식 오류" }]);

    const result = await updateInstallationOrderSourceByAdmin(baseInput());

    expect(result).toEqual({ changedFields: ["customerPhone"], resolvedPhoneIssue: true, hasOpenIssue: false });
    const sourceData = mocks.updateSource.mock.calls[0][0].data;
    expect(decryptPii(sourceData.phoneEncrypted)).toBe("01012345678");
    expect(sourceData.phoneHash).toBe(hmacPii("01012345678"));
    expect(mocks.updateIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "issue-1" },
        data: expect.objectContaining({ status: "RESOLVED", resolvedByAdminId: "admin-1" }),
      }),
    );
    expect(mocks.updateOrder).toHaveBeenCalledWith({ where: { id: "order-1" }, data: { hasOpenIssue: false } });
    const events = mocks.createStatusEvent.mock.calls.map((call) => call[0].data);
    expect(events.map((event) => event.eventType)).toEqual(["ADMIN_EDITED_ORDER_SOURCE", "ISSUE_RESOLVED"]);
    // 이력에 개인정보 평문을 남기지 않는다.
    expect(JSON.stringify(events)).not.toContain("01012345678");
  });

  it("keeps hasOpenIssue when another issue is still open", async () => {
    mocks.findIssues.mockResolvedValue([{ id: "issue-1", title: "고객 전화번호 형식 오류" }]);
    mocks.countIssues.mockResolvedValue(1);

    const result = await updateInstallationOrderSourceByAdmin(baseInput());

    expect(result.hasOpenIssue).toBe(true);
    expect(mocks.updateOrder).not.toHaveBeenCalled();
  });

  it("refuses after the customer input SMS was created", async () => {
    mocks.findOrder.mockResolvedValue(
      storedOrder({ status: "WAITING_CUSTOMER_INPUT", activeCustomerRequestId: "request-1" }),
    );

    await expect(updateInstallationOrderSourceByAdmin(baseInput())).rejects.toThrow("ORDER_SOURCE_NOT_EDITABLE");
    expect(mocks.updateSource).not.toHaveBeenCalled();
  });

  it("rejects landline and safe numbers", async () => {
    await expect(
      updateInstallationOrderSourceByAdmin(baseInput({ customerPhone: "02-567-2145" })),
    ).rejects.toThrow(/CUSTOMER_PHONE_/);
    await expect(
      updateInstallationOrderSourceByAdmin(baseInput({ customerPhone: "0504-1234-5678" })),
    ).rejects.toThrow("CUSTOMER_PHONE_IS_SAFE_NUMBER");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("requires a reason and a real change", async () => {
    await expect(updateInstallationOrderSourceByAdmin(baseInput({ reason: " " }))).rejects.toThrow(
      "EDIT_REASON_REQUIRED",
    );
    mocks.findOrder.mockResolvedValue(
      storedOrder({
        source: {
          id: "source-1",
          customerNameEncrypted: encryptPii("김미나"),
          phoneEncrypted: encryptPii("010-1234-5678"),
          addressEncrypted: encryptPii("서울특별시 강남구 역삼로 306 102동 204호"),
        },
      }),
    );
    await expect(updateInstallationOrderSourceByAdmin(baseInput())).rejects.toThrow("NOTHING_CHANGED");
  });

  it("updates name and address without touching issues when the phone is unchanged", async () => {
    mocks.findOrder.mockResolvedValue(
      storedOrder({
        source: {
          id: "source-1",
          customerNameEncrypted: encryptPii("김미나"),
          phoneEncrypted: encryptPii("01012345678"),
          addressEncrypted: encryptPii("예전 주소"),
        },
      }),
    );

    const result = await updateInstallationOrderSourceByAdmin(baseInput({ customerName: "김민아" }));

    expect(result.changedFields).toEqual(["customerName", "address"]);
    expect(result.resolvedPhoneIssue).toBe(false);
    expect(mocks.updateOrder).not.toHaveBeenCalled();
  });
});
