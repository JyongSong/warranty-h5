import { requireBackofficeUserPage } from "@/lib/login/backofficeAuth";
import { canManageBackofficeSettings } from "@/lib/login/backofficeRoles";
import { getNextAdminManualOrderNumber } from "@/lib/installation/orders/source/admin-create";
import { prisma } from "@/lib/prisma";
import BackofficePageHeader from "../BackofficePageHeader";
import ManualOrderPanel, { type BackfillInstallerOption } from "./ManualOrderPanel";

export const dynamic = "force-dynamic";

export default async function InstallationOrderManualPage() {
  const user = await requireBackofficeUserPage("/backoffice/installation-order-manual", "edit");
  // 「이미 설치 완료된 건」은 정산 금액을 바로 만들므로 최고 관리자만 쓴다.
  const canBackfill = canManageBackofficeSettings(user.level);
  const [nextOrderNumber, installers] = await Promise.all([
    getNextAdminManualOrderNumber(),
    canBackfill ? listBackfillInstallers() : Promise.resolve([]),
  ]);

  return (
    <section>
      <div className="px-6 py-7 lg:px-8">
        <BackofficePageHeader title="주문 직접 입력" />
        <ManualOrderPanel
          initialOrderNumber={nextOrderNumber}
          backfillInstallers={canBackfill ? installers : null}
        />
      </div>
    </section>
  );
}

// 그만둔 기사의 예전 건도 정산할 수 있게 비활성 기사도 넣는다(뒤로 정렬).
async function listBackfillInstallers(): Promise<BackfillInstallerOption[]> {
  const rows = await prisma.installer.findMany({
    select: { id: true, name: true, phone: true, branch: true, active: true },
    orderBy: [{ active: "desc" }, { name: "asc" }],
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    phone: row.phone,
    branch: row.branch,
    active: row.active,
  }));
}
