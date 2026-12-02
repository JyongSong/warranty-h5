import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decryptNullablePii } from "@/lib/piiCrypto";
import {
  SYSTEM_SETTING_KEYS,
  getSystemSettingValue,
  isPreviewSettlementOverride,
  isSystemSettingEnabled,
} from "@/lib/backoffice/system-settings";
import { notifyInstallerSettlement } from "@/lib/installer/settlement-notify";
import {
  findMissingPhotos,
  getCompletionPhotoSignedUrls,
  statementEvidencePrefix,
} from "@/lib/installer/storage";
import type { TaxDocType } from "@/lib/installer/settlement-info-shared";

/**
 * 월 정산서. 기사 1명 × 1개월 1장.
 *
 * 설치 완료 월(KST) 기준이다 — 기사 앱 「이력·정산」의 월과 같다. M월 정산서에는 M월에 완료된 건만 들어간다.
 * 본사가 M월 정산서를 「발행」하면, M월에 완료·승인됐고 아직 정산서에 안 들어간 라인을 기사별로 묶어
 * 정산서를 만들고(라인 statement_id), M월 정산 주기(SETTLED)에 묶어 금액을 잠근다.
 * 발행 뒤에 M월 건이 늦게 승인되면 다시 미발행으로 보이고, 발행하면 그 기사의 M월 「추가 정산서」(seq 2…)가 된다.
 *
 * 일정(세금계산서·현금영수증 같음): 말일 마감 → 다음 달 1일 정산서 발행 → 5일까지 기사 증빙 → 그 달 중 지급.
 *   5일이 지나 낸 증빙은 다음 달 중 지급한다(그 달 1일 전에는 지급 처리가 막힌다). invoiceDeadlineOf 참고.
 *
 * 증빙 흐름(증빙 종류로 갈림):
 *   TAX  (전자·종이 세금계산서): 증빙 제출 → 본사 확인 → 지급.  지급액 = 공급가액 + 부가세(10%, 원 미만 절사)
 *   CASH (현금영수증):            승인번호 제출 → 본사 확인 → 지급.  지급액 = 정산 금액
 *   (2026-12 전까지 CASH 는 「지급 → 영수증」 순서였다. 그때 지급된 건만 getBlockingStatement 로 앱을 막는다.)
 * 증빙 종류·부가세·지급액은 첫 진행(증빙 제출 또는 지급) 때 정산서에 고정한다.
 */

export type EvidenceFlow = "TAX" | "CASH";
export type EvidenceStatus = "PENDING" | "SUBMITTED" | "REJECTED" | "CONFIRMED";

export class StatementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StatementError";
  }
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function isValidYm(ym: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(ym);
}

export function currentYm(now = new Date()): string {
  return new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 7);
}

export function shiftYm(ym: string, months: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function formatYm(ym: string): string {
  const [y, m] = ym.split("-");
  return `${y}년 ${Number(m)}월`;
}

/** 그 달 KST 1일 0시 ~ 다음 달 1일 0시(미포함)의 UTC 시각, 말일 문자열 */
export function ymBounds(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1) - KST_OFFSET_MS);
  const endExclusive = new Date(Date.UTC(y, m, 1) - KST_OFFSET_MS);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    start,
    endExclusive,
    firstDate: `${ym}-01`,
    lastDate: `${ym}-${String(lastDay).padStart(2, "0")}`,
  };
}

export function flowOf(taxDocType: string | null | undefined): EvidenceFlow | null {
  if (taxDocType === "E_TAX_INVOICE" || taxDocType === "PAPER_TAX_INVOICE") return "TAX";
  if (taxDocType === "CASH_RECEIPT") return "CASH";
  return null;
}

/** 세금계산서는 정산 금액을 공급가액으로 보고 부가세 10%(원 미만 절사)를 더해 지급한다. */
export function computeAmounts(baseAmount: number, flow: EvidenceFlow | null) {
  const vatAmount = flow === "TAX" ? Math.floor(baseAmount / 10) : 0;
  return { vatAmount, payAmount: baseAmount + vatAmount };
}

// ── 세금계산서 기한 · 지급 월 ───────────────────────────────────────────────

