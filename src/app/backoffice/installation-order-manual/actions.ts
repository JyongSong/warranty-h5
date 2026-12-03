"use server";

import { revalidatePath } from "next/cache";
import { getCurrentBackofficeUser } from "@/lib/login/backofficeAuth";
import {
  BACKOFFICE_READ_ONLY_ERROR,
  canEditBackoffice,
  canManageBackofficeSettings,
} from "@/lib/login/backofficeRoles";
import {
  AdminManualOrderError,
  createAdminManualOrder,
  getNextAdminManualOrderNumber,
  type CreateAdminManualOrderInput,
} from "@/lib/installation/orders/source/admin-create";

export type CreateManualOrderActionResult =
  | {
      ok: true;
      installationOrderId: string;
      orderNumber: string;
      nextOrderNumber: string;
      /** 이미 설치 완료된 건으로 접수했을 때 확정된 정산 금액 */
      settlementTotal: number | null;
    }
  | { ok: false; error: string };

export async function createManualOrderAction(
  input: Omit<CreateAdminManualOrderInput, "adminId" | "now">,
): Promise<CreateManualOrderActionResult> {
  let adminId: string;
  try {
    const admin = await getCurrentBackofficeUser();
    if (!admin) return { ok: false, error: "UNAUTHORIZED" };
    if (!canEditBackoffice(admin.level)) return { ok: false, error: BACKOFFICE_READ_ONLY_ERROR };
    // 이미 설치 완료된 건은 정산 금액을 바로 만들므로 최고 관리자만 쓴다.
    if (input.backfill && !canManageBackofficeSettings(admin.level)) return { ok: false, error: "FORBIDDEN" };
    adminId = admin.id;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "AUTH_ERROR" };
  }

  try {
    const result = await createAdminManualOrder({ ...input, adminId });
    revalidatePath("/backoffice/installations");
    if (input.backfill) revalidatePath("/backoffice/installers-settlement");
    // 다음 접수용 번호를 바로 돌려줘 폼을 새로 채운다. 실패해도 접수 결과에는 영향 없다.
    const nextOrderNumber = await getNextAdminManualOrderNumber().catch(() => "");
    return {
      ok: true,
      installationOrderId: result.installationOrderId,
      orderNumber: result.orderNumber,
      nextOrderNumber,
      settlementTotal: result.settlementTotal,
    };
  } catch (error) {
    if (error instanceof AdminManualOrderError) return { ok: false, error: error.message };
    console.error("[installation-order-manual/actions]", error);
    return { ok: false, error: "MANUAL_ORDER_CREATE_FAILED" };
  }
}
