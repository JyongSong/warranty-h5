import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { decryptNullablePii } from "@/lib/piiCrypto";
import { isDispatchShadowModeEnabled } from "@/lib/installation/installer/shadow-mode";
import {
  SHADOW_MISMATCH_REASONS,
  normalizeShadowMismatchReason,
} from "@/lib/installation/installer/shadow-mismatch-reasons";

/**
 * 자동 배정 시범 기간 — SongGPT 가 읽는 읽기 전용 데이터.
 *
 * - snapshot: 지금 관리자 배정을 기다리는 시범 주문과 시스템 추천 (11시·16시 보고용)
 * - comparison: 기간 안에 시범 계산된 주문별 「시스템 추천 vs 관리자 배정 vs 최종 기사」 (주간 분석용)
 *
 * 둘 다 assignmentSource "SHADOW" 후보 기록(installation_installer_candidate_runs)을 기준으로 한다.
 *
 * 2026-12-18 부터 시범 모드에서도 자동 배정이 추천 기사로 「배정 승인 대기」 배정을 만든다.
 * 그 배정은 시스템이 만든 것이라 사람의 결정이 아니다 — 관리자가 승인해야 「추천 일치」,
 * 승인 없이 다른 기사로 직접 배정하면 그 직접 배정이 사람의 결정(불일치)이다.
 * 그 전 기록은 배정 없이 「수동 배정 필요」로 넘겼으므로 첫 배정이 곧 사람의 결정이다.
 * 인증은 DISPATCH_SHADOW_API_KEY (REPORT_API_KEY 와 따로 둔다 — 받는 쪽과 노출 범위가 다르다).
 */

export function isDispatchShadowAuthorized(header: string | null): boolean {
  const key = process.env.DISPATCH_SHADOW_API_KEY?.trim();
  if (!key || !header) return false;
  const digest = (v: string) => crypto.createHash("sha256").update(v).digest();
  return crypto.timingSafeEqual(digest(header.trim()), digest(`Bearer ${key}`));
}

type RunInputSnapshot = {
  requiredCapabilities?: string[];
  requiredAqaraAppCapability?: string;
  installAddress?: string | null;
  installDate?: string | null;
  selectionMode?: "DISTANCE" | "REGION";
  excludedCount?: number;
  candidateDistances?: Record<string, { meters: number; source: "DRIVING" | "STRAIGHT" | null }>;
};

type ShadowRunRow = {
  id: string;
  installationOrderId: string;
  reasonCode: string | null;
  inputSnapshot: unknown;
  createdAt: Date;
  candidates: Array<{
    installerId: string;
    rank: number | null;
    isAutoRequestCandidate: boolean;
    regionTier: string | null;
    monthlyDispatchCount: number;
    lastRequestedAt: Date | null;
    decisionReason: string;
    installer: { name: string; branch: string | null };
  }>;
};

const SHADOW_RUN_SELECT = {
  id: true,
  installationOrderId: true,
  reasonCode: true,
  inputSnapshot: true,
  createdAt: true,
  candidates: {
    orderBy: { rank: "asc" as const },
    select: {
      installerId: true,
      rank: true,
      isAutoRequestCandidate: true,
      regionTier: true,
      monthlyDispatchCount: true,
      lastRequestedAt: true,
      decisionReason: true,
      installer: { select: { name: true, branch: true } },
    },
  },
};

const TOP_CANDIDATES = 3;

function toSnapshot(value: unknown): RunInputSnapshot {
  return value && typeof value === "object" ? (value as RunInputSnapshot) : {};
}

function toCandidate(run: ShadowRunRow, candidate: ShadowRunRow["candidates"][number]) {
  const distance = toSnapshot(run.inputSnapshot).candidateDistances?.[candidate.installerId] ?? null;
  return {
    installer_id: candidate.installerId,
    installer_name: candidate.installer.name,
    installer_branch: candidate.installer.branch,
    rank: candidate.rank,
    region_tier: candidate.regionTier,
    distance_meters: distance?.meters ?? null,
    distance_source: distance?.source ?? null,
    monthly_dispatch_count: candidate.monthlyDispatchCount,
    last_requested_at: candidate.lastRequestedAt?.toISOString() ?? null,
    decision_reason: candidate.decisionReason,
  };
}

