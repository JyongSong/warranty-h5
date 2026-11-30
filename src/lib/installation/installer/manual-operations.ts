import { createHash, randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { getInstallerContact } from "@/lib/installation/installer/source";
import { findBestMatchingInstallers } from "@/lib/installation/installer/matcher";
import { createInstallationIssue } from "@/lib/installation/orders/issues/create";
import { fillPendingCustomerRequestFromSourceOrder } from "@/lib/installation/customer/fallback";
import { sendAssignmentPushToInstaller } from "@/lib/installer/devices";
import { sendSms } from "@/lib/sms";
import {
  buildInstallerAssignmentRequestSmsContent,
  toInstallationNotificationAlimtalkFields,
} from "@/lib/installation/notifications/sms-content";
import { getSmsLinkBaseUrl } from "@/lib/installation/notifications/sms-link-base-url";
import { inferDispatchRequirementFromMemo } from "@/lib/installation/orders/source/source-items";
import type { ShadowMismatchReason } from "@/lib/installation/installer/shadow-mode";
import {
  INSTALLATION_ORDER_STATUSES,
  transitionInstallationOrderStatus,
} from "@/lib/installation/orders/status";
import {
  decryptNullablePii,
  encryptNullablePii,
  hmacPii,
  normalizePhone11,
} from "@/lib/piiCrypto";

const IN_PROGRESS_ASSIGNMENT_STATUSES = [
  "WAITING_ADMIN_REVIEW",
  "WAITING_INSTALLER_RESPONSE",
  "INSTALLER_ACCEPTED",
  "SYSTEM_SMS_RETRY_PENDING",
] as const;

type AdminOperationOptions = {
  adminId: string;
  now?: Date;
};

type ManualAssignmentOptions = AdminOperationOptions & {
  installerId: string;
  manualReason?: string | null;
  /** 시범 기간: 시스템 추천과 다른 기사를 고른 이유 (shadow-mode.ts SHADOW_MISMATCH_REASONS 키). 비교 기록용. */
  shadowMismatchReason?: ShadowMismatchReason | null;
  baseUrl?: string;
  tokenFactory?: () => string;
  /**
   * 총판 대행 배정. 주문에 대행 표시를 하고, 지역·능력 조건을 보지 않는다
   * (담당 기사가 없는 지역이라 총판이 현지 기사를 찾는다). 일반 배정·재배정은 대행 표시를 푼다.
   */
  agentProxy?: boolean;
};

export const AGENT_PROXY_MANUAL_REASON = "총판 대행";

type AgentProxyAssignmentOptions = AdminOperationOptions & {
  baseUrl?: string;
  tokenFactory?: () => string;
};

/** 총판 대행을 받는 계정. 지금은 한 명만 둔다 — 없거나 여럿이면 배정하지 않는다. */
export async function findAgentInstaller(): Promise<{ id: string; name: string; branch: string | null } | null> {
  const agents = await prisma.installer.findMany({
    where: { isAgent: true, active: true },
    select: { id: true, name: true, branch: true },
    take: 2,
  });
  return agents.length === 1 ? agents[0] : null;
}

/**
 * 담당 기사가 없는 지역 주문을 총판 계정에 보낸다.
 * 기사가 아직 없으면 직접 지정처럼, 이미 기사가 있으면(응답 대기·수락) 재배정처럼 처리한다.
 */
export async function assignInstallationOrderToAgent(orderId: string, options: AgentProxyAssignmentOptions) {
  const agent = await findAgentInstaller();
  if (!agent) throw new InstallationManualOperationError("AGENT_NOT_CONFIGURED");

  const order = await prisma.installationOrder.findUnique({
    where: { id: orderId },
    select: { status: true, currentInstallerId: true, partnerId: true, agentProxy: true },
  });
  if (!order) throw new InstallationManualOperationError("ORDER_NOT_FOUND");
  if (order.agentProxy && order.currentInstallerId === agent.id) {
    throw new InstallationManualOperationError("ALREADY_AGENT_PROXY");
  }

  const reassign = canReassignInstallerFromOrder(order);
  const { result, previousInstallerId } = await createManualAssignmentAttempt(
    orderId,
    { ...options, installerId: agent.id, manualReason: AGENT_PROXY_MANUAL_REASON, agentProxy: true },
    reassign ? "REASSIGN" : "ASSIGN",
  );
  if (previousInstallerId) await notifyInstallerOfReassignment(previousInstallerId);
  return result;
}

type ReassignmentOptions = Omit<ManualAssignmentOptions, "manualReason"> & {
  reason: string;
};

type CancelOrderOptions = AdminOperationOptions & {
  reason: string;
};

type ManualOrder = {
  id: string;
  status: string;
  hasOpenIssue?: boolean;
  source?: {
    memo: string | null;
  } | null;
  activeCustomerRequestId: string | null;
  activeAssignmentId: string | null;
  currentInstallerId?: string | null;
  partnerId?: string | null;
  customerRequests?: Array<{
    installAddressEncrypted: string | null;
    installAddress1Encrypted: string | null;
    installDate: string | null;
    fallbackUsed?: boolean;
    status?: string;
  }>;
};

type ManualAssignment = {
  id: string;
  status: string;
  assignmentSource: string;
  selectionSnapshot?: unknown;
};

export async function createManualInstallerAssignment(orderId: string, options: ManualAssignmentOptions) {
  const { result } = await createManualAssignmentAttempt(orderId, options, "ASSIGN");
  return result;
}

// 기사가 이미 수락했거나 응답 대기 중인 주문을 다른 기사에게 다시 보낸다.
// 새 기사도 수락해야 배정이 확정되고, 이전 기사에게는 배정 취소를 알린다.
export async function reassignInstallationOrderInstaller(
  orderId: string,
  { reason, ...options }: ReassignmentOptions,
) {
  const normalizedReason = reason.trim();
  if (!normalizedReason) {
    throw new InstallationManualOperationError("REASSIGNMENT_REASON_REQUIRED");
  }

  const { result, previousInstallerId } = await createManualAssignmentAttempt(
    orderId,
    { ...options, manualReason: normalizedReason },
    "REASSIGN",
  );
  if (previousInstallerId) {
    await notifyInstallerOfReassignment(previousInstallerId);
  }
  return result;
}

async function notifyInstallerOfReassignment(installerId: string) {
  try {
    await sendAssignmentPushToInstaller(installerId, {
      title: "설치 배정이 취소되었습니다",
      body: "본사에서 다른 기사님께 재배정했습니다.",
    });
  } catch (error) {
    console.error("[installation/reassign-push]", error);
  }

  try {
    const installer = await prisma.installer.findUnique({
      where: { id: installerId },
      select: { phone: true },
    });
    if (installer?.phone) {
      await sendSms(
        installer.phone,
        "[Aqara 기사] 설치 배정이 취소되었습니다.\n본사에서 다른 기사님께 재배정했습니다. 해당 건은 방문하지 않으셔도 됩니다.",
      );
    }
  } catch (error) {
    console.error("[installation/reassign-sms]", error);
  }
}

async function createManualAssignmentAttempt(
  orderId: string,
  {
    installerId,
    manualReason,
    adminId,
    now = new Date(),
    baseUrl,
    tokenFactory = createInstallerResponseToken,
    agentProxy = false,
    shadowMismatchReason = null,
  }: ManualAssignmentOptions,
  mode: "ASSIGN" | "REASSIGN",
) {
  return prisma.$transaction(async (tx) => {
    const loadOrder = () => tx.installationOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        hasOpenIssue: true,
        source: {
          select: {
            memo: true,
          },
        },
        activeCustomerRequestId: true,
        activeAssignmentId: true,
        currentInstallerId: true,
        partnerId: true,
        customerRequests: {
          where: {
            status: { in: ["SUBMITTED", "FALLBACK_USED"] },
          },
          orderBy: { updatedAt: "desc" },
          take: 1,
          select: {
            installAddressEncrypted: true,
            installAddress1Encrypted: true,
            installDate: true,
            fallbackUsed: true,
            status: true,
          },
        },
      },
    });
    let order = await loadOrder();

    // 고객 입력 대기 건(입력 미제출로 예외가 난 건 포함)은 주문 배송지·연락처로
    // 고객 요청을 채운 뒤 기사를 지정한다. 일정은 기사가 고객과 통화해 정한다.
    if (mode === "ASSIGN" && order?.status === INSTALLATION_ORDER_STATUSES.WAITING_CUSTOMER_INPUT) {
      const prepared = await fillPendingCustomerRequestFromSourceOrder(tx as never, orderId, { now, adminId });
      if (!prepared.ok) {
        throw new InstallationManualOperationError(
          `SOURCE_ORDER_INSUFFICIENT: ${prepared.missingReasons.join(", ")}`,
        );
      }
      order = await loadOrder();
    }

    if (!order) {
      throw new InstallationManualOperationError("ORDER_NOT_FOUND");
    }

    const typedOrder = order as ManualOrder;
    const isReassign = mode === "REASSIGN";
    if (isReassign) {
      if (!canReassignInstallerFromOrder(typedOrder)) {
        throw new InstallationManualOperationError("ORDER_NOT_REASSIGNABLE");
      }
      if (typedOrder.currentInstallerId === installerId) {
        throw new InstallationManualOperationError("REASSIGNMENT_SAME_INSTALLER");
      }
    } else if (!canCreateManualAssignmentFromOrder(typedOrder)) {
      throw new InstallationManualOperationError("ORDER_NOT_MANUAL_ASSIGNABLE");
    }
    const activeAssignment = await findActiveAssignmentForManualOperation(
      tx as never,
      typedOrder.activeAssignmentId,
    );
    if (
      activeAssignment &&
      !isReassign &&
      !canOverrideActiveAssignmentForManualAssignment(typedOrder, activeAssignment)
    ) {
      throw new InstallationManualOperationError("ORDER_ALREADY_HAS_ACTIVE_ASSIGNMENT");
    }
    const installer = await getInstallerContact(installerId, tx as never);
    if (!installer?.phone) {
      throw new InstallationManualOperationError("INSTALLER_PHONE_NOT_FOUND");
    }
    if (agentProxy) {
      if (installer.active === false) throw new InstallationManualOperationError("INSTALLER_NOT_ACTIVE");
    } else {
      validateManualInstallerEligibility(typedOrder, installer);
    }
    const normalizedManualReason = manualReason?.trim() || null;
    const installAddress = decryptNullablePii(typedOrder.customerRequests?.[0]?.installAddressEncrypted);
    const regionMatched = isInstallerRegionMatched(installAddress, installer);
    if (!regionMatched && !normalizedManualReason) {
      throw new InstallationManualOperationError("MANUAL_ASSIGNMENT_REASON_REQUIRED");
    }

    // 재배정은 이전에 거절했거나 교체된 기사에게 다시 보내는 경우도 있어 중복 검사를 건너뛴다.
    // 직접 지정도 이전 요청이 끝난 기사(무응답·거절·교체·발송 실패)에게는 다시 보낼 수 있고,
    // 아직 진행 중인 요청이 있는 기사만 막는다.
    const duplicateAssignment = isReassign
      ? null
      : await tx.installationInstallerAssignmentAttempt.findFirst({
          where: {
            installationOrderId: orderId,
            installerId,
            status: { in: [...IN_PROGRESS_ASSIGNMENT_STATUSES] },
          },
          select: { id: true },
        });
    if (duplicateAssignment) {
      throw new InstallationManualOperationError("DUPLICATE_INSTALLER_REQUEST");
    }

    if (activeAssignment) {
      await tx.installationInstallerAssignmentAttempt.update({
        where: { id: activeAssignment.id },
        data: {
          status: "ADMIN_MANUAL_OVERRIDDEN",
          cancelledByAdminId: adminId,
          selectionSnapshot: {
            ...toRecord(activeAssignment.selectionSnapshot),
            manualOverride: {
              adminId,
              reason: normalizedManualReason,
              overriddenAt: now.toISOString(),
              ...(isReassign ? { reassignedToInstallerId: installerId } : {}),
            },
          },
        },
      });
    }

    const shadowComparison = await loadShadowComparison(tx as never, orderId, installerId, shadowMismatchReason);

    const existingCount = await tx.installationInstallerAssignmentAttempt.count({
      where: { installationOrderId: orderId },
    });
    const token = tokenFactory();
    const assignment = await tx.installationInstallerAssignmentAttempt.create({
      data: {
        installationOrderId: orderId,
        customerRequestId: typedOrder.activeCustomerRequestId,
        installerId,
        assignmentNumber: existingCount + 1,
        assignmentSource: "MANUAL_DIRECT",
        matchTier: regionMatched ? "EXACT_DISTRICT" : "NOT_MATCHED",
        candidateRank: null,
        selectionSnapshot: {
          createdByAdminId: adminId,
          manualReason: normalizedManualReason,
          regionMatched,
          ...(shadowComparison ? { shadow: shadowComparison } : {}),
        },
        createdByAdminId: adminId,
        installerTokenHash: hashInstallerToken(token),
        installerTokenExpiresAt: null,
        installerNotifiedAt: null,
        status: "WAITING_INSTALLER_RESPONSE",
      },
    });
    const responseUrl = `${stripTrailingSlash(baseUrl ?? getSmsLinkBaseUrl())}/i/i/${encodeURIComponent(token)}`;
    const customerRequest = typedOrder.customerRequests?.[0] ?? null;
    const smsContent = buildInstallerAssignmentRequestSmsContent({
      addressMain: decryptNullablePii(customerRequest?.installAddress1Encrypted),
      installDate: customerRequest?.installDate ?? null,
      responseUrl,
    });
    const normalizedInstallerPhone = normalizePhone11(installer.phone);

    await tx.installationNotification.upsert({
      where: { idempotencyKey: `installer-assignment-request:${assignment.id}` },
      create: {
        installationOrderId: orderId,
        customerRequestId: typedOrder.activeCustomerRequestId,
        assignmentAttemptId: assignment.id,
        smsType: "INSTALLER_ASSIGNMENT_REQUEST",
        recipientType: "INSTALLER",
        recipientPhoneEncrypted: encryptNullablePii(normalizedInstallerPhone),
        recipientPhoneHash: hmacPii(normalizedInstallerPhone),
        smsTemplateKey: smsContent.templateKey,
        ...toInstallationNotificationAlimtalkFields(smsContent),
        smsBody: smsContent.text,
        provider: "solapi",
        status: "PENDING",
        idempotencyKey: `installer-assignment-request:${assignment.id}`,
      },
      update: {},
    });

    await transitionInstallationOrderStatus(
      orderId,
      INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE,
      {
        now,
        orderData: {
          activeAssignmentId: assignment.id,
          currentInstallerId: installerId,
          agentProxy,
          agentProxyAssignedAt: agentProxy ? now : null,
        },
        event: {
          eventType: isReassign ? "ADMIN_REASSIGNED_INSTALLER" : "MANUAL_ASSIGNMENT_CREATED",
          actorType: "ADMIN",
          actorId: adminId,
          ...(isReassign ? { reason: normalizedManualReason } : {}),
          metadata: {
            assignmentId: assignment.id,
            customerRequestId: typedOrder.activeCustomerRequestId,
            installerId,
            manualReason: normalizedManualReason,
            regionMatched,
            ...(shadowComparison ? { shadow: shadowComparison } : {}),
            ...(agentProxy ? { agentProxy: true } : {}),
            ...(isReassign
              ? {
                  previousInstallerId: typedOrder.currentInstallerId ?? null,
                  previousAssignmentId: typedOrder.activeAssignmentId,
                }
              : {}),
          },
        },
      },
      tx as never,
    );

    return {
      result: {
        assignmentId: assignment.id,
        status: INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE,
        activeAttempt: {
          id: assignment.id,
          assignmentType: "MANUAL_DIRECT",
          assignmentStatus: "WAITING_INSTALLER_RESPONSE",
          smsRetryPending: false,
        },
      },
      previousInstallerId: isReassign ? typedOrder.currentInstallerId ?? null : null,
    };
  });
}

