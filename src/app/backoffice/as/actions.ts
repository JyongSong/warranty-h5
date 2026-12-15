"use server";

import { getCurrentBackofficeUser } from "@/lib/login/backofficeAuth";
import { BACKOFFICE_READ_ONLY_ERROR, canEditBackoffice } from "@/lib/login/backofficeRoles";
import {
  AsOrderError,
  approveAsCompletion,
  assignAsOrderInstaller,
  assignAsOrderToAgent,
  cancelAsOrder,
  createAsOrder,
  findOriginalInstallsForAs,
  recommendInstallersForAs,
  rejectAsCompletion,
  type AsInstallerRecommendation,
  type AsOriginalInstallRecord,
} from "@/lib/installation/as/service";
import { lookupErpOrderForAs, type AsErpOrderInfo } from "@/lib/installation/as/erp-lookup";

async function requireAsAdmin(): Promise<{ ok: true; admin: { id: string } } | { ok: false; error: string }> {
  try {
    const admin = await getCurrentBackofficeUser();
    if (!admin) return { ok: false, error: "UNAUTHORIZED" };
    if (!canEditBackoffice(admin.level)) return { ok: false, error: BACKOFFICE_READ_ONLY_ERROR };
    return { ok: true, admin: { id: admin.id } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "AUTH_ERROR" };
  }
}

export type CreateAsOrderInput = {
  customerName?: string | null;
  customerPhone?: string | null;
  address?: string | null;
  symptomCode: string;
  symptomDetail?: string | null;
  orderNo?: string | null;
  originalInstallationOrderId?: string | null;
  memo?: string | null;
  warrantyType: string;
  modelName: string;
  shipDate?: string | null;
  installDate?: string | null;
  assignInstallerId?: string | null;
  assignToAgent?: boolean;
};

export async function createAsOrderAction(
  input: CreateAsOrderInput,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const auth = await requireAsAdmin();
  if (!auth.ok) return auth;
  if (!input.symptomCode) return { ok: false, error: "SYMPTOM_CODE_REQUIRED" };

  try {
    const created = await createAsOrder({ adminId: auth.admin.id, ...input });
    return { ok: true, id: created.id };
  } catch (error) {
    if (error instanceof AsOrderError) return { ok: false, error: error.message };
    console.error("[as/create]", error);
    return { ok: false, error: "AS_CREATE_FAILED" };
  }
}

export async function lookupOriginalInstallerAction(input: {
  orderNo?: string;
  phone?: string;
  customerName?: string;
  address?: string;
}): Promise<{ ok: true; records: AsOriginalInstallRecord[] } | { ok: false; error: string }> {
  const auth = await requireAsAdmin();
  if (!auth.ok) return auth;
  try {
    const records = await findOriginalInstallsForAs(input);
    return { ok: true, records };
  } catch (error) {
    console.error("[as/lookup-installer]", error);
    return { ok: false, error: "LOOKUP_FAILED" };
  }
}

export type AsOrderNoLookupResult = {
  /** ERP 에서 찾은 주문. 못 찾으면 null */
  erp: AsErpOrderInfo | null;
  /** ERP 조회 자체가 실패했는지 (연결 오류 등). 「찾지 못함」과 구분해서 보여 준다. */
  erpFailed: boolean;
  /** 우리 시스템(설치 업무)의 설치 기록 */
  installs: AsOriginalInstallRecord[];
};

/** 연결 주문번호 조회: ERP 주문 정보 + 우리 시스템 설치 기록. */
export async function lookupAsOrderNoAction(
  orderNo: string,
): Promise<{ ok: true; result: AsOrderNoLookupResult } | { ok: false; error: string }> {
  const auth = await requireAsAdmin();
  if (!auth.ok) return auth;
  const no = (orderNo ?? "").trim();
  if (!no) return { ok: false, error: "ORDER_NO_REQUIRED" };

  const [erp, installs] = await Promise.all([
    lookupErpOrderForAs(no).then(
      (value) => ({ value, failed: false }),
      (error) => {
        console.error("[as/lookup-erp]", error);
        return { value: null, failed: true };
      },
    ),
    findOriginalInstallsForAs({ orderNo: no }).catch((error) => {
      console.error("[as/lookup-installs]", error);
      return [] as AsOriginalInstallRecord[];
    }),
  ]);
  return {
    ok: true,
    result: {
      erp: erp.value,
      erpFailed: erp.failed,
      installs: installs.filter((r) => r.source === "DISPATCH"),
    },
  };
}

export async function recommendAsInstallersAction(
  address: string,
): Promise<{ ok: true; recommendations: AsInstallerRecommendation[] } | { ok: false; error: string }> {
  const auth = await requireAsAdmin();
  if (!auth.ok) return auth;
  try {
    const recommendations = await recommendInstallersForAs(address);
    return { ok: true, recommendations };
  } catch (error) {
    console.error("[as/recommend]", error);
    return { ok: false, error: "RECOMMEND_FAILED" };
  }
}

export async function assignAsOrderAction(
  asOrderId: string,
  installerId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const auth = await requireAsAdmin();
  if (!auth.ok) return auth;
  try {
    await assignAsOrderInstaller({ adminId: auth.admin.id, asOrderId, installerId });
    return { ok: true };
  } catch (error) {
    if (error instanceof AsOrderError) return { ok: false, error: error.message };
    console.error("[as/assign]", error);
    return { ok: false, error: "AS_ASSIGN_FAILED" };
  }
}

export async function assignAsOrderToAgentAction(
  asOrderId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const auth = await requireAsAdmin();
  if (!auth.ok) return auth;
  try {
    await assignAsOrderToAgent({ adminId: auth.admin.id, asOrderId });
    return { ok: true };
  } catch (error) {
    if (error instanceof AsOrderError) return { ok: false, error: error.message };
    console.error("[as/assign-agent]", error);
    return { ok: false, error: "AS_ASSIGN_FAILED" };
  }
}

export async function cancelAsOrderAction(
  asOrderId: string,
  reason: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const auth = await requireAsAdmin();
  if (!auth.ok) return auth;
  try {
    await cancelAsOrder({ adminId: auth.admin.id, asOrderId, reason });
    return { ok: true };
  } catch (error) {
    if (error instanceof AsOrderError) return { ok: false, error: error.message };
    console.error("[as/cancel]", error);
    return { ok: false, error: "AS_CANCEL_FAILED" };
  }
}

export async function approveAsCompletionAction(
  asOrderId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const auth = await requireAsAdmin();
  if (!auth.ok) return auth;
  try {
    await approveAsCompletion({ adminId: auth.admin.id, asOrderId });
    return { ok: true };
  } catch (error) {
    if (error instanceof AsOrderError) return { ok: false, error: error.message };
    console.error("[as/approve-completion]", error);
    return { ok: false, error: "AS_APPROVE_FAILED" };
  }
}

export async function rejectAsCompletionAction(
  asOrderId: string,
  reason: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const auth = await requireAsAdmin();
  if (!auth.ok) return auth;
  const normalized = (reason ?? "").trim();
  if (!normalized) return { ok: false, error: "REJECTION_REASON_REQUIRED" };
  try {
    await rejectAsCompletion({ adminId: auth.admin.id, asOrderId, reason: normalized });
    return { ok: true };
  } catch (error) {
    if (error instanceof AsOrderError) return { ok: false, error: error.message };
    console.error("[as/reject-completion]", error);
    return { ok: false, error: "AS_REJECT_FAILED" };
  }
}
