import { beforeEach, describe, expect, it, vi } from "vitest";

const { findManyRuns, findManyOrders, findManyAttempts, isDispatchShadowModeEnabled } = vi.hoisted(() => ({
  findManyRuns: vi.fn(),
  findManyOrders: vi.fn(),
  findManyAttempts: vi.fn(),
  isDispatchShadowModeEnabled: vi.fn(async () => true),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    installationInstallerCandidateRun: { findMany: findManyRuns },
    installationOrder: { findMany: findManyOrders },
    installationInstallerAssignmentAttempt: { findMany: findManyAttempts },
  },
}));
vi.mock("@/lib/installation/installer/shadow-mode", () => ({ isDispatchShadowModeEnabled }));

import {
  fetchDispatchShadowComparison,
  fetchDispatchShadowSnapshot,
  isDispatchShadowAuthorized,
  parseComparisonRange,
} from "@/lib/installation/dispatch-shadow/report";

const candidate = (installerId: string, rank: number, selected = false) => ({
  installerId,
  rank,
  isAutoRequestCandidate: selected,
  regionTier: "EXACT_DISTRICT",
  monthlyDispatchCount: rank,
  lastRequestedAt: null,
  decisionReason: `EXACT_DISTRICT / ${rank}.0km / 월 ${rank}건`,
  installer: { name: `기사${rank}`, branch: "서울지점" },
});

const shadowRun = {
  id: "run-1",
  installationOrderId: "order-1",
  reasonCode: null,
  createdAt: new Date("2026-12-01T01:00:00.000Z"),
  inputSnapshot: {
    requiredCapabilities: ["DOORLOCK"],
    requiredAqaraAppCapability: "NONE",
    installAddress: "서울 강서구 화곡로63가길 71 101동 202호",
    installDate: "2026-12-05",
    selectionMode: "DISTANCE",
    excludedCount: 1,
    candidateDistances: {
      "installer-1": { meters: 1000, source: "DRIVING" },
      "installer-2": { meters: 2000, source: "STRAIGHT" },
    },
  },
  candidates: [
    candidate("installer-1", 1, true),
    candidate("installer-2", 2),
    candidate("installer-3", 3),
    candidate("installer-4", 4),
  ],
};

const source = { orderNumbers: "ERP-100", externalOrderNo: null, channel: "SELF", memo: "설치비 (K100) x1" };