function toSimulation(run: ShadowRunRow) {
  const input = toSnapshot(run.inputSnapshot);
  const selected = run.candidates.find((candidate) => candidate.isAutoRequestCandidate) ?? null;
  return {
    candidate_run_id: run.id,
    simulated_at: run.createdAt.toISOString(),
    // DISTANCE = 거리 기준(20km), REGION = 거리 조회 실패로 지역 기준. 후보 없음 건은 null 일 수 있다.
    selection_mode: input.selectionMode ?? null,
    // 추천 기사가 없을 때의 이유 (NO_REGION_MATCH, NO_CANDIDATE_WITHIN_DISTANCE, ONLY_REGION_MATCH …)
    no_suggestion_reason: selected ? null : run.reasonCode,
    excluded_outside_distance_count: input.excludedCount ?? null,
    suggested: selected ? toCandidate(run, selected) : null,
    top_candidates: run.candidates.slice(0, TOP_CANDIDATES).map((candidate) => toCandidate(run, candidate)),
    candidate_count: run.candidates.length,
    required_capabilities: input.requiredCapabilities ?? [],
    required_aqara_app_capability: input.requiredAqaraAppCapability ?? "NONE",
  };
}

function latestRunByOrder(runs: ShadowRunRow[]) {
  const byOrder = new Map<string, ShadowRunRow>();
  for (const run of runs) {
    const current = byOrder.get(run.installationOrderId);
    if (!current || current.createdAt < run.createdAt) byOrder.set(run.installationOrderId, run);
  }
  return byOrder;
}

function orderNumberOf(source: { orderNumbers: string | null; externalOrderNo: string | null; channel: string } | null) {
  if (!source) return null;
  return source.channel === "SELF" ? source.orderNumbers : source.externalOrderNo ?? source.orderNumbers;
}

/** 시스템이 만든 배정(자동·후보 다시 찾기)으로, 관리자 승인 전이면 아직 사람의 결정이 아니다. */
export function isSystemProposedAttempt(attempt: { assignmentSource: string; approvedByAdminId: string | null }) {
  return ["AUTO", "ADMIN_RETRY"].includes(attempt.assignmentSource) && !attempt.approvedByAdminId;
}

/**
 * 지금 관리자 결정을 기다리는 시범 주문. 오래 기다린 순.
 * - 배정 없이 예외로 넘어온 주문 (추천 기사 없음, 예전 「수동 배정 필요」)
 * - 추천 기사로 「배정 승인 대기」에 올라온 주문
 */
export async function fetchDispatchShadowSnapshot(now = new Date()) {
  const orders = await prisma.installationOrder.findMany({
    where: {
      status: { in: ["READY_FOR_CANDIDATE_SELECTION", "WAITING_ADMIN_REVIEW"] },
      candidateRuns: { some: { assignmentSource: "SHADOW" } },
      OR: [
        { activeAssignmentId: null, hasOpenIssue: true },
        { status: "WAITING_ADMIN_REVIEW", activeAssignment: { status: "WAITING_ADMIN_REVIEW" } },
      ],
    },
    orderBy: { statusChangedAt: "asc" },
    take: 200,
    select: {
      id: true,
      status: true,
      statusChangedAt: true,
      source: { select: { orderNumbers: true, externalOrderNo: true, channel: true, memo: true } },
      activeAssignment: { select: { installerId: true, status: true } },
      activeCustomerRequest: {
        select: { installAddressEncrypted: true, installDate: true },
      },
    },
  });
  const runs = (await prisma.installationInstallerCandidateRun.findMany({
    where: { assignmentSource: "SHADOW", installationOrderId: { in: orders.map((order) => order.id) } },
    select: SHADOW_RUN_SELECT,
  })) as ShadowRunRow[];
  const runByOrder = latestRunByOrder(runs);

  let piiDecryptFailures = 0;
  const rows = orders.flatMap((order) => {
    const run = runByOrder.get(order.id);
    if (!run) return [];
    const input = toSnapshot(run.inputSnapshot);
    let address: string | null = input.installAddress ?? null;
    if (!address && order.activeCustomerRequest?.installAddressEncrypted) {
      address = decryptNullablePii(order.activeCustomerRequest.installAddressEncrypted);
      if (!address) piiDecryptFailures += 1;
    }
    return [
      {
        order_id: order.id,
        order_number: orderNumberOf(order.source),
        channel: order.source?.channel ?? null,
        status: order.status,
        waiting_since: order.statusChangedAt.toISOString(),
        // APPROVAL = 추천 기사로 배정 승인 대기 중, MANUAL_ASSIGN = 배정 없이 관리자 직접 배정 대기
        waiting_for: order.activeAssignment?.status === "WAITING_ADMIN_REVIEW" ? "APPROVAL" : "MANUAL_ASSIGN",
        pending_installer_id:
          order.activeAssignment?.status === "WAITING_ADMIN_REVIEW" ? order.activeAssignment.installerId : null,
        install_address: address,
        install_date: order.activeCustomerRequest?.installDate ?? input.installDate ?? null,
        items_memo: order.source?.memo ?? null,
        ...toSimulation(run),
      },
    ];
  });

  return {
    generated_at: now.toISOString(),
    shadow_mode_enabled: await isDispatchShadowModeEnabled(),
    waiting_count: rows.length,
    orders: rows,
    piiDecryptFailures,
  };
}