function canReassignInstallerFromOrder(
  order: Pick<ManualOrder, "status" | "currentInstallerId" | "partnerId">,
) {
  // 협력사(PL) 배정 건은 협력사 패널의 자사 전환으로 처리한다.
  if (order.partnerId) return false;
  return (
    (order.status === INSTALLATION_ORDER_STATUSES.INSTALLER_ASSIGNED ||
      order.status === INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE) &&
    Boolean(order.currentInstallerId)
  );
}

/**
 * 시범 기간 비교 기록: 이 주문의 가장 최근 SHADOW 후보 기록에서 시스템이 고른 기사와
 * 관리자가 고른 기사를 나란히 남긴다. SHADOW 기록이 없는 주문(시범 기간 전 등)은 null.
 * 같은 기사를 골랐으면 이유는 남기지 않는다.
 */
async function loadShadowComparison(
  tx: {
    installationInstallerCandidateRun?: {
      findFirst: (args: unknown) => Promise<{
        id: string;
        reasonCode: string | null;
        candidates: Array<{ installerId: string }>;
      } | null>;
    };
  },
  orderId: string,
  installerId: string,
  mismatchReason: ShadowMismatchReason | null,
) {
  if (!tx.installationInstallerCandidateRun) return null;
  const run = await tx.installationInstallerCandidateRun.findFirst({
    where: { installationOrderId: orderId, assignmentSource: "SHADOW" },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      reasonCode: true,
      candidates: {
        where: { isAutoRequestCandidate: true },
        take: 1,
        select: { installerId: true },
      },
    },
  });
  if (!run) return null;
  const suggestedInstallerId = run.candidates[0]?.installerId ?? null;
  const matched = suggestedInstallerId === installerId;
  return {
    candidateRunId: run.id,
    suggestedInstallerId,
    noSuggestionReason: suggestedInstallerId ? null : run.reasonCode,
    matched,
    mismatchReason: matched || !suggestedInstallerId ? null : mismatchReason,
  };
}

