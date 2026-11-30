import { fetchDispatchRows } from "@/lib/dispatch";
import { findExistingQueueOrders } from "@/lib/installation/orders/source/existing-queue";
import type { FetchedInstallationOrder } from "@/lib/installation/orders/source/fetch/model";
import {
  getTodayKstOrderDate,
  mapErpRowsToFetchedInstallationOrders,
} from "@/lib/installation/orders/source/fetch/service";
import { saveFetchedInstallationOrderSources } from "@/lib/installation/orders/source/persistence";

// 납기일 당일에 전량 출고가 안 됐다가 다음 날 이후 출고된 주문은 당일 조회에
// 걸리지 않는다. 지난 며칠의 납기일도 다시 조회해 빠진 주문만 채운다.
export const SYNC_LOOKBACK_DAYS = 6;

export type SyncInstallationOrdersFromErpResult = {
  fetchedCount: number;
  savedCount: number;
  lookbackFetchedCount: number;
  lookbackSavedCount: number;
  // 지난 납기일 조회에서 출고번호·주문번호가 이미 큐에 있어 건너뛴 행
  lookbackSkippedCount: number;
};

export async function syncInstallationOrdersFromErp(): Promise<SyncInstallationOrdersFromErpResult> {
  const today = getTodayKstOrderDate();

  // 당일분: 기존과 같다. 30분마다 다시 가져와도 source_key 가 같으면 건너뛴다.
  const rows = await fetchDispatchRows(today, today);
  const orders = mapErpRowsToFetchedInstallationOrders(rows);
  const saved = await saveFetchedInstallationOrderSources(orders);

  // 지난 납기일분: 같은 전화번호로 묶이는 범위가 달라 source_key 가 바뀔 수 있으므로
  // 출고번호·주문번호가 하나라도 큐에 있는 행은 넣지 않는다(중복 업무 방지).
  const lookbackRows = await fetchDispatchRows(shiftOrderDate(today, -SYNC_LOOKBACK_DAYS), shiftOrderDate(today, -1));
  const lookbackOrders = mapErpRowsToFetchedInstallationOrders(lookbackRows);
  const missingOrders: FetchedInstallationOrder[] = [];
  let skipped = 0;

  for (const order of lookbackOrders) {
    const existing = await findExistingQueueOrders(order);
    if (existing.length === 0) {
      missingOrders.push(order);
      continue;
    }
    skipped += 1;
  }

  const lookbackSaved =
    missingOrders.length > 0 ? await saveFetchedInstallationOrderSources(missingOrders) : { count: 0 };
  if (lookbackSaved.count > 0) {
    console.info(
      "[installation/sync-orders] lookback added",
      missingOrders.map((order) => order.source_key),
    );
  }

  return {
    fetchedCount: orders.length,
    savedCount: saved.count,
    lookbackFetchedCount: lookbackOrders.length,
    lookbackSavedCount: lookbackSaved.count,
    lookbackSkippedCount: skipped,
  };
}

// YYYYMMDD 날짜 문자열을 days 만큼 옮긴다.
export function shiftOrderDate(yyyymmdd: string, days: number) {
  const date = new Date(
    Date.UTC(Number(yyyymmdd.slice(0, 4)), Number(yyyymmdd.slice(4, 6)) - 1, Number(yyyymmdd.slice(6, 8))),
  );
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}