const MAX_COMPARISON_DAYS = 62;

export type ComparisonRange = { from: Date; to: Date };

/** from/to: YYYY-MM-DD (Asia/Seoul, 양 끝 포함). 시범 계산 시각 기준. */
export function parseComparisonRange(params: URLSearchParams): ComparisonRange | { error: string } {
  const fromRaw = params.get("from");
  const toRaw = params.get("to");
  if (!fromRaw || !toRaw) return { error: "from, to (YYYY-MM-DD) 가 필요합니다." };
  const from = kstDate(fromRaw, false);
  const to = kstDate(toRaw, true);
  if (!from || !to) return { error: "날짜 형식은 YYYY-MM-DD 입니다." };
  if (from > to) return { error: "from 이 to 보다 늦습니다." };
  if (to.getTime() - from.getTime() > MAX_COMPARISON_DAYS * 86_400_000) {
    return { error: `기간은 최대 ${MAX_COMPARISON_DAYS}일입니다.` };
  }
  return { from, to };
}

function kstDate(value: string, endOfDay: boolean): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+09:00`);
  const roundTrip = new Date(date.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  return roundTrip === value ? date : null;
}

type ShadowComparisonSnapshot = {
  suggestedInstallerId?: string | null;
  matched?: boolean;
  mismatchReason?: string | null;
};

/**
 * 기간 안에 시범 계산된 주문마다:
 * - simulation: 시스템 추천(1순위·상위 3명)
 * - human: 시범 계산 뒤 관리자가 처음 배정한 기사, 고른 이유
 * - final: 지금 맡고 있는 기사와 주문 상태 (거절·재배정 뒤 결과)
 */
export async function fetchDispatchShadowComparison({ from, to }: ComparisonRange) {
  const runs = (await prisma.installationInstallerCandidateRun.findMany({
    where: { assignmentSource: "SHADOW", createdAt: { gte: from, lte: to } },
    orderBy: { createdAt: "asc" },
    select: SHADOW_RUN_SELECT,
  })) as ShadowRunRow[];
  const runByOrder = latestRunByOrder(runs);
  const orderIds = [...runByOrder.keys()];

  const [orders, attempts] = await Promise.all([
    prisma.installationOrder.findMany({
      where: { id: { in: orderIds } },
      select: {
        id: true,
        status: true,
        agentProxy: true,
        partnerId: true,
        currentInstallerId: true,
        currentInstaller: { select: { name: true, branch: true } },
        source: { select: { orderNumbers: true, externalOrderNo: true, channel: true, memo: true } },
      },
    }),
    prisma.installationInstallerAssignmentAttempt.findMany({
      where: { installationOrderId: { in: orderIds } },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        installationOrderId: true,
        installerId: true,
        installer: { select: { name: true, branch: true } },
        assignmentSource: true,
        status: true,
        selectionSnapshot: true,
        approvedByAdminId: true,
        createdAt: true,
        acceptedAt: true,
      },
    }),
  ]);
  const orderById = new Map(orders.map((order) => [order.id, order]));

  const rows = orderIds.map((orderId) => {
    const run = runByOrder.get(orderId)!;
    const order = orderById.get(orderId);
    const simulation = toSimulation(run);
    const input = toSnapshot(run.inputSnapshot);
    const after = attempts.filter(
      (attempt) => attempt.installationOrderId === orderId && attempt.createdAt >= run.createdAt,
    );
    // 승인 전 시스템 배정은 건너뛴다 — 승인했거나 다른 기사로 직접 배정한 첫 배정이 사람의 결정.
    const human = after.find((attempt) => !isSystemProposedAttempt(attempt)) ?? null;
    const pendingProposal = human ? null : after.find(isSystemProposedAttempt) ?? null;
    const snapshot = (human?.selectionSnapshot ?? {}) as { shadow?: ShadowComparisonSnapshot; manualReason?: string | null };
    const suggestedId = simulation.suggested?.installer_id ?? null;
    const mismatchReason = normalizeShadowMismatchReason(snapshot.shadow?.mismatchReason);
    const accepted = after.find((attempt) => attempt.acceptedAt) ?? null;
    return {
      order_id: orderId,
      order_number: orderNumberOf(order?.source ?? null),
      channel: order?.source?.channel ?? null,
      install_address: input.installAddress ?? null,
      install_date: input.installDate ?? null,
      items_memo: order?.source?.memo ?? null,
      simulation,
      human: human
        ? {
            assignment_id: human.id,
            assigned_at: human.createdAt.toISOString(),
            assignment_source: human.assignmentSource,
            // APPROVED_SUGGESTION = 시스템 배정을 승인, ASSIGNED = 관리자가 직접 배정
            decision: human.approvedByAdminId ? "APPROVED_SUGGESTION" : "ASSIGNED",
            installer_id: human.installerId,
            installer_name: human.installer.name,
            installer_branch: human.installer.branch,
            // 추천 기사와 같은지. 추천이 없던 주문은 null.
            matched_suggestion: suggestedId ? human.installerId === suggestedId : null,
            // 사람이 고른 기사가 이번 시범 계산의 전체 후보 중 몇 번째였는지 (1부터). 후보에 없으면 null.
            candidate_rank: run.candidates.find((candidate) => candidate.installerId === human.installerId)?.rank ?? null,
            mismatch_reason: mismatchReason,
            mismatch_reason_label: mismatchReason ? SHADOW_MISMATCH_REASONS[mismatchReason] : null,
            manual_note: snapshot.manualReason ?? null,
            attempt_status: human.status,
          }
        : null,
      // 시스템 배정이 아직 승인 대기 중이면 그 기사 (사람의 결정 전)
      pending_approval_installer_id: pendingProposal?.status === "WAITING_ADMIN_REVIEW" ? pendingProposal.installerId : null,
      final: {
        order_status: order?.status ?? null,
        installer_id: order?.currentInstallerId ?? null,
        installer_name: order?.currentInstaller?.name ?? null,
        accepted_installer_id: accepted?.installerId ?? null,
        agent_proxy: order?.agentProxy ?? false,
        moved_to_partner: Boolean(order?.partnerId),
        request_count_after_simulation: after.length,
      },
    };
  });

  return { from: from.toISOString(), to: to.toISOString(), summary: summarize(rows), orders: rows };
}

type SummaryRow = {
  simulation: { suggested: unknown; no_suggestion_reason: string | null };
  human: { matched_suggestion: boolean | null; mismatch_reason: string | null } | null;
};

export function summarize(rows: SummaryRow[]) {
  const withSuggestion = rows.filter((row) => row.simulation.suggested);
  const decided = withSuggestion.filter((row) => row.human);
  const matched = decided.filter((row) => row.human?.matched_suggestion);
  const mismatchReasons: Record<string, number> = {};
  for (const row of decided) {
    if (row.human?.matched_suggestion) continue;
    const key = row.human?.mismatch_reason ?? "UNSPECIFIED";
    mismatchReasons[key] = (mismatchReasons[key] ?? 0) + 1;
  }
  const noSuggestionReasons: Record<string, number> = {};
  for (const row of rows) {
    if (row.simulation.suggested) continue;
    const key = row.simulation.no_suggestion_reason ?? "UNKNOWN";
    noSuggestionReasons[key] = (noSuggestionReasons[key] ?? 0) + 1;
  }
  return {
    simulated_orders: rows.length,
    with_suggestion: withSuggestion.length,
    without_suggestion: rows.length - withSuggestion.length,
    human_assigned_with_suggestion: decided.length,
    matched: matched.length,
    // 추천이 있었고 관리자가 배정한 건 중 추천과 같은 기사를 고른 비율
    match_rate: decided.length > 0 ? Number((matched.length / decided.length).toFixed(3)) : null,
    mismatch_reasons: mismatchReasons,
    no_suggestion_reasons: noSuggestionReasons,
  };
}