function canCreateManualAssignmentFromOrder(
  order: Pick<ManualOrder, "status" | "hasOpenIssue" | "customerRequests">,
) {
  if (
    order.status === INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION ||
    order.status === INSTALLATION_ORDER_STATUSES.WAITING_ADMIN_REVIEW
  ) {
    return true;
  }

  return (
    (Boolean(order.hasOpenIssue) || hasFallbackCustomerRequest(order)) &&
    canSwitchToManualRequiredFromStatus(order.status)
  );
}

function hasFallbackCustomerRequest(order: Pick<ManualOrder, "customerRequests">) {
  return Boolean(
    order.customerRequests?.some(
      (request) => request.fallbackUsed || request.status === "FALLBACK_USED",
    ),
  );
}

function canOverrideActiveAssignmentForManualAssignment(
  order: Pick<ManualOrder, "status">,
  assignment: ManualAssignment,
) {
  return (
    order.status === INSTALLATION_ORDER_STATUSES.WAITING_ADMIN_REVIEW &&
    ["AUTO", "ADMIN_RETRY"].includes(assignment.assignmentSource) &&
    assignment.status === "WAITING_ADMIN_REVIEW"
  );
}

function validateManualInstallerEligibility(
  order: ManualOrder,
  installer: {
    active?: boolean;
    capabilities?: string[];
    aqaraAppCapability?: string;
  },
) {
  if (installer.active === false) {
    throw new InstallationManualOperationError("INSTALLER_NOT_ACTIVE");
  }

  const dispatchRequirement = inferDispatchRequirementFromMemo(order.source?.memo);
  const requiredCapabilities = dispatchRequirement.requiredCapabilities;
  const installerCapabilities = new Set(installer.capabilities ?? []);
  if (!requiredCapabilities.every((capability) => installerCapabilities.has(capability))) {
    throw new InstallationManualOperationError("INSTALLER_CAPABILITY_NOT_MATCHED");
  }

  const requiredAqaraCapability = dispatchRequirement.requiredAqaraAppCapability;
  if (!canSupportAqaraAppCapability(installer.aqaraAppCapability ?? "NONE", requiredAqaraCapability)) {
    throw new InstallationManualOperationError("INSTALLER_AQARA_CAPABILITY_NOT_MATCHED");
  }
}