/** 세금계산서 제출 기한(일). 정산서는 1일에 나오고 기사는 5일까지 낸다. */
export const INVOICE_DEADLINE_DAY = 5;

const kstParts = (d: Date) => {
  const k = new Date(d.getTime() + KST_OFFSET_MS);
  return { y: k.getUTCFullYear(), m: k.getUTCMonth() + 1, day: k.getUTCDate() };
};
const ymOf = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
/** 그 달 1일 0시(KST) */
export function ymStart(ym: string): Date {
  return new Date(`${ym}-01T00:00:00+09:00`);
}

/**
 * 정산서의 세금계산서 기한과 기본 지급 월.
 * 정산서가 나온 날(KST)이 5일 이전이면 그 달 5일, 5일이 지났으면(늦게 나온 추가 정산서) 다음 달 5일.
 * 기한까지 내면 기한이 있는 달 중에 지급한다.
 */
export function invoiceDeadlineOf(statementCreatedAt: Date): { date: string; endsAt: Date; payYm: string } {
  const { y, m, day } = kstParts(statementCreatedAt);
  const ym = day <= INVOICE_DEADLINE_DAY ? ymOf(y, m) : shiftYm(ymOf(y, m), 1);
  const date = `${ym}-${String(INVOICE_DEADLINE_DAY).padStart(2, "0")}`;
  const endsAt = new Date(new Date(`${date}T00:00:00+09:00`).getTime() + 24 * 60 * 60 * 1000);
  return { date, endsAt, payYm: ym };
}

/** 실제 지급 월: 기한 안에 냈으면 기한 달, 기한 뒤에 냈으면 그다음 달. 아직 안 냈으면 지금 내면 몇 월인지. */
export function payYmOf(statementCreatedAt: Date, submittedAt: Date | null, now = new Date()): string {
  const d = invoiceDeadlineOf(statementCreatedAt);
  const at = submittedAt ?? now;
  return at < d.endsAt ? d.payYm : shiftYm(d.payYm, 1);
}

// ── 본사 발행 ─────────────────────────────────────────────────────────────

export type MonthPreviewRow = { installerId: string; installerName: string; lineCount: number; baseAmount: number };

/** 발행 전 미리보기: 이 달에 완료·승인됐고 아직 정산서에 안 들어간 라인을 기사별로 합산 */
export async function previewMonth(ym: string): Promise<MonthPreviewRow[]> {
  const { start, endExclusive } = ymBounds(ym);
  const groups = await prisma.settlementLine.groupBy({
    by: ["installerId"],
    where: { statementId: null, completedAt: { gte: start, lt: endExclusive } },
    _count: { _all: true },
    _sum: { totalAmount: true },
  });
  if (groups.length === 0) return [];
  const installers = await prisma.installer.findMany({
    where: { id: { in: groups.map((g) => g.installerId) } },
    select: { id: true, name: true },
  });
  const nameById = new Map(installers.map((i) => [i.id, i.name]));
  return groups
    .map((g) => ({
      installerId: g.installerId,
      installerName: nameById.get(g.installerId) ?? "-",
      lineCount: g._count._all,
      baseAmount: g._sum.totalAmount ?? 0,
    }))
    .sort((a, b) => b.baseAmount - a.baseAmount);
}

/** 이 달보다 이전 달에 남은 미발행 건(관리자에게 「이전 달 미발행」 안내용). 가장 이른 달과 건수 */
export async function earlierUnissued(ym: string): Promise<{ ym: string; count: number } | null> {
  const { start } = ymBounds(ym);
  const where = { statementId: null, completedAt: { lt: start } };
  const [count, earliest] = await Promise.all([
    prisma.settlementLine.count({ where }),
    prisma.settlementLine.findFirst({ where, orderBy: { completedAt: "asc" }, select: { completedAt: true } }),
  ]);
  if (count === 0 || !earliest) return null;
  return { ym: currentYm(earliest.completedAt), count };
}

export async function isMonthIssued(ym: string): Promise<boolean> {
  return (await prisma.settlementStatement.count({ where: { ym } })) > 0;
}

