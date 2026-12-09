"use server";

import { getCurrentBackofficeUser } from "@/lib/login/backofficeAuth";
import { BACKOFFICE_READ_ONLY_ERROR, canEditBackoffice } from "@/lib/login/backofficeRoles";
import {
  SettlementError,
  collectLinesIntoPeriod,
  createSettlementPeriod,
  removeLineFromPeriod,
  setPeriodSettled,
} from "@/lib/installation/settlement/service";
import { upsertInstallerRateOverride } from "@/lib/installation/settlement/installer-rates";
import {
  StatementError,
  cancelStatement,
  issueMonthStatements,
  markPaid,
  reviewEvidence,
} from "@/lib/installation/settlement/statements";
import {
  getPopbillChargeUrl,
  getStatementInvoiceViewUrl,
  voidStatementInvoice,
} from "@/lib/installation/settlement/popbill-admin";

export type SettlementActionResult = { ok: true } | { ok: false; error: string };

async function requireAdmin(): Promise<{ ok: true; adminId: string } | { ok: false; error: string }> {
  const admin = await getCurrentBackofficeUser();
  if (!admin) return { ok: false, error: "UNAUTHORIZED" };
  if (!canEditBackoffice(admin.level)) return { ok: false, error: BACKOFFICE_READ_ONLY_ERROR };
  return { ok: true, adminId: admin.id };
}

function fail(error: unknown): SettlementActionResult {
  if (error instanceof SettlementError) return { ok: false, error: error.message };
  console.error("[action/settlement]", error);
  return { ok: false, error: "SETTLEMENT_ACTION_FAILED" };
}

export async function createSettlementPeriodAction(input: {
  name: string;
  startDate: string;
  endDate: string;
}): Promise<SettlementActionResult> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    await createSettlementPeriod({ adminId: auth.adminId, ...input });
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function collectLinesIntoPeriodAction(
  periodId: string,
): Promise<SettlementActionResult & { count?: number }> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    const count = await collectLinesIntoPeriod(periodId);
    return { ok: true, count };
  } catch (error) {
    return fail(error);
  }
}

export async function removeLineFromPeriodAction(lineId: string): Promise<SettlementActionResult> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    await removeLineFromPeriod(lineId);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function setPeriodSettledAction(input: {
  periodId: string;
  settled: boolean;
}): Promise<SettlementActionResult> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    await setPeriodSettled({ adminId: auth.adminId, ...input });
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function upsertInstallerRateOverrideAction(input: {
  installerId: string;
  linkageAppFee: number | null;
  linkageHubFee: number | null;
  travelFee: number | null;
  nightSurcharge: number | null;
  weekendSurcharge: number | null;
}): Promise<SettlementActionResult> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    await upsertInstallerRateOverride(input);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// ── 월 정산서 ─────────────────────────────────────────────────────────────

function failStatement(error: unknown): SettlementActionResult {
  if (error instanceof StatementError) return { ok: false, error: error.message };
  console.error("[action/settlement/statements]", error);
  return { ok: false, error: "STATEMENT_ACTION_FAILED" };
}

export async function issueMonthStatementsAction(
  ym: string,
  installerIds: string[],
): Promise<SettlementActionResult & { count?: number }> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    const count = await issueMonthStatements({ ym, adminId: auth.adminId, installerIds });
    return { ok: true, count };
  } catch (error) {
    return failStatement(error);
  }
}

export async function cancelStatementAction(statementId: string): Promise<SettlementActionResult> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    await cancelStatement(statementId);
    return { ok: true };
  } catch (error) {
    return failStatement(error);
  }
}

export async function reviewEvidenceAction(input: {
  statementId: string;
  approve: boolean;
  rejectReason?: string;
}): Promise<SettlementActionResult> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    await reviewEvidence({ ...input, adminId: auth.adminId });
    return { ok: true };
  } catch (error) {
    return failStatement(error);
  }
}

export async function markPaidAction(statementIds: string[]): Promise<SettlementActionResult & { count?: number }> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    const count = await markPaid({ statementIds, adminId: auth.adminId });
    return { ok: true, count };
  } catch (error) {
    return failStatement(error);
  }
}

// ── 팝빌 ─────────────────────────────────────────────────────────────────

/** 앱에서 발행한 세금계산서 취소(국세청 전송 전 발행취소 / 후 수정세금계산서) → 정산서 반려 */
export async function voidStatementInvoiceAction(input: {
  statementId: string;
  reason: string;
}): Promise<SettlementActionResult & { method?: string }> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    const r = await voidStatementInvoice({ ...input, adminId: auth.adminId });
    return { ok: true, method: r.method };
  } catch (error) {
    return failStatement(error);
  }
}

/** 팝빌 파트너 포인트 충전 팝업 URL(30초 유효) */
export async function getPopbillChargeUrlAction(): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  try {
    return { ok: true, url: await getPopbillChargeUrl() };
  } catch (error) {
    if (error instanceof StatementError) return { ok: false, error: error.message };
    console.error("[action/settlement/popbill-charge]", error);
    return { ok: false, error: "POPBILL_UNAVAILABLE" };
  }
}

/** 앱에서 발행한 세금계산서 보기 팝업 URL(30초 유효). 조회라서 읽기 전용 등급도 연다. */
export async function getStatementInvoiceViewUrlAction(
  statementId: string,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const admin = await getCurrentBackofficeUser();
  if (!admin) return { ok: false, error: "UNAUTHORIZED" };
  try {
    return { ok: true, url: await getStatementInvoiceViewUrl(statementId) };
  } catch (error) {
    if (error instanceof StatementError) return { ok: false, error: error.message };
    console.error("[action/settlement/popbill-view]", error);
    return { ok: false, error: "POPBILL_UNAVAILABLE" };
  }
}