const AQARA_APP_CAPABILITY_RANK: Record<string, number> = {
  NONE: 0,
  DOORLOCK_AND_APP: 1,
  DOORLOCK_AND_APP_AND_HUB: 2,
};

function canSupportAqaraAppCapability(candidate: string, required: string) {
  return (AQARA_APP_CAPABILITY_RANK[candidate] ?? 0) >= (AQARA_APP_CAPABILITY_RANK[required] ?? 0);
}

function isInstallerRegionMatched(
  installAddress: string | null,
  installer: {
    id?: string;
    name?: string;
    branch?: string | null;
    phone?: string;
    region?: string | null;
    coverage?: string | null;
    serviceAreas?: string[];
  },
) {
  if (!installAddress?.trim()) return true;

  return findBestMatchingInstallers(installAddress, [
    {
      businessNumber: installer.id ?? "",
      branchName: installer.branch?.trim() || installer.name || installer.id || "",
      phone: installer.phone ?? "",
      installationRegion: installer.region ?? "",
      possibleRegion:
        installer.serviceAreas && installer.serviceAreas.length > 0
          ? installer.serviceAreas.join(", ")
          : installer.coverage ?? "",
      impossibleRegion: "",
    },
  ]).length > 0;
}

export async function switchInstallationOrderToManualRequired(
  orderId: string,
  { adminId, reason, now = new Date() }: CancelOrderOptions,
) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.installationOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        activeCustomerRequestId: true,
        activeAssignmentId: true,
      },
    });

    if (!order) {
      throw new InstallationManualOperationError("ORDER_NOT_FOUND");
    }

    const typedOrder = order as ManualOrder;
    if (!canSwitchToManualRequiredFromStatus(typedOrder.status)) {
      throw new InstallationManualOperationError("ORDER_NOT_MANUAL_SWITCHABLE");
    }

    const activeAssignment = await findActiveAssignmentForManualOperation(
      tx as never,
      typedOrder.activeAssignmentId,
    );
    const normalizedReason = reason.trim();
    if (
      activeAssignment &&
      ["AUTO", "ADMIN_RETRY"].includes(activeAssignment.assignmentSource) &&
      isActiveAssignmentStatus(activeAssignment.status)
    ) {
      await tx.installationInstallerAssignmentAttempt.update({
        where: { id: activeAssignment.id },
        data: {
          status: "ADMIN_MANUAL_OVERRIDDEN",
          cancelledByAdminId: adminId,
          selectionSnapshot: {
            ...toRecord(activeAssignment.selectionSnapshot),
            manualOverride: {
              adminId,
              reason: normalizedReason,
              overriddenAt: now.toISOString(),
            },
          },
        },
      });
    }

    const attentionStatus = getManualAttentionStatus(typedOrder.status);
    await createInstallationIssue(
      {
        installationOrderId: orderId,
        type: "INSTALLER_NOT_ASSIGNED",
        title: "관리자 수동 처리 필요",
        description: normalizedReason,
        metadata: {
          activeAssignmentId: typedOrder.activeAssignmentId,
          activeCustomerRequestId: typedOrder.activeCustomerRequestId,
        },
        now,
      },
      tx as never,
    );
    await tx.installationOrder.update({
      where: { id: orderId },
      data: {
        activeAssignmentId: null,
        currentInstallerId: null,
      },
    });

    await tx.installationOrderStatusEvent.create({
      data: {
        installationOrderId: orderId,
        fromStatus: attentionStatus,
        toStatus: attentionStatus,
        eventType: "ADMIN_SWITCHED_TO_MANUAL",
        actorType: "ADMIN",
        actorId: adminId,
        reason: normalizedReason,
        metadata: {
          activeAssignmentId: typedOrder.activeAssignmentId,
          activeCustomerRequestId: typedOrder.activeCustomerRequestId,
        },
        createdAt: now,
      },
    });
  });
}