/**
 * 선택한 기사들의 M월 정산서를 발행한다. 같은 달을 여러 번 나눠 발행할 수 있다.
 * 그 기사의 M월 정산서가 이미 있으면 새 정산서는 추가 정산서(seq+1)가 된다.
 * 선택하지 않은 기사의 라인은 그대로 남아 나중에 발행된다.
 */
export async function issueMonthStatements(input: {
  ym: string;
  adminId: string;
  installerIds: string[];
}): Promise<number> {
  const { ym, adminId } = input;
  const installerIds = [...new Set(input.installerIds)];
  if (!isValidYm(ym)) throw new StatementError("YM_INVALID");
  if (ym >= currentYm()) throw new StatementError("MONTH_NOT_CLOSED");
  if (installerIds.length === 0) throw new StatementError("NOTHING_SELECTED");
  // 공개 전에 발행하면 기사에게 푸시가 나가므로 막는다.
  if (!(await isSettlementLaunched())) throw new StatementError("NOT_LAUNCHED");
  const { start, endExclusive, firstDate, lastDate } = ymBounds(ym);
  const periodName = `${formatYm(ym)} 정산서`;

  const created = await prisma.$transaction(async (tx) => {
    // 같은 달 발행이 동시에 두 번 돌면 seq·라인 배정이 꼬인다. 달 단위로 직렬화한다.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`settlement-statements:${ym}`}))`;

    const lines = await tx.settlementLine.findMany({
      where: {
        statementId: null,
        installerId: { in: installerIds },
        completedAt: { gte: start, lt: endExclusive },
      },
      select: { id: true, installerId: true, totalAmount: true },
    });
    if (lines.length === 0) throw new StatementError("NOTHING_TO_ISSUE");

    // 이 달 정산 주기는 하나만 둔다. 먼저 발행한 기사가 있으면 그 주기에 붙인다.
    const existing = await tx.settlementPeriod.findFirst({
      where: { name: periodName, status: "SETTLED" },
      select: { id: true },
    });
    const period =
      existing ??
      (await tx.settlementPeriod.create({
        data: {
          name: periodName,
          startDate: new Date(`${firstDate}T00:00:00.000Z`),
          endDate: new Date(`${lastDate}T00:00:00.000Z`),
          // 발행과 동시에 잠근다. 잠긴 주기의 라인은 승인 수정·취소로 금액이 바뀌지 않는다.
          status: "SETTLED",
          settledAt: new Date(),
          settledByAdminId: adminId,
          createdByAdminId: adminId,
        },
        select: { id: true },
      }));

    const byInstaller = new Map<string, typeof lines>();
    for (const l of lines) byInstaller.set(l.installerId, [...(byInstaller.get(l.installerId) ?? []), l]);

    const result: Array<{ installerId: string; seq: number }> = [];
    for (const [installerId, own] of byInstaller) {
      const last = await tx.settlementStatement.findFirst({
        where: { ym, installerId },
        orderBy: { seq: "desc" },
        select: { seq: true },
      });
      const seq = (last?.seq ?? 0) + 1;
      const statement = await tx.settlementStatement.create({
        data: {
          ym,
          seq,
          periodId: period.id,
          installerId,
          lineCount: own.length,
          baseAmount: own.reduce((a, l) => a + l.totalAmount, 0),
          issuedByAdminId: adminId,
        },
        select: { id: true },
      });
      await tx.settlementLine.updateMany({
        where: { id: { in: own.map((l) => l.id) }, statementId: null },
        data: { statementId: statement.id, periodId: period.id },
      });
      result.push({ installerId, seq });
    }
    return result;
  });

  // 현금영수증 기사는 지급 뒤에 영수증을 내므로 문구가 다르다.
  const infos = await prisma.installerSettlementInfo.findMany({
    where: { installerId: { in: created.map((c) => c.installerId) } },
    select: { installerId: true, taxDocType: true },
  });
  const cashInstallers = new Set(infos.filter((i) => flowOf(i.taxDocType) === "CASH").map((i) => i.installerId));
  await Promise.all(
    created.map(({ installerId, seq }) =>
      notify(
        installerId,
        `${formatYm(ym)} ${seq > 1 ? "추가 정산서" : "정산서"}가 도착했습니다`,
        cashInstallers.has(installerId)
          ? "이력·정산 탭에서 금액을 확인하고 현금영수증 발급을 진행해 주세요."
          : "이력·정산 탭에서 금액을 확인하고 세금계산서 발행을 진행해 주세요.",
      ),
    ),
  );
  return created.length;
}

