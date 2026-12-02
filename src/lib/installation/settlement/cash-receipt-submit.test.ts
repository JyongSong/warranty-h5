import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
const update = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: { settlementStatement: { findUnique: (...a: unknown[]) => findUnique(...a), update: (...a: unknown[]) => update(...a) } } }));
vi.mock("@/lib/installer/settlement-notify", () => ({ notifyInstallerSettlement: async () => ({ channel: "NONE" }) }));
vi.mock("@/lib/installer/storage", () => ({
  findMissingPhotos: async () => [],
  getCompletionPhotoSignedUrls: async () => [],
  statementEvidencePrefix: (id: string) => `statements/${id}/`,
}));
vi.mock("@/lib/backoffice/system-settings", () => ({ SYSTEM_SETTING_KEYS: {}, getSystemSettingValue: async () => null, isSystemSettingEnabled: async () => false, isPreviewSettlementOverride: () => false }));

const { submitCashReceipt } = await import("./statements");

const row = (taxDocType: string | null, infoType: string | null, evidenceStatus = "PENDING") => ({
  id: "st1", installerId: "i1", baseAmount: 125000, paidAt: null, evidenceStatus, taxDocType,
  installer: { settlementInfo: { taxDocType: infoType } },
});
const input = { installerId: "i1", statementId: "st1", receiptNo: "147365243", receiptDate: "2026-12-01", photoPaths: [] };

describe("submitCashReceipt (영수증 먼저 제출)", () => {
  beforeEach(() => {
    findUnique.mockReset();
    update.mockReset();
  });

  it("accepts a fresh statement whose type is not fixed yet, and fixes it to CASH_RECEIPT", async () => {
    findUnique.mockResolvedValue(row(null, "CASH_RECEIPT"));
    await submitCashReceipt(input);
    const data = update.mock.calls[0][0].data;
    expect(data).toMatchObject({ taxDocType: "CASH_RECEIPT", vatAmount: 0, payAmount: 125000, evidenceStatus: "SUBMITTED", cashReceiptNo: "147365243" });
  });

  it("accepts a rejected paper-invoice statement after HQ switched the installer to cash receipts", async () => {
    findUnique.mockResolvedValue(row("PAPER_TAX_INVOICE", "CASH_RECEIPT", "REJECTED"));
    await submitCashReceipt(input);
    const data = update.mock.calls[0][0].data;
    expect(data).toMatchObject({ taxDocType: "CASH_RECEIPT", vatAmount: 0, payAmount: 125000, invoiceIssueDate: null });
  });

  it("does not touch a statement that is already submitted", async () => {
    findUnique.mockResolvedValue(row("PAPER_TAX_INVOICE", "CASH_RECEIPT", "SUBMITTED"));
    await expect(submitCashReceipt(input)).rejects.toThrow();
    expect(update).not.toHaveBeenCalled();
  });

  it("rejects when the installer's type is a tax invoice", async () => {
    findUnique.mockResolvedValue(row(null, "PAPER_TAX_INVOICE"));
    await expect(submitCashReceipt(input)).rejects.toThrow("FLOW_MISMATCH");
  });
});