function canSwitchToManualRequiredFromStatus(status: string) {
  const switchableStatuses: readonly string[] = [
    INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION,
    INSTALLATION_ORDER_STATUSES.WAITING_ADMIN_REVIEW,
    INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE,
  ];
  return switchableStatuses.includes(status);
}

function getManualAttentionStatus(status: string) {
  if (
    status === INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION ||
    status === INSTALLATION_ORDER_STATUSES.WAITING_ADMIN_REVIEW ||
    status === INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE
  ) {
    return status;
  }

  return INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION;
}

export async function completeInstallationOrder(
  orderId: string,
  { adminId, reason, now = new Date() }: CancelOrderOptions,
) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.installationOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        activeCustomerRequestId: true,
        activeAssignmentId: true,
      },
    });

    if (!order) {
      throw new InstallationManualOperationError("ORDER_NOT_FOUND");
    }

    const typedOrder = order as ManualOrder;
    if (typedOrder.status !== INSTALLATION_ORDER_STATUSES.INSTALLER_ASSIGNED) {
      throw new InstallationManualOperationError("ORDER_NOT_COMPLETABLE");
    }
    const activeAssignment = await findActiveAssignmentForManualOperation(
      tx as never,
      typedOrder.activeAssignmentId,
    );
    if (activeAssignment && isCompletableAssignmentStatus(activeAssignment.status)) {
      await tx.installationInstallerAssignmentAttempt.update({
        where: { id: activeAssignment.id },
        data: {
          status: "ADMIN_COMPLETED",
        },
      });
    }

    const normalizedReason = reason.trim();
    await transitionInstallationOrderStatus(
      orderId,
      INSTALLATION_ORDER_STATUSES.COMPLETED,
      {
        now,
        orderData: {
          activeAssignmentId: null,
        },
        event: {
          eventType: "ADMIN_COMPLETED_ORDER",
          actorType: "ADMIN",
          actorId: adminId,
          reason: normalizedReason,
          metadata: {
            activeAssignmentId: typedOrder.activeAssignmentId,
            activeCustomerRequestId: typedOrder.activeCustomerRequestId,
          },
        },
      },
      tx as never,
    );
  });
}