/**
 * 정산서 한 장 발행 취소. 아무 진행도 없을 때(증빙 제출·지급 전)만 된다.
 * 그 기사의 라인은 다시 미발행으로 돌아가고, 그 달에 정산서가 하나도 안 남으면 주기도 지운다.
 */
export async function cancelStatement(statementId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const st = await tx.settlementStatement.findUnique({
      where: { id: statementId },
      select: { id: true, periodId: true, installerId: true, evidenceStatus: true, paidAt: true, popbillMgtKey: true },
    });
    if (!st) throw new StatementError("NOT_FOUND");
    if (st.paidAt || st.evidenceStatus !== "PENDING") throw new StatementError("ALREADY_IN_PROGRESS");
    // 팝빌 발행 결과를 아직 모르는 정산서(문서번호만 잡힘)는 지우지 않는다. 기사가 다시 눌러 확인하면 정리된다.
    if (st.popbillMgtKey) throw new StatementError("ALREADY_IN_PROGRESS");
    await tx.settlementLine.updateMany({
      where: { statementId: st.id },
      data: { periodId: null, statementId: null },
    });
    await tx.settlementStatement.delete({ where: { id: st.id } });
    if ((await tx.settlementStatement.count({ where: { periodId: st.periodId } })) === 0) {
      await tx.settlementPeriod.delete({ where: { id: st.periodId } });
    }
  });
}

// ── 조회 ─────────────────────────────────────────────────────────────────

export type StatementView = {
  id: string;
  ym: string;
  /** 1 = 정산서, 2 이상 = 추가 정산서 */
  seq: number;
  installerId: string;
  installerName: string;
  lineCount: number;
  baseAmount: number;
  /** 정산서에 고정된 값, 없으면 기사 정산 정보의 현재 값 */
  taxDocType: TaxDocType | null;
  flow: EvidenceFlow | null;
  vatAmount: number;
  payAmount: number;
  evidenceStatus: EvidenceStatus;
  evidencePhotoUrls: Array<string | null>;
  invoiceIssueDate: string | null;
  cashReceiptNo: string | null;
  cashReceiptDate: string | null;
  evidenceSubmittedAt: string | null;
  evidenceRejectReason: string | null;
  /** 팝빌 정발행 국세청 승인번호. 있으면 앱에서 발행한 전자세금계산서 */
  ntsConfirmNum: string | null;
  /** 팝빌 발행 마지막 실패 메시지 */
  popbillError: string | null;
  /** 국세청 전송 결과(앱 발행 건): SENDING | SUCCESS | FAILED */
  ntsSendState: string | null;
  ntsSendError: string | null;
  /** 세금계산서 제출 기한(YYYY-MM-DD, 세금계산서 흐름만 의미 있음) */
  invoiceDeadline: string;
  /** 기한이 지났는지(지금 기준) */
  deadlinePassed: boolean;
  /** 지급 월(YYYY-MM): 기한 안 제출이면 기한 달, 늦으면 다음 달. 미제출이면 지금 내는 경우 기준 */
  payYm: string;
  /** 기한 뒤에 내서 아직 지급할 수 없는 상태(지급 월 전) */
  payDeferred: boolean;
  /** 본사가 취소한 앱 발행 세금계산서 이력(최근이 끝) */
  popbillHistory: Array<{ type: string; ntsConfirmNum: string; modifyNtsConfirmNum?: string | null; reason: string; at: string }>;
  paidAt: string | null;
  /** 기사 정산 정보 상태: 없음이면 null */
  infoStatus: string | null;
  businessNumber: string | null;
  businessName: string | null;
  representativeName: string | null;
  invoiceEmail: string | null;
  bankName: string | null;
  accountNumber: string | null;
  accountHolder: string | null;
};

type StatementRow = Awaited<ReturnType<typeof loadStatements>>[number];

