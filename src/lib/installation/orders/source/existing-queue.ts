import { prisma } from "@/lib/prisma";
import type { FetchedInstallationOrder } from "@/lib/installation/orders/source/fetch/model";

export type ExistingQueueOrder = {
  installationOrderId: string;
  status: string;
};

// 같은 주문이 다른 주문과 묶여(같은 전화번호) 이미 들어가 있으면 source_key 가
// 달라진다. 출고번호·주문번호가 겹치는 원천도 이미 들어간 것으로 본다.
// 수동 추가와 지난 납기일 재조회 동기화가 같은 기준을 쓴다.
export async function findExistingQueueOrders(order: FetchedInstallationOrder): Promise<ExistingQueueOrder[]> {
  const noGirls = splitNumbers(order.no_girl);
  const orderNumbers = splitNumbers(order.order_numbers);

  const sources = await prisma.installationOrderSource.findMany({
    where: {
      channel: "SELF",
      OR: [
        { sourceKey: order.source_key },
        ...noGirls.map((value) => ({ noGirl: { contains: value } })),
        ...orderNumbers.map((value) => ({ orderNumbers: { contains: value } })),
      ],
    },
    select: { order: { select: { id: true, status: true } } },
  });

  return sources.flatMap((source) =>
    source.order ? [{ installationOrderId: source.order.id, status: source.order.status }] : [],
  );
}

function splitNumbers(value: string | null | undefined) {
  return (value ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);
}