export async function cancelInstallationOrder(
  orderId: string,
  { adminId, reason, now = new Date() }: CancelOrderOptions,
) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.installationOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        activeCustomerRequestId: true,
        activeAssignmentId: true,
      },
    });

    if (!order) {
      throw new InstallationManualOperationError("ORDER_NOT_FOUND");
    }

    const typedOrder = order as ManualOrder;
    if (
      typedOrder.status === INSTALLATION_ORDER_STATUSES.COMPLETED ||
      typedOrder.status === INSTALLATION_ORDER_STATUSES.CANCELLED
    ) {
      throw new InstallationManualOperationError("ORDER_NOT_CANCELLABLE");
    }

    const activeAssignment = typedOrder.activeAssignmentId
      ? ((await tx.installationInstallerAssignmentAttempt.findUnique({
          where: { id: typedOrder.activeAssignmentId },
          select: {
            id: true,
            status: true,
            assignmentSource: true,
          },
        })) as ManualAssignment | null)
      : null;
    if (activeAssignment && shouldCancelActiveAssignment(activeAssignment.status)) {
      await tx.installationInstallerAssignmentAttempt.update({
        where: { id: activeAssignment.id },
        data: {
          status: "ADMIN_MANUAL_OVERRIDDEN",
          cancelledByAdminId: adminId,
        },
      });
    }

    if (typedOrder.activeCustomerRequestId) {
      await tx.installationCustomerRequest.update({
        where: { id: typedOrder.activeCustomerRequestId },
        data: { status: "CANCELLED" },
      });
    }

    const normalizedReason = reason.trim();
    await transitionInstallationOrderStatus(
      orderId,
      INSTALLATION_ORDER_STATUSES.CANCELLED,
      {
        now,
        orderData: {
          activeAssignmentId: null,
          currentInstallerId: null,
          cancelledAt: now,
          cancelReason: normalizedReason,
        },
        event: {
          eventType: "ADMIN_CANCELLED_ORDER",
          actorType: "ADMIN",
          actorId: adminId,
          reason: normalizedReason,
          metadata: {
            activeAssignmentId: typedOrder.activeAssignmentId,
            activeCustomerRequestId: typedOrder.activeCustomerRequestId,
          },
        },
      },
      tx as never,
    );
  });
}