async function loadStatements(where: Prisma.SettlementStatementWhereInput) {
  return prisma.settlementStatement.findMany({
    where,
    orderBy: [{ ym: "desc" }, { seq: "asc" }, { baseAmount: "desc" }],
    include: {
      installer: {
        select: {
          name: true,
          settlementInfo: {
            select: {
              taxDocType: true,
              status: true,
              businessNumber: true,
              businessName: true,
              representativeName: true,
              invoiceEmail: true,
              bankName: true,
              accountNumberEncrypted: true,
              accountHolder: true,
            },
          },
        },
      },
    },
  });
}

function tryDecrypt(value: string | null | undefined): string | null {
  try {
    return decryptNullablePii(value);
  } catch {
    return null;
  }
}

/**
 * 정산서에 적용할 증빙 종류.
 * 아직 안 냈거나 반려된(지급 전) 정산서는 지금 정산 정보의 종류를 따른다 — 기사가 종류를 잘못 골랐다가
 * 본사가 정산 정보를 고치면 바로 반영되도록. 제출·확인·지급된 정산서는 그때 고정된 종류를 쓴다.
 */
export function effectiveDocType(
  row: { taxDocType: string | null; paidAt: Date | null; evidenceStatus: string },
  infoType: string | null | undefined,
): TaxDocType | null {
  const open = !row.paidAt && (row.evidenceStatus === "PENDING" || row.evidenceStatus === "REJECTED");
  const t = open ? (infoType ?? row.taxDocType) : (row.taxDocType ?? infoType);
  return (t ?? null) as TaxDocType | null;
}

async function toView(row: StatementRow, withPhotos: boolean, now = new Date()): Promise<StatementView> {
  const info = row.installer.settlementInfo;
  const taxDocType = effectiveDocType(row, info?.taxDocType);
  const flow = flowOf(taxDocType);
  const computed = computeAmounts(row.baseAmount, flow);
  // 종류가 바뀔 수 있는 정산서는 저장된 금액 대신 지금 종류로 다시 계산한다.
  const amountsFixed = taxDocType === row.taxDocType;
  const photos = withPhotos ? await getCompletionPhotoSignedUrls(row.evidencePhotoPaths) : [];
  const deadline = invoiceDeadlineOf(row.createdAt);
  const payYm = payYmOf(row.createdAt, row.evidenceSubmittedAt, now);
  return {
    id: row.id,
    ym: row.ym,
    seq: row.seq,
    installerId: row.installerId,
    installerName: row.installer.name,
    lineCount: row.lineCount,
    baseAmount: row.baseAmount,
    taxDocType,
    flow,
    vatAmount: amountsFixed ? (row.vatAmount ?? computed.vatAmount) : computed.vatAmount,
    payAmount: amountsFixed ? (row.payAmount ?? computed.payAmount) : computed.payAmount,
    evidenceStatus: row.evidenceStatus as EvidenceStatus,
    evidencePhotoUrls: photos.map((p) => p.url),
    invoiceIssueDate: row.invoiceIssueDate,
    cashReceiptNo: row.cashReceiptNo,
    cashReceiptDate: row.cashReceiptDate,
    evidenceSubmittedAt: row.evidenceSubmittedAt?.toISOString() ?? null,
    evidenceRejectReason: row.evidenceRejectReason,
    ntsConfirmNum: row.ntsConfirmNum,
    popbillError: row.popbillError,
    ntsSendState: row.ntsSendState,
    ntsSendError: row.ntsSendError,
    invoiceDeadline: deadline.date,
    deadlinePassed: now >= deadline.endsAt,
    payYm,
    payDeferred: flow !== null && !row.paidAt && now < ymStart(payYm),
    popbillHistory: Array.isArray(row.popbillHistory) ? (row.popbillHistory as StatementView["popbillHistory"]) : [],
    paidAt: row.paidAt?.toISOString() ?? null,
    infoStatus: info?.status ?? null,
    businessNumber: info?.businessNumber ?? null,
    businessName: info?.businessName ?? null,
    representativeName: info?.representativeName ?? null,
    invoiceEmail: info?.invoiceEmail ?? null,
    bankName: info?.bankName ?? null,
    accountNumber: info ? tryDecrypt(info.accountNumberEncrypted) : null,
    accountHolder: info?.accountHolder ?? null,
  };
}