describe("dispatch shadow report", () => {
  beforeEach(() => {
    findManyRuns.mockReset();
    findManyOrders.mockReset();
    findManyAttempts.mockReset();
    process.env.DISPATCH_SHADOW_API_KEY = "shadow-key";
  });

  it("accepts only the dedicated bearer key", () => {
    expect(isDispatchShadowAuthorized("Bearer shadow-key")).toBe(true);
    expect(isDispatchShadowAuthorized("Bearer other")).toBe(false);
    expect(isDispatchShadowAuthorized(null)).toBe(false);
    delete process.env.DISPATCH_SHADOW_API_KEY;
    expect(isDispatchShadowAuthorized("Bearer ")).toBe(false);
  });

  it("parses a KST date range and rejects bad or too long ranges", () => {
    const range = parseComparisonRange(new URLSearchParams("from=2026-12-01&to=2026-12-07"));
    expect(range).toEqual({
      from: new Date("2026-11-30T15:00:00.000Z"),
      to: new Date("2026-12-07T14:59:59.999Z"),
    });
    expect(parseComparisonRange(new URLSearchParams("from=2026-12-01"))).toHaveProperty("error");
    expect(parseComparisonRange(new URLSearchParams("from=2026-02-31&to=2026-03-01"))).toHaveProperty("error");
    expect(parseComparisonRange(new URLSearchParams("from=2026-12-07&to=2026-12-01"))).toHaveProperty("error");
    expect(parseComparisonRange(new URLSearchParams("from=2026-01-01&to=2026-12-01"))).toHaveProperty("error");
  });

  it("lists orders waiting for an admin with the shadow suggestion and top three candidates", async () => {
    findManyOrders.mockResolvedValue([
      {
        id: "order-1",
        status: "READY_FOR_CANDIDATE_SELECTION",
        statusChangedAt: new Date("2026-12-01T01:00:00.000Z"),
        source,
        activeCustomerRequest: { installAddressEncrypted: null, installDate: "2026-12-05" },
      },
    ]);
    findManyRuns.mockResolvedValue([shadowRun]);

    const result = await fetchDispatchShadowSnapshot(new Date("2026-12-01T02:00:00.000Z"));

    expect(findManyOrders).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          candidateRuns: { some: { assignmentSource: "SHADOW" } },
          OR: [
            { activeAssignmentId: null, hasOpenIssue: true },
            { status: "WAITING_ADMIN_REVIEW", activeAssignment: { status: "WAITING_ADMIN_REVIEW" } },
          ],
        }),
      }),
    );
    expect(result.shadow_mode_enabled).toBe(true);
    expect(result.waiting_count).toBe(1);
    const [order] = result.orders;
    expect(order).toMatchObject({
      order_id: "order-1",
      order_number: "ERP-100",
      waiting_for: "MANUAL_ASSIGN",
      pending_installer_id: null,
      install_address: "서울 강서구 화곡로63가길 71 101동 202호",
      install_date: "2026-12-05",
      selection_mode: "DISTANCE",
      no_suggestion_reason: null,
      excluded_outside_distance_count: 1,
      candidate_count: 4,
      suggested: { installer_id: "installer-1", distance_meters: 1000, distance_source: "DRIVING" },
    });
    expect(order.top_candidates.map((row) => row.installer_id)).toEqual(["installer-1", "installer-2", "installer-3"]);
    expect(order.top_candidates[2].distance_meters).toBeNull();
  });

  it("marks orders sitting in 배정 승인 대기 with the proposed installer", async () => {
    findManyOrders.mockResolvedValue([
      {
        id: "order-1",
        status: "WAITING_ADMIN_REVIEW",
        statusChangedAt: new Date("2026-12-01T01:00:00.000Z"),
        source,
        activeAssignment: { installerId: "installer-1", status: "WAITING_ADMIN_REVIEW" },
        activeCustomerRequest: { installAddressEncrypted: null, installDate: "2026-12-05" },
      },
    ]);
    findManyRuns.mockResolvedValue([shadowRun]);

    const result = await fetchDispatchShadowSnapshot(new Date("2026-12-01T02:00:00.000Z"));

    expect(result.orders[0]).toMatchObject({
      status: "WAITING_ADMIN_REVIEW",
      waiting_for: "APPROVAL",
      pending_installer_id: "installer-1",
      suggested: { installer_id: "installer-1" },
    });
  });

  it("counts an approved system proposal as a match and skips a proposal the admin replaced", async () => {
    const run3 = { ...shadowRun, id: "run-3", installationOrderId: "order-3" };
    const run4 = { ...shadowRun, id: "run-4", installationOrderId: "order-4" };
    const run5 = { ...shadowRun, id: "run-5", installationOrderId: "order-5" };
    findManyRuns.mockResolvedValue([run3, run4, run5]);
    const order = (id: string, status: string, currentInstallerId: string | null) => ({
      id,
      status,
      agentProxy: false,
      partnerId: null,
      currentInstallerId,
      currentInstaller: currentInstallerId ? { name: "기사", branch: null } : null,
      source,
    });
    findManyOrders.mockResolvedValue([
      order("order-3", "WAITING_INSTALLER_RESPONSE", "installer-1"),
      order("order-4", "WAITING_INSTALLER_RESPONSE", "installer-2"),
      order("order-5", "WAITING_ADMIN_REVIEW", "installer-1"),
    ]);
    const attempt = (fields: Record<string, unknown>) => ({
      installer: { name: "기사", branch: null },
      selectionSnapshot: null,
      approvedByAdminId: null,
      acceptedAt: null,
      createdAt: new Date("2026-12-01T01:00:00.000Z"),
      ...fields,
    });
    findManyAttempts.mockResolvedValue([
      // order-3: 추천 기사 배정을 관리자가 승인
      attempt({
        id: "p-3",
        installationOrderId: "order-3",
        installerId: "installer-1",
        assignmentSource: "AUTO",
        status: "WAITING_INSTALLER_RESPONSE",
        approvedByAdminId: "admin-1",
      }),
      // order-4: 추천 배정은 승인 없이 취소되고 관리자가 다른 기사로 직접 배정
      attempt({
        id: "p-4",
        installationOrderId: "order-4",
        installerId: "installer-1",
        assignmentSource: "AUTO",
        status: "CANCELLED",
      }),
      attempt({
        id: "m-4",
        installationOrderId: "order-4",
        installerId: "installer-2",
        assignmentSource: "MANUAL_DIRECT",
        status: "WAITING_INSTALLER_RESPONSE",
        selectionSnapshot: { shadow: { suggestedInstallerId: "installer-1", matched: false, mismatchReason: "CUSTOMER_REQUEST" } },
        createdAt: new Date("2026-12-01T02:00:00.000Z"),
      }),
      // order-5: 아직 승인 대기
      attempt({
        id: "p-5",
        installationOrderId: "order-5",
        installerId: "installer-1",
        assignmentSource: "AUTO",
        status: "WAITING_ADMIN_REVIEW",
      }),
    ]);

    const result = await fetchDispatchShadowComparison({
      from: new Date("2026-11-30T15:00:00.000Z"),
      to: new Date("2026-12-07T14:59:59.999Z"),
    });

    const byId = new Map(result.orders.map((row) => [row.order_id, row]));
    expect(byId.get("order-3")?.human).toMatchObject({
      assignment_id: "p-3",
      decision: "APPROVED_SUGGESTION",
      matched_suggestion: true,
    });
    expect(byId.get("order-3")?.pending_approval_installer_id).toBeNull();
    expect(byId.get("order-4")?.human).toMatchObject({
      assignment_id: "m-4",
      decision: "ASSIGNED",
      matched_suggestion: false,
      mismatch_reason: "CUSTOMER_REQUEST",
    });
    expect(byId.get("order-5")?.human).toBeNull();
    expect(byId.get("order-5")?.pending_approval_installer_id).toBe("installer-1");
    expect(result.summary).toMatchObject({
      simulated_orders: 3,
      human_assigned_with_suggestion: 2,
      matched: 1,
      mismatch_reasons: { CUSTOMER_REQUEST: 1 },
    });
  });

  it("compares the suggestion with the first admin assignment and the final installer", async () => {
    const noSuggestionRun = {
      ...shadowRun,
      id: "run-2",
      installationOrderId: "order-2",
      reasonCode: "NO_CANDIDATE_WITHIN_DISTANCE",
      candidates: [],
    };
    findManyRuns.mockResolvedValue([shadowRun, noSuggestionRun]);
    findManyOrders.mockResolvedValue([
      {
        id: "order-1",
        status: "INSTALLER_ASSIGNED",
        agentProxy: false,
        partnerId: null,
        currentInstallerId: "installer-2",
        currentInstaller: { name: "기사2", branch: "서울지점" },
        source,
      },
      {
        id: "order-2",
        status: "WAITING_INSTALLER_RESPONSE",
        agentProxy: true,
        partnerId: null,
        currentInstallerId: "agent",
        currentInstaller: { name: "총판", branch: null },
        source,
      },
    ]);
    findManyAttempts.mockResolvedValue([
      {
        // 시범 계산 전 요청은 비교에서 뺀다
        id: "old",
        installationOrderId: "order-1",
        installerId: "installer-9",
        installer: { name: "옛기사", branch: null },
        assignmentSource: "AUTO",
        status: "INSTALLER_REJECTED",
        selectionSnapshot: null,
        createdAt: new Date("2026-11-30T01:00:00.000Z"),
        acceptedAt: null,
      },
      {
        id: "a-1",
        installationOrderId: "order-1",
        installerId: "installer-2",
        installer: { name: "기사2", branch: "서울지점" },
        assignmentSource: "MANUAL_DIRECT",
        status: "INSTALLER_ACCEPTED",
        selectionSnapshot: {
          manualReason: "고객이 이 기사 원함",
          shadow: { suggestedInstallerId: "installer-1", matched: false, mismatchReason: "CUSTOMER_REQUEST" },
        },
        createdAt: new Date("2026-12-01T03:00:00.000Z"),
        acceptedAt: new Date("2026-12-01T04:00:00.000Z"),
      },
      {
        id: "a-2",
        installationOrderId: "order-2",
        installerId: "agent",
        installer: { name: "총판", branch: null },
        assignmentSource: "MANUAL_DIRECT",
        status: "WAITING_INSTALLER_RESPONSE",
        selectionSnapshot: { manualReason: "총판 대행", shadow: { suggestedInstallerId: null, matched: false } },
        createdAt: new Date("2026-12-01T03:00:00.000Z"),
        acceptedAt: null,
      },
    ]);

    const result = await fetchDispatchShadowComparison({
      from: new Date("2026-11-30T15:00:00.000Z"),
      to: new Date("2026-12-07T14:59:59.999Z"),
    });

    const order1 = result.orders.find((row) => row.order_id === "order-1")!;
    expect(order1.human).toMatchObject({
      assignment_id: "a-1",
      installer_id: "installer-2",
      matched_suggestion: false,
      candidate_rank: 2,
      mismatch_reason: "CUSTOMER_REQUEST",
      mismatch_reason_label: "고객 지정·요청",
      manual_note: "고객이 이 기사 원함",
    });
    expect(order1.final).toMatchObject({
      order_status: "INSTALLER_ASSIGNED",
      accepted_installer_id: "installer-2",
      request_count_after_simulation: 1,
    });
    const order2 = result.orders.find((row) => row.order_id === "order-2")!;
    expect(order2.simulation.suggested).toBeNull();
    expect(order2.human?.matched_suggestion).toBeNull();
    // 후보 명단에 없는 기사를 고르면 null
    expect(order2.human?.candidate_rank).toBeNull();
    expect(order2.final.agent_proxy).toBe(true);
    expect(result.summary).toEqual({
      simulated_orders: 2,
      with_suggestion: 1,
      without_suggestion: 1,
      human_assigned_with_suggestion: 1,
      matched: 0,
      match_rate: 0,
      mismatch_reasons: { CUSTOMER_REQUEST: 1 },
      no_suggestion_reasons: { NO_CANDIDATE_WITHIN_DISTANCE: 1 },
    });
  });
});
