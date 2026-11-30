import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchDispatchRows, type DispatchRow } from "@/lib/dispatch";
import { findExistingQueueOrders } from "@/lib/installation/orders/source/existing-queue";
import { saveFetchedInstallationOrderSources } from "@/lib/installation/orders/source/persistence";
import { shiftOrderDate, syncInstallationOrdersFromErp } from "@/lib/installation/orders/source/sync";

vi.mock("@/lib/dispatch", () => ({
  fetchDispatchRows: vi.fn(),
}));

vi.mock("@/lib/installation/orders/source/persistence", () => ({
  saveFetchedInstallationOrderSources: vi.fn(),
}));

vi.mock("@/lib/installation/orders/source/existing-queue", () => ({
  findExistingQueueOrders: vi.fn(),
}));

const fetchDispatchRowsMock = vi.mocked(fetchDispatchRows);
const saveFetchedInstallationOrderSourcesMock = vi.mocked(saveFetchedInstallationOrderSources);
const findExistingQueueOrdersMock = vi.mocked(findExistingQueueOrders);

const todayRow: DispatchRow = {
  customer_name: "강성욱",
  phone: "010-5214-0131",
  address: "서울특별시 강서구 방화대로34길 113 101동 1308호",
  due_date: "20260623",
  order_numbers: "2026062274081761",
  no_girl: "ISU20260602618",
  memo: "[잇섭PICK_앱 설치] 스마트 도어락 L100 x1",
};

const lateShippedRow: DispatchRow = {
  customer_name: "홍길동",
  phone: "010-1111-2222",
  address: "서울 강남구 테헤란로 1",
  due_date: "20260620",
  order_numbers: "20260620-0000053",
  no_girl: "ISU20260602257",
  memo: "용역 출장비 x1",
};

const mergedWithQueuedRow: DispatchRow = {
  customer_name: "김철수",
  phone: "010-3333-4444",
  address: "서울 마포구 1",
  due_date: "20260618",
  order_numbers: "20260618-0000017",
  no_girl: "IRZ20260600091, ISU20260600990",
  memo: "용역 출장비 x1 / 용역 출장비 x1",
};

describe("syncInstallationOrdersFromErp", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-23T03:00:00.000Z"));
    fetchDispatchRowsMock.mockReset();
    saveFetchedInstallationOrderSourcesMock.mockReset();
    findExistingQueueOrdersMock.mockReset();
    findExistingQueueOrdersMock.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores today's dispatch ERP rows (KST) without the overlap check", async () => {
    fetchDispatchRowsMock.mockResolvedValueOnce([todayRow]).mockResolvedValueOnce([]);
    saveFetchedInstallationOrderSourcesMock.mockResolvedValue({ count: 1 });

    await expect(syncInstallationOrdersFromErp()).resolves.toEqual({
      fetchedCount: 1,
      savedCount: 1,
      lookbackFetchedCount: 0,
      lookbackSavedCount: 0,
      lookbackSkippedCount: 0,
    });
    expect(fetchDispatchRowsMock).toHaveBeenNthCalledWith(1, "20260623", "20260623");
    expect(saveFetchedInstallationOrderSourcesMock).toHaveBeenCalledTimes(1);
    expect(saveFetchedInstallationOrderSourcesMock).toHaveBeenCalledWith([
      { ...todayRow, source_key: "ISU20260602618" },
    ]);
    expect(findExistingQueueOrdersMock).not.toHaveBeenCalled();
  });

  it("re-reads the past 6 due dates and adds only orders with no overlap in the queue", async () => {
    fetchDispatchRowsMock.mockResolvedValueOnce([]).mockResolvedValueOnce([lateShippedRow, mergedWithQueuedRow]);
    findExistingQueueOrdersMock.mockImplementation(async (order) =>
      order.source_key === "IRZ20260600091,ISU20260600990"
        ? [{ installationOrderId: "order-1", status: "COMPLETED" }]
        : [],
    );
    saveFetchedInstallationOrderSourcesMock.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });

    await expect(syncInstallationOrdersFromErp()).resolves.toEqual({
      fetchedCount: 0,
      savedCount: 0,
      lookbackFetchedCount: 2,
      lookbackSavedCount: 1,
      lookbackSkippedCount: 1,
    });
    expect(fetchDispatchRowsMock).toHaveBeenNthCalledWith(2, "20260617", "20260622");
    expect(saveFetchedInstallationOrderSourcesMock).toHaveBeenLastCalledWith([
      { ...lateShippedRow, source_key: "ISU20260602257" },
    ]);
  });

  it("does not save when every past-due row is already in the queue", async () => {
    fetchDispatchRowsMock.mockResolvedValueOnce([]).mockResolvedValueOnce([mergedWithQueuedRow]);
    findExistingQueueOrdersMock.mockResolvedValue([{ installationOrderId: "order-1", status: "CANCELLED" }]);
    saveFetchedInstallationOrderSourcesMock.mockResolvedValue({ count: 0 });

    const result = await syncInstallationOrdersFromErp();

    expect(result.lookbackSkippedCount).toBe(1);
    expect(saveFetchedInstallationOrderSourcesMock).toHaveBeenCalledTimes(1);
  });
});

describe("shiftOrderDate", () => {
  it("moves across month and year boundaries", () => {
    expect(shiftOrderDate("20261201", -1)).toBe("20261130");
    expect(shiftOrderDate("20270103", -6)).toBe("20261228");
    expect(shiftOrderDate("20261130", -6)).toBe("20261124");
  });
});