export async function listMonthStatements(ym: string): Promise<StatementView[]> {
  const rows = await loadStatements({ ym });
  return Promise.all(rows.map((r) => toView(r, true)));
}

/** 기사의 그 달 정산서들(정산서 + 추가 정산서). 사진 URL 은 만들지 않는다(목록용). */
export async function listInstallerMonthStatements(installerId: string, ym: string): Promise<StatementView[]> {
  const rows = await loadStatements({ installerId, ym });
  return Promise.all(rows.map((r) => toView(r, false)));
}

/**
 * 기사가 지금 처리해야 할 정산서(달과 관계없이): 지급 전이고 증빙이 대기·반려인 것. 오래된 달부터.
 * 「이력·정산」은 달별로 보여서, 여러 달을 한꺼번에 발행하면 지난 달 정산서를 놓치기 쉽다.
 */
export async function listInstallerActionStatements(installerId: string): Promise<StatementView[]> {
  const rows = await loadStatements({ installerId, paidAt: null, evidenceStatus: { in: ["PENDING", "REJECTED"] } });
  const views = await Promise.all(rows.map((r) => toView(r, false)));
  return views.sort((a, b) => (a.ym === b.ym ? a.seq - b.seq : a.ym < b.ym ? -1 : 1));
}

export async function getInstallerStatementById(installerId: string, id: string): Promise<StatementView | null> {
  const [row] = await loadStatements({ installerId, id });
  return row ? toView(row, true) : null;
}

export type StatementLineItem = {
  id: string;
  sourceType: string;
  completedDate: string;
  totalAmount: number;
};

/** 정산서에 들어간 건 목록(완료일·금액) */
export async function listStatementLines(statementId: string): Promise<StatementLineItem[]> {
  const lines = await prisma.settlementLine.findMany({
    where: { statementId },
    orderBy: { completedAt: "asc" },
    select: { id: true, sourceType: true, completedAt: true, totalAmount: true },
  });
  return lines.map((l) => ({
    id: l.id,
    sourceType: l.sourceType,
    completedDate: new Date(l.completedAt.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10),
    totalAmount: l.totalAmount,
  }));
}

/** 현금영수증 건: 지급됐는데 영수증이 아직(또는 반려) → 앱을 막는다. 가장 오래된 달 하나 */
export async function getBlockingStatement(
  installerId: string,
): Promise<{ id: string; ym: string; seq: number } | null> {
  const row = await prisma.settlementStatement.findFirst({
    where: {
      installerId,
      taxDocType: "CASH_RECEIPT",
      paidAt: { not: null },
      evidenceStatus: { in: ["PENDING", "REJECTED"] },
    },
    orderBy: [{ ym: "asc" }, { seq: "asc" }],
    select: { id: true, ym: true, seq: true },
  });
  return row;
}

export type HqInvoiceInfo = {
  businessNumber: string | null;
  businessName: string | null;
  representative: string | null;
  address: string | null;
  businessType: string | null;
  businessItem: string | null;
  email: string | null;
};

export async function getHqInvoiceInfo(): Promise<HqInvoiceInfo> {
  const k = SYSTEM_SETTING_KEYS;
  const [businessNumber, businessName, representative, address, businessType, businessItem, email] =
    await Promise.all(
      [k.hqBusinessNumber, k.hqBusinessName, k.hqRepresentative, k.hqAddress, k.hqBusinessType, k.hqBusinessItem, k.hqInvoiceEmail].map(
        (key) => getSystemSettingValue(key),
      ),
    );
  return { businessNumber, businessName, representative, address, businessType, businessItem, email };
}

// ── 기사 증빙 제출 ────────────────────────────────────────────────────────

async function loadOwnStatement(installerId: string, statementId: string) {
  const row = await prisma.settlementStatement.findUnique({
    where: { id: statementId },
    include: { installer: { select: { settlementInfo: { select: { taxDocType: true } } } } },
  });
  if (!row || row.installerId !== installerId) throw new StatementError("NOT_FOUND");
  const taxDocType = effectiveDocType(row, row.installer.settlementInfo?.taxDocType);
  return { row, taxDocType, flow: flowOf(taxDocType) };
}