function shouldCancelActiveAssignment(status: string) {
  return isActiveAssignmentStatus(status);
}

async function findActiveAssignmentForManualOperation(
  tx: {
    installationInstallerAssignmentAttempt: {
      findUnique: (args: unknown) => Promise<unknown>;
    };
  },
  activeAssignmentId: string | null,
) {
  if (!activeAssignmentId) return null;

  return (await tx.installationInstallerAssignmentAttempt.findUnique({
    where: { id: activeAssignmentId },
    select: {
      id: true,
      status: true,
      assignmentSource: true,
      selectionSnapshot: true,
    },
  })) as ManualAssignment | null;
}

function toRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
}

function isActiveAssignmentStatus(status: string) {
  return ["WAITING_ADMIN_REVIEW", "WAITING_INSTALLER_RESPONSE", "SYSTEM_SMS_RETRY_PENDING"].includes(status);
}

function isCompletableAssignmentStatus(status: string) {
  return isActiveAssignmentStatus(status) || status === "INSTALLER_ACCEPTED";
}

function createInstallerResponseToken() {
  return randomBytes(16).toString("base64url");
}

function hashInstallerToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function stripTrailingSlash(value: string) {
  return value.replace(/\/+$/, "");
}

export class InstallationManualOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstallationManualOperationError";
  }
}