function checkPhotoPaths(statementId: string, paths: string[], { min, max }: { min: number; max: number }) {
  if (paths.length < min || paths.length > max) throw new StatementError("PHOTO_COUNT_INVALID");
  const prefix = statementEvidencePrefix(statementId);
  for (const p of paths) if (!p.startsWith(prefix) || p.includes("..")) throw new StatementError("PHOTO_INVALID");
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 세금계산서(전자·종이) 증빙 제출. 지급 전, 대기·반려 상태에서만. */
export async function submitTaxInvoiceEvidence(input: {
  installerId: string;
  statementId: string;
  photoPaths: string[];
  issueDate: string;
  /** 종이 세금계산서로 발행했으면 true. 정산 정보 대신 이 값으로 정산서의 증빙 종류를 정한다. */
  paper?: boolean;
}): Promise<void> {
  const { row, flow } = await loadOwnStatement(input.installerId, input.statementId);
  if (flow !== "TAX") throw new StatementError("FLOW_MISMATCH");
  if (row.paidAt) throw new StatementError("ALREADY_PAID");
  if (row.evidenceStatus !== "PENDING" && row.evidenceStatus !== "REJECTED") throw new StatementError("NOT_SUBMITTABLE");
  if (!DATE_RE.test(input.issueDate)) throw new StatementError("DATE_INVALID");
  checkPhotoPaths(row.id, input.photoPaths, { min: 1, max: 3 });
  if ((await findMissingPhotos(input.photoPaths)).length > 0) throw new StatementError("PHOTO_MISSING");

  const { vatAmount, payAmount } = computeAmounts(row.baseAmount, flow);
  const taxDocType: TaxDocType = input.paper ? "PAPER_TAX_INVOICE" : "E_TAX_INVOICE";
  await prisma.settlementStatement.update({
    where: { id: row.id },
    data: {
      taxDocType,
      vatAmount,
      payAmount,
      evidenceStatus: "SUBMITTED",
      evidencePhotoPaths: input.photoPaths,
      invoiceIssueDate: input.issueDate,
      cashReceiptNo: null,
      cashReceiptDate: null,
      evidenceSubmittedAt: new Date(),
      evidenceRejectReason: null,
      evidenceReviewedAt: null,
      evidenceReviewedBy: null,
    },
  });
}

/** 현금영수증 승인번호 제출. 지급 전, 대기·반려 상태에서만(세금계산서와 같은 순서). 사진은 선택. */
export async function submitCashReceipt(input: {
  installerId: string;
  statementId: string;
  receiptNo: string;
  receiptDate: string;
  photoPaths: string[];
}): Promise<void> {
  const { row, flow } = await loadOwnStatement(input.installerId, input.statementId);
  // 대기·반려 정산서는 지금 정산 정보의 종류를 따른다(effectiveDocType). 현금영수증이 아니면 막는다.
  if (flow !== "CASH") throw new StatementError("FLOW_MISMATCH");
  if (row.paidAt) throw new StatementError("ALREADY_PAID");
  if (row.evidenceStatus !== "PENDING" && row.evidenceStatus !== "REJECTED") throw new StatementError("NOT_SUBMITTABLE");
  const receiptNo = input.receiptNo.replace(/[^\dA-Za-z]/g, "");
  if (receiptNo.length < 6 || receiptNo.length > 20) throw new StatementError("RECEIPT_NO_INVALID");
  if (!DATE_RE.test(input.receiptDate)) throw new StatementError("DATE_INVALID");
  checkPhotoPaths(row.id, input.photoPaths, { min: 0, max: 2 });
  if ((await findMissingPhotos(input.photoPaths)).length > 0) throw new StatementError("PHOTO_MISSING");

  const { vatAmount, payAmount } = computeAmounts(row.baseAmount, flow);
  await prisma.settlementStatement.update({
    where: { id: row.id },
    data: {
      // 첫 진행: 증빙 종류·금액을 정산서에 고정한다(세금계산서 제출과 같다).
      taxDocType: "CASH_RECEIPT",
      vatAmount,
      payAmount,
      evidenceStatus: "SUBMITTED",
      cashReceiptNo: receiptNo,
      cashReceiptDate: input.receiptDate,
      invoiceIssueDate: null,
      evidencePhotoPaths: input.photoPaths,
      evidenceSubmittedAt: new Date(),
      evidenceRejectReason: null,
      evidenceReviewedAt: null,
      evidenceReviewedBy: null,
    },
  });
}

// ── 본사 확인 · 지급 ─────────────────────────────────────────────────────

export async function reviewEvidence(input: {
  statementId: string;
  adminId: string;
  approve: boolean;
  rejectReason?: string;
}): Promise<void> {
  const row = await prisma.settlementStatement.findUnique({ where: { id: input.statementId } });
  if (!row) throw new StatementError("NOT_FOUND");
  if (row.evidenceStatus !== "SUBMITTED") throw new StatementError("NOT_SUBMITTED");
  const reason = input.rejectReason?.trim() ?? "";
  if (!input.approve && !reason) throw new StatementError("REJECT_REASON_REQUIRED");
  await prisma.settlementStatement.update({
    where: { id: row.id },
    data: {
      evidenceStatus: input.approve ? "CONFIRMED" : "REJECTED",
      evidenceRejectReason: input.approve ? null : reason,
      evidenceReviewedAt: new Date(),
      evidenceReviewedBy: input.adminId,
    },
  });
  if (!input.approve) {
    const what = row.taxDocType === "CASH_RECEIPT" ? "현금영수증" : "세금계산서";
    await notify(row.installerId, `${formatYm(row.ym)} ${what}가 반려됐습니다`, `사유: ${reason}`);
  }
}

/** 지급 가능 여부와 이유. 화면 표시와 지급 처리가 같은 규칙을 쓴다. */
export function payBlockReason(
  v: Pick<StatementView, "flow" | "evidenceStatus" | "paidAt" | "infoStatus" | "payDeferred" | "payYm">,
): string | null {
  if (v.paidAt) return "이미 지급";
  if (v.infoStatus !== "APPROVED") return "정산 정보 미승인";
  if (!v.flow) return "증빙 종류 미선택";
  if (v.evidenceStatus !== "CONFIRMED") return v.flow === "TAX" ? "세금계산서 확인 전" : "현금영수증 확인 전";
  if (v.payDeferred) return `기한 후 제출 · ${Number(v.payYm.slice(5))}월 지급`;
  return null;
}

export async function markPaid(input: { statementIds: string[]; adminId: string }): Promise<number> {
  const ids = [...new Set(input.statementIds)];
  if (ids.length === 0) return 0;
  const rows = await loadStatements({ id: { in: ids } });
  const targets = (await Promise.all(rows.map((r) => toView(r, false)))).filter(
    (v) => payBlockReason(v) === null,
  );
  if (targets.length !== ids.length) throw new StatementError("SOME_NOT_PAYABLE");

  const now = new Date();
  await prisma.$transaction(
    targets.map((v) =>
      prisma.settlementStatement.update({
        where: { id: v.id },
        data: {
          taxDocType: v.taxDocType,
          vatAmount: v.vatAmount,
          payAmount: v.payAmount,
          paidAt: now,
          paidByAdminId: input.adminId,
        },
      }),
    ),
  );

  await Promise.all(
    targets.map((v) =>
      notify(v.installerId, `${formatYm(v.ym)} 정산금 ${v.payAmount.toLocaleString()}원 지급 완료`, "확인해 주세요."),
    ),
  );
  return targets.length;
}

/** 앱 푸시, 앱이 없으면 문자 */
async function notify(installerId: string, title: string, body: string) {
  await notifyInstallerSettlement(installerId, { title, body });
}

/** 기사 정산 기능 공개 여부(시스템 설정). 꺼져 있으면 기사 앱·백오피스에서 숨기고 발행을 막는다. */
export async function isSettlementLaunched(): Promise<boolean> {
  if (isPreviewSettlementOverride()) return true;
  return isSystemSettingEnabled(SYSTEM_SETTING_KEYS.installerSettlementLaunched);
}
