import { randomBytes, createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import {
  findBestMatchingInstallers,
  type InstallationMatchTier,
} from "@/lib/installation/installer/matcher";
import {
  getInstallerContact,
  listDispatchCandidateInstallers,
  type DispatchCandidateInstaller,
} from "@/lib/installation/installer/source";
import { inferDispatchRequirementFromMemo } from "@/lib/installation/orders/source/source-items";
import {
  INSTALLATION_ORDER_STATUSES,
  transitionInstallationOrderStatus,
} from "@/lib/installation/orders/status";
import { createInstallationIssue } from "@/lib/installation/orders/issues/create";
import {
  buildInstallerAssignmentRequestSmsContent,
  toInstallationNotificationAlimtalkFields,
} from "@/lib/installation/notifications/sms-content";
import { getSmsLinkBaseUrl } from "@/lib/installation/notifications/sms-link-base-url";
import { shouldRouteToPartner } from "@/lib/installation/partner/routing";
import { rankInstallersByDistance } from "@/lib/installation/installer/distance-ranking";
import { preferAppInstallers } from "@/lib/installation/installer/app-priority";
import {
  SHADOW_DISPATCH_ISSUE_TYPE,
  isDispatchShadowModeEnabled,
} from "@/lib/installation/installer/shadow-mode";
import {
  decryptNullablePii,
  encryptNullablePii,
  hmacPii,
  normalizePhone11,
} from "@/lib/piiCrypto";

type DispatchReadyInstallationOrdersOptions = {
  now?: Date;
  limit?: number;
  dispatchWindowDays?: number;
  orderId?: string;
  baseUrl?: string;
  tokenFactory?: () => string;
  /** 시범(그림자) 모드. 비우면 시스템 설정 installation.dispatcher.shadowMode 를 읽는다. */
  shadowMode?: boolean;
};

type AdminRetryInstallationOrderOptions = {
  adminId: string;
  reason: string;
  now?: Date;
  baseUrl?: string;
  tokenFactory?: () => string;
};

type ApproveInstallationAssignmentOptions = {
  adminId: string;
  now?: Date;
  baseUrl?: string;
  tokenFactory?: () => string;
};

type AssignmentDispatchResult = {
  assignmentId: string | null;
  status:
    | "READY_FOR_CANDIDATE_SELECTION"
    | "WAITING_ADMIN_REVIEW"
    | "WAITING_INSTALLER_RESPONSE";
  activeAttempt: {
    id: string;
    assignmentType: string;
    assignmentStatus: "WAITING_ADMIN_REVIEW" | "WAITING_INSTALLER_RESPONSE" | "SYSTEM_SMS_RETRY_PENDING";
    smsRetryPending: boolean;
  } | null;
  reasonCode?: string;
};

type ReadyOrder = {
  id: string;
  activeCustomerRequestId: string | null;
  partnerRouting?: string | null;
  source: {
    memo: string | null;
    addressEncrypted: string | null;
  } | null;
  customerRequests: Array<{
    id: string;
    installAddressEncrypted: string | null;
    installAddress1Encrypted: string | null;
    installDate: string | null;
  }>;
};

type AdminRetryOrder = ReadyOrder & {
  status: string;
  hasOpenIssue: boolean;
  activeAssignmentId: string | null;
};

type AssignmentCreationOptions = {
  now: Date;
  baseUrl?: string;
  tokenFactory: () => string;
  assignmentSource: "AUTO" | "ADMIN_RETRY";
  currentOrderStatus?: AssignmentDispatchResult["status"];
  eventType: string;
  actorType: "SYSTEM" | "ADMIN";
  actorId?: string | null;
  reason?: string | null;
  candidateRun?: CandidateRunInput;
  smsContext?: {
    addressMain?: string | null;
    installDate?: string | null;
  };
};

type CandidateRunInput = {
  customerRequestId: string | null;
  assignmentSource: "AUTO" | "ADMIN_RETRY" | "SHADOW";
  reasonCode: string | null;
  requiredCapabilities: string[];
  requiredAqaraAppCapability: string;
  installAddress: string | null;
  installDate: string | null;
  candidates: Array<DispatchCandidateInstaller & { distanceMeters?: number; distanceSource?: "DRIVING" | "STRAIGHT" }>;
  selectedInstallerId?: string | null;
  /** DISTANCE = 거리 기준, REGION = 거리 조회 실패로 지역 기준 */
  selectionMode?: "DISTANCE" | "REGION";
  /** 거리 기준에서 지역은 맞지만 20km 밖이거나 좌표가 없어 빠진 기사 수 */
  excludedCount?: number;
};

export type DispatchReadyInstallationOrdersResult = {
  dispatchedCount: number;
  skippedCount: number;
  failedCount: number;
  /** 시범 모드에서 후보만 기록하고 관리자에게 넘긴 건수 */
  simulatedCount?: number;
};

export async function dispatchReadyInstallationOrders({
  now = new Date(),
  limit = 25,
  dispatchWindowDays = 10,
  orderId,
  baseUrl,
  tokenFactory = createInstallerResponseToken,
  shadowMode,
}: DispatchReadyInstallationOrdersOptions = {}): Promise<DispatchReadyInstallationOrdersResult> {
  const dispatchWindowEnd = toKstDateString(addDays(now, dispatchWindowDays));
  const orders = await prisma.installationOrder.findMany({
    where: {
      ...(orderId ? { id: orderId } : {}),
      status: INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION,
      activeAssignmentId: null,
      hasOpenIssue: false,
      customerRequests: {
        some: {
          status: { in: ["SUBMITTED", "FALLBACK_USED"] },
          // 주문 정보로 폴백했는데 납기일을 쓸 수 없던 건은 날짜 없이 배정한다.
          OR: [
            { installDate: { lte: dispatchWindowEnd } },
            { status: "FALLBACK_USED", installDate: null },
          ],
        },
      },
    },
    orderBy: { statusChangedAt: "asc" },
    take: limit,
    select: {
      id: true,
      activeCustomerRequestId: true,
      partnerRouting: true,
      source: {
        select: {
          memo: true,
          addressEncrypted: true,
        },
      },
      customerRequests: {
        where: {
          status: { in: ["SUBMITTED", "FALLBACK_USED"] },
          // 주문 정보로 폴백했는데 납기일을 쓸 수 없던 건은 날짜 없이 배정한다.
          OR: [
            { installDate: { lte: dispatchWindowEnd } },
            { status: "FALLBACK_USED", installDate: null },
          ],
        },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          installAddressEncrypted: true,
          installAddress1Encrypted: true,
          installDate: true,
        },
      },
    },
  });

  if (orderId && orders.length === 0) {
    const skipped = await recordSkippedAutoRequestCandidateRun(orderId, now);
    if (skipped) {
      return { dispatchedCount: 0, skippedCount: 1, failedCount: 0 };
    }
  }

  let dispatchedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let simulatedCount = 0;
  // 시범 모드: 후보 계산·기록은 그대로 하고 배정 요청만 보내지 않는다. 기록 출처는 SHADOW.
  const shadow = orders.length > 0 ? (shadowMode ?? (await isDispatchShadowModeEnabled())) : false;
  const runSource = shadow ? "SHADOW" : "AUTO";
  for (const order of orders as ReadyOrder[]) {
    // 협력사(PL) 대상 건은 assignReadyOrdersToPartner 가 먼저 가져간다. 그 단계가
    // 실패했거나 협력사가 꺼져 있어도 자사 도어락 기사에게 보내지 않는다.
    // 고객 입력 직후처럼 orderId 로 바로 부를 때도 같다 — 예전에는 이 경우를 건너뛰어,
    // 도어락 없는 PL 건이 「품목 요구사항 미확인」 예외로 막혀 협력사 자동 배정을 못 탔다.
    // 다음 cron(5분 이내)의 협력사 단계가 가져간다. 자사 기사로 보내려면 partnerRouting=INHOUSE.
    if (shouldRouteToPartner({ memo: order.source?.memo, partnerRouting: order.partnerRouting })) {
      skippedCount += 1;
      continue;
    }
    try {
    const customerRequest = getActiveCustomerRequest(order);
    const installAddress = decryptNullablePii(customerRequest?.installAddressEncrypted);
    if (!installAddress) {
      const productRequirement = getDispatchRequirement(order);
      await markNoCandidateFound(order.id, customerRequest?.id ?? null, "설치 주소가 없어 후보를 선정할 수 없습니다.", now, {
        customerRequestId: customerRequest?.id ?? null,
        assignmentSource: runSource,
        reasonCode: "UNPARSABLE_INSTALL_ADDRESS",
        requiredCapabilities: productRequirement.requiredCapabilities,
        requiredAqaraAppCapability: productRequirement.requiredAqaraAppCapability,
        installAddress,
        installDate: customerRequest?.installDate ?? null,
        candidates: [],
      });
      skippedCount += 1;
      continue;
    }

    const productRequirement = getDispatchRequirement(order);
    const addressMain =
      decryptNullablePii(customerRequest.installAddress1Encrypted) ??
      decryptNullablePii(order.source?.addressEncrypted);
    if (!productRequirement.itemCode) {
      await markUnmappedProductRequirement(order.id, customerRequest.id, now, {
        customerRequestId: customerRequest.id,
        assignmentSource: runSource,
        reasonCode: "ORDER_PRODUCT_REQUIREMENT_UNMAPPED",
        requiredCapabilities: [],
        requiredAqaraAppCapability: productRequirement.requiredAqaraAppCapability,
        installAddress,
        installDate: customerRequest.installDate,
        candidates: [],
      });
      skippedCount += 1;
      continue;
    }

    const requiredCapabilities = productRequirement.requiredCapabilities;
    const requiredAqaraAppCapability = productRequirement.requiredAqaraAppCapability;
    const installers = await listDispatchCandidateInstallers({
      requiredCapabilities,
      requiredAqaraAppCapability,
    });
    const selection = await selectDispatchCandidates(installAddress, installers);
    const candidates = selection.candidates;
    const candidate = candidates[0];
    // 거리 기준: 지역이 맞고 20km 안에 있는 기사가 있을 때만 자동 후보로 올린다. 없으면 관리자에게 넘긴다.
    if (selection.mode === "DISTANCE" && !candidate) {
      await markNoCandidateFound(
        order.id,
        customerRequest.id,
        selection.excludedCount > 0
          ? `20km 안에 담당 가능한 기사가 없습니다 (지역은 맞지만 20km 밖이거나 좌표 없는 기사 ${selection.excludedCount}명). 관리자 확인이 필요합니다.`
          : "조건에 맞는 후보 기사가 없습니다.",
        now,
        {
          customerRequestId: customerRequest.id,
          assignmentSource: runSource,
          reasonCode:
            selection.excludedCount > 0
              ? "NO_CANDIDATE_WITHIN_DISTANCE"
              : installers.length === 0
                ? "NO_CAPABILITY_MATCH"
                : "NO_REGION_MATCH",
          requiredCapabilities,
          requiredAqaraAppCapability,
          installAddress,
          installDate: customerRequest.installDate,
          candidates: [],
          selectionMode: selection.mode,
          excludedCount: selection.excludedCount,
        },
      );
      skippedCount += 1;
      continue;
    }
    // (거리를 못 구한 경우의 기존 규칙) 그 시·군·구를 실제로 담당하는 기사(EXACT_DISTRICT)가 있을 때만 자동으로 배차한다.
    // 도 단위만 걸치는 광역 후보(REGION_ONLY)밖에 없다면 그 지역에 담당 기사가
    // 없다는 뜻이므로, 멀리 있는 사람에게 조용히 넘기지 않고 관리자에게 넘긴다.
    // 후보 목록 자체는 candidateRun 에 그대로 남겨서 관리자가 보고 고를 수 있게 한다.
    // 거리 기준(DISTANCE)에서는 광역 담당이라도 20km 안이면 정식 후보이므로 이 규칙을 쓰지 않는다.
    if (!candidate || (selection.mode !== "DISTANCE" && candidate.matchTier !== "EXACT_DISTRICT")) {
      const onlyRegionMatch = Boolean(candidate);
      await markNoCandidateFound(
        order.id,
        customerRequest.id,
        onlyRegionMatch
          ? "해당 시·군·구를 담당하는 기사가 없습니다. 광역 담당 기사만 있어 관리자 확인이 필요합니다."
          : "조건에 맞는 후보 기사가 없습니다.",
        now,
        {
          customerRequestId: customerRequest.id,
          assignmentSource: runSource,
          reasonCode: onlyRegionMatch
            ? "ONLY_REGION_MATCH"
            : installers.length === 0
              ? "NO_CAPABILITY_MATCH"
              : "NO_REGION_MATCH",
          requiredCapabilities,
          requiredAqaraAppCapability,
          installAddress,
          installDate: customerRequest.installDate,
          candidates,
          selectionMode: selection.mode,
          excludedCount: selection.excludedCount,
        },
      );
      skippedCount += 1;
      continue;
    }

    if (shadow) {
      await markShadowDispatch(order.id, customerRequest.id, candidate, now, {
        customerRequestId: customerRequest.id,
        assignmentSource: "SHADOW",
        reasonCode: null,
        requiredCapabilities,
        requiredAqaraAppCapability,
        installAddress,
        installDate: customerRequest.installDate,
        candidates,
        selectedInstallerId: candidate.businessNumber,
        selectionMode: selection.mode,
        excludedCount: selection.excludedCount,
      });
      simulatedCount += 1;
      continue;
    }

    const result = await createWaitingInstallerResponseAssignment(order.id, customerRequest.id, candidate, {
      now,
      baseUrl,
      tokenFactory,
      assignmentSource: "AUTO",
      eventType: "AUTO_CANDIDATE_SELECTED",
      actorType: "SYSTEM",
      candidateRun: {
        customerRequestId: customerRequest.id,
        assignmentSource: runSource,
        reasonCode: null,
        requiredCapabilities,
        requiredAqaraAppCapability,
        installAddress,
        installDate: customerRequest.installDate,
        candidates,
        selectedInstallerId: candidate.businessNumber,
        selectionMode: selection.mode,
        excludedCount: selection.excludedCount,
      },
      smsContext: {
        addressMain,
        installDate: customerRequest.installDate,
      },
    });
    if (result.assignmentId) {
      dispatchedCount += 1;
    } else {
      skippedCount += 1;
    }
    } catch (error) {
      await createInstallationIssue({
        installationOrderId: order.id,
        type: "INSTALLATION_AUTOMATION_FAILED",
        title: "자동 배정 처리 실패",
        description: error instanceof Error ? error.message : "UNKNOWN_DISPATCH_ERROR",
        metadata: {
          stage: "DISPATCH_READY_ORDER",
        },
        now,
      });
      console.error("[installation/installer/dispatch]", { orderId: order.id, error });
      skippedCount += 1;
      failedCount += 1;
    }
  }

  return { dispatchedCount, skippedCount, failedCount, ...(shadow ? { simulatedCount } : {}) };
}

export async function retryInstallationOrderAssignmentByAdmin(
  orderId: string,
  {
    adminId,
    reason,
    now = new Date(),
    baseUrl,
    tokenFactory = createInstallerResponseToken,
  }: AdminRetryInstallationOrderOptions,
) {
  const order = (await prisma.installationOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      hasOpenIssue: true,
      activeCustomerRequestId: true,
      activeAssignmentId: true,
      source: {
        select: {
          memo: true,
          addressEncrypted: true,
        },
      },
      customerRequests: {
        where: {
          status: { in: ["SUBMITTED", "FALLBACK_USED"] },
        },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          installAddressEncrypted: true,
          installAddress1Encrypted: true,
          installDate: true,
        },
      },
    },
  })) as AdminRetryOrder | null;

  if (!order) {
    throw new InstallationDispatchError("ORDER_NOT_FOUND");
  }
  if (!isAdminRetryableOrder(order)) {
    throw new InstallationDispatchError("ORDER_NOT_ADMIN_RETRYABLE");
  }
  if (order.activeAssignmentId) {
    throw new InstallationDispatchError("ORDER_ALREADY_HAS_ACTIVE_ASSIGNMENT");
  }

  const customerRequest = getActiveCustomerRequest(order);
  const installAddress = decryptNullablePii(customerRequest?.installAddressEncrypted);
  if (!installAddress) {
    return markAdminRetryNoCandidateFound(
      order.id,
      customerRequest?.id ?? null,
      "관리자 재실행 결과 설치 주소가 없어 후보를 선정할 수 없습니다.",
      now,
      adminId,
      reason,
    );
    return;
  }

  const productRequirement = getDispatchRequirement(order);
  if (!productRequirement.itemCode) {
    return markAdminRetryNoCandidateFound(
      order.id,
      customerRequest.id,
      "관리자 재실행 결과 제품 요구사항을 확인할 수 없습니다.",
      now,
      adminId,
      reason,
      {
        customerRequestId: customerRequest.id,
        assignmentSource: "ADMIN_RETRY",
        reasonCode: "ORDER_PRODUCT_REQUIREMENT_UNMAPPED",
        requiredCapabilities: [],
        requiredAqaraAppCapability: productRequirement.requiredAqaraAppCapability,
        installAddress,
        installDate: customerRequest.installDate,
        candidates: [],
      },
    );
  }
  const requiredCapabilities = productRequirement.requiredCapabilities;
  const requiredAqaraAppCapability = productRequirement.requiredAqaraAppCapability;
  const addressMain =
    decryptNullablePii(customerRequest.installAddress1Encrypted) ??
    decryptNullablePii(order.source?.addressEncrypted);
  const installers = await listDispatchCandidateInstallers({
    requiredCapabilities,
    requiredAqaraAppCapability,
  });
  const selection = await selectDispatchCandidates(installAddress, installers);
  const candidates = selection.candidates;
  const candidate = candidates[0];
  if (!candidate) {
    return markAdminRetryNoCandidateFound(
      order.id,
      customerRequest.id,
      selection.mode === "DISTANCE" && selection.excludedCount > 0
        ? "관리자 재실행 결과 20km 안에 담당 가능한 기사가 없습니다."
        : "관리자 재실행 결과 조건에 맞는 후보 기사가 없습니다.",
      now,
      adminId,
      reason,
      {
        customerRequestId: customerRequest.id,
        assignmentSource: "ADMIN_RETRY",
        reasonCode: installers.length === 0 ? "NO_CAPABILITY_MATCH" : "NO_REGION_MATCH",
        requiredCapabilities,
        requiredAqaraAppCapability,
        installAddress,
        installDate: customerRequest.installDate,
        candidates: [],
      },
    );
    return;
  }

  return createWaitingInstallerResponseAssignment(order.id, customerRequest.id, candidate, {
    now,
    baseUrl,
      tokenFactory,
      assignmentSource: "ADMIN_RETRY",
      currentOrderStatus: normalizeDispatchProgressStatus(order.status),
      eventType: "ADMIN_RETRY_ASSIGNMENT_CREATED",
    actorType: "ADMIN",
    actorId: adminId,
    reason: reason.trim(),
    candidateRun: {
      customerRequestId: customerRequest.id,
      assignmentSource: "ADMIN_RETRY",
      reasonCode: null,
      requiredCapabilities,
      requiredAqaraAppCapability,
      installAddress,
      installDate: customerRequest.installDate,
      candidates,
      selectedInstallerId: candidate.businessNumber,
    },
    smsContext: {
      addressMain,
      installDate: customerRequest.installDate,
    },
  });
}

export async function approveInstallationAssignmentByAdmin(
  assignmentId: string,
  {
    adminId,
    now = new Date(),
    baseUrl,
    tokenFactory = createInstallerResponseToken,
  }: ApproveInstallationAssignmentOptions,
): Promise<AssignmentDispatchResult> {
  return prisma.$transaction(async (tx) => {
    const assignment = await tx.installationInstallerAssignmentAttempt.findUnique({
      where: { id: assignmentId },
      select: {
        id: true,
        installationOrderId: true,
        customerRequestId: true,
        installerId: true,
        status: true,
        assignmentSource: true,
        installationOrder: {
          select: {
            id: true,
            status: true,
            activeAssignmentId: true,
            currentInstallerId: true,
          },
        },
        customerRequest: {
          select: {
            installAddress1Encrypted: true,
            installDate: true,
          },
        },
      },
    });

    if (!assignment) {
      throw new InstallationDispatchError("ASSIGNMENT_NOT_FOUND");
    }
    if (assignment.status !== "WAITING_ADMIN_REVIEW") {
      throw new InstallationDispatchError("ASSIGNMENT_NOT_WAITING_ADMIN_REVIEW");
    }
    if (assignment.installationOrder.status !== INSTALLATION_ORDER_STATUSES.WAITING_ADMIN_REVIEW) {
      throw new InstallationDispatchError("ORDER_NOT_WAITING_ADMIN_REVIEW");
    }
    if (assignment.installationOrder.activeAssignmentId !== assignment.id) {
      throw new InstallationDispatchError("ASSIGNMENT_NOT_ACTIVE");
    }
    const installer = await getInstallerContact(assignment.installerId, tx as never);
    if (!installer?.phone) {
      throw new InstallationDispatchError("INSTALLER_PHONE_NOT_FOUND");
    }

    const token = tokenFactory();
    await tx.installationInstallerAssignmentAttempt.update({
      where: { id: assignment.id },
      data: {
        approvedByAdminId: adminId,
        installerTokenHash: hashInstallerToken(token),
        installerTokenExpiresAt: null,
        installerNotifiedAt: null,
        status: "WAITING_INSTALLER_RESPONSE",
      },
    });

    const responseUrl = `${stripTrailingSlash(baseUrl ?? getSmsLinkBaseUrl())}/i/i/${encodeURIComponent(token)}`;
    const smsContent = buildInstallerAssignmentRequestSmsContent({
      addressMain: decryptNullablePii(assignment.customerRequest?.installAddress1Encrypted),
      installDate: assignment.customerRequest?.installDate ?? null,
      responseUrl,
    });
    const normalizedInstallerPhone = normalizePhone11(installer.phone);

    await tx.installationNotification.upsert({
      where: { idempotencyKey: `installer-assignment-request:${assignment.id}` },
      create: {
        installationOrderId: assignment.installationOrderId,
        customerRequestId: assignment.customerRequestId,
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
      assignment.installationOrderId,
      INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE,
      {
        now,
        orderData: {
          activeAssignmentId: assignment.id,
          currentInstallerId: assignment.installerId,
          // 자동 배정은 일반 기사 배정이다. 예전에 총판 대행이었던 건이면 대행 표시를 푼다.
          agentProxy: false,
        },
        event: {
          eventType: "ADMIN_APPROVED_ASSIGNMENT",
          actorType: "ADMIN",
          actorId: adminId,
          metadata: {
            assignmentId: assignment.id,
            customerRequestId: assignment.customerRequestId,
            installerId: assignment.installerId,
            assignmentSource: assignment.assignmentSource,
          },
        },
      },
      tx as never,
    );

    return {
      assignmentId: assignment.id,
      status: INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE,
      activeAttempt: {
        id: assignment.id,
        assignmentType: assignment.assignmentSource,
        assignmentStatus: "WAITING_INSTALLER_RESPONSE",
        smsRetryPending: false,
      },
    } satisfies AssignmentDispatchResult;
  });
}

function getDispatchRequirement(order: Pick<ReadyOrder, "source">) {
  const dispatchRequirement = inferDispatchRequirementFromMemo(order.source?.memo);
  return {
    itemCode: dispatchRequirement.requiredCapabilities.length > 0 ? "SAVED_REQUIREMENTS" : null,
    itemName: null,
    quantity: null,
    requiredCapabilities: dispatchRequirement.requiredCapabilities,
    requiredAqaraAppCapability: dispatchRequirement.requiredAqaraAppCapability,
  };
}

async function markAdminRetryNoCandidateFound(
  orderId: string,
  customerRequestId: string | null,
  description: string,
  now: Date,
  adminId: string,
  reason: string,
  candidateRun?: CandidateRunInput,
) {
  let currentStatus: AssignmentDispatchResult["status"] =
    INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION;
  await prisma.$transaction(async (tx) => {
    const order = await tx.installationOrder.findUnique({
      where: { id: orderId },
      select: { status: true },
    });
    currentStatus = normalizeDispatchProgressStatus(order?.status);

    if (candidateRun) {
      await recordCandidateRun(tx as never, orderId, now, candidateRun);
    }

    const issue = await createInstallationIssue(
      {
        installationOrderId: orderId,
        type: "INSTALLER_CANDIDATE_NOT_FOUND",
        title: "후보 기사 없음",
        description,
        metadata: { customerRequestId, adminId },
        now,
      },
      tx as never,
    );

    await tx.installationOrderStatusEvent.create({
      data: {
        installationOrderId: orderId,
        fromStatus: currentStatus,
        toStatus: currentStatus,
        eventType: "ADMIN_RETRY_NO_INSTALLER_CANDIDATE",
        actorType: "ADMIN",
        actorId: adminId,
        reason: reason.trim(),
        metadata: {
          customerRequestId,
          issueId: issue.id,
        },
        createdAt: now,
      },
    });
  });

  return {
    assignmentId: null,
    status: currentStatus,
    activeAttempt: null,
    reasonCode: "INSTALLER_CANDIDATE_NOT_FOUND",
  } satisfies AssignmentDispatchResult;
}

/**
 * 시범 모드: 자동 배정이라면 보냈을 기사를 기록하고, 배정 요청 없이 관리자에게 넘긴다.
 * 예외를 열어 두므로(hasOpenIssue) 다음 cron 이 같은 주문을 다시 계산하지 않는다.
 * 관리자가 배정하면 상태 전환 때 이 예외가 자동으로 닫힌다(status.ts).
 */
async function markShadowDispatch(
  orderId: string,
  customerRequestId: string,
  candidate: DispatchCandidate,
  now: Date,
  candidateRun: CandidateRunInput,
) {
  const distanceText =
    typeof candidate.distanceMeters === "number"
      ? `${(candidate.distanceMeters / 1000).toFixed(1)}km${candidate.distanceSource === "STRAIGHT" ? "(직선)" : ""}`
      : null;
  const suggestionText = [candidate.personName ?? candidate.branchName, distanceText].filter(Boolean).join(" · ");
  await prisma.$transaction(async (tx) => {
    const order = await tx.installationOrder.findUnique({
      where: { id: orderId },
      select: { status: true },
    });
    const currentStatus = order?.status ?? INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION;

    await recordCandidateRun(tx as never, orderId, now, candidateRun);

    const issue = await createInstallationIssue(
      {
        installationOrderId: orderId,
        type: SHADOW_DISPATCH_ISSUE_TYPE,
        title: "수동 배정 필요 (시범 기간)",
        description: `시스템 추천: ${suggestionText}`,
        metadata: {
          customerRequestId,
          suggestedInstallerId: candidate.businessNumber,
          selectionMode: candidateRun.selectionMode ?? null,
        },
        now,
      },
      tx as never,
    );

    await tx.installationOrderStatusEvent.create({
      data: {
        installationOrderId: orderId,
        fromStatus: currentStatus,
        toStatus: currentStatus,
        eventType: "SHADOW_DISPATCH_SIMULATED",
        actorType: "SYSTEM",
        actorId: null,
        reason: `시범 기간이라 배정 요청을 보내지 않았습니다. 시스템 추천: ${suggestionText}`,
        metadata: {
          customerRequestId,
          issueId: issue.id,
          suggestedInstallerId: candidate.businessNumber,
          distanceMeters: candidate.distanceMeters ?? null,
          matchTier: candidate.matchTier,
        },
        createdAt: now,
      },
    });
  });
}

async function markNoCandidateFound(
  orderId: string,
  customerRequestId: string | null,
  description: string,
  now: Date,
  candidateRun?: CandidateRunInput,
) {
  await prisma.$transaction(async (tx) => {
    const order = await tx.installationOrder.findUnique({
      where: { id: orderId },
      select: { status: true },
    });
    const currentStatus = order?.status ?? INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION;

    if (candidateRun) {
      await recordCandidateRun(tx as never, orderId, now, candidateRun);
    }

    const issue = await createInstallationIssue(
      {
        installationOrderId: orderId,
        type: "INSTALLER_CANDIDATE_NOT_FOUND",
        title: "후보 기사 없음",
        description,
        metadata: { customerRequestId },
        now,
      },
      tx as never,
    );

    await tx.installationOrderStatusEvent.create({
      data: {
        installationOrderId: orderId,
        fromStatus: currentStatus,
        toStatus: currentStatus,
        eventType: "INSTALLER_CANDIDATE_NOT_FOUND",
        actorType: "SYSTEM",
        actorId: null,
        reason: description,
        metadata: { customerRequestId, issueId: issue.id },
        createdAt: now,
      },
    });
  });
}

async function markUnmappedProductRequirement(
  orderId: string,
  customerRequestId: string | null,
  now: Date,
  candidateRun: CandidateRunInput,
) {
  const description = "제품을 설치 능력 요구사항으로 변환할 수 없습니다.";
  await prisma.$transaction(async (tx) => {
    const order = await tx.installationOrder.findUnique({
      where: { id: orderId },
      select: { status: true },
    });
    const currentStatus = order?.status ?? INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION;

    await recordCandidateRun(tx as never, orderId, now, candidateRun);

    const issue = await createInstallationIssue(
      {
        installationOrderId: orderId,
        type: "ORDER_PRODUCT_REQUIREMENT_UNMAPPED",
        title: "제품 요구사항 미매핑",
        description,
        metadata: { customerRequestId },
        now,
      },
      tx as never,
    );

    await tx.installationOrderStatusEvent.create({
      data: {
        installationOrderId: orderId,
        fromStatus: currentStatus,
        toStatus: currentStatus,
        eventType: "ORDER_PRODUCT_REQUIREMENT_UNMAPPED",
        actorType: "SYSTEM",
        actorId: null,
        reason: description,
        metadata: { customerRequestId, issueId: issue.id },
        createdAt: now,
      },
    });
  });
}

async function createWaitingInstallerResponseAssignment(
  orderId: string,
  customerRequestId: string,
  candidate: DispatchCandidateInstaller,
  options: AssignmentCreationOptions,
) {
  return prisma.$transaction(async (tx) => {
    const activeAssignment = await tx.installationInstallerAssignmentAttempt.findFirst({
      where: {
        installationOrderId: orderId,
        status: { in: ["WAITING_ADMIN_REVIEW", "WAITING_INSTALLER_RESPONSE", "SYSTEM_SMS_RETRY_PENDING"] },
      },
      select: { id: true, assignmentSource: true, status: true },
    });
    if (activeAssignment) {
      const assignmentStatus =
        activeAssignment.status === "SYSTEM_SMS_RETRY_PENDING"
          ? "SYSTEM_SMS_RETRY_PENDING"
          : activeAssignment.status === "WAITING_ADMIN_REVIEW"
            ? "WAITING_ADMIN_REVIEW"
            : "WAITING_INSTALLER_RESPONSE";
      if (options.candidateRun) {
        await recordCandidateRun(tx as never, orderId, options.now, {
          ...options.candidateRun,
          reasonCode:
            assignmentStatus === "SYSTEM_SMS_RETRY_PENDING"
              ? "SYSTEM_SMS_RETRY_PENDING"
              : assignmentStatus === "WAITING_ADMIN_REVIEW"
                ? "WAITING_ADMIN_REVIEW"
              : "ACTIVE_ASSIGNMENT_EXISTS",
          selectedInstallerId: null,
        });
      }
      return {
        assignmentId: null,
        status: INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE,
        activeAttempt: {
          id: activeAssignment.id,
          assignmentType: activeAssignment.assignmentSource,
          assignmentStatus,
          smsRetryPending: assignmentStatus === "SYSTEM_SMS_RETRY_PENDING",
        },
        reasonCode: "ACTIVE_ASSIGNMENT_EXISTS",
      } satisfies AssignmentDispatchResult;
    }

    const duplicateAssignment = await tx.installationInstallerAssignmentAttempt.findFirst({
      where: {
        installationOrderId: orderId,
        installerId: candidate.businessNumber,
      },
      select: { id: true },
    });
    if (duplicateAssignment) {
      if (options.candidateRun) {
        await recordCandidateRun(tx as never, orderId, options.now, {
          ...options.candidateRun,
          reasonCode: "DUPLICATE_INSTALLER_REQUEST",
          selectedInstallerId: null,
        });
      }
      if (options.assignmentSource === "AUTO") {
        const issue = await createInstallationIssue(
          {
            installationOrderId: orderId,
            type: "INSTALLER_CANDIDATE_EXHAUSTED",
            title: "자동 배정 중복 요청 차단",
            description: "이미 요청한 기사만 다시 선정되어 자동 배정을 계속할 수 없습니다.",
            metadata: {
              customerRequestId,
              installerId: candidate.businessNumber,
              reasonCode: "DUPLICATE_INSTALLER_REQUEST",
            },
            now: options.now,
          },
          tx as never,
        );
        await tx.installationOrderStatusEvent.create({
          data: {
            installationOrderId: orderId,
            fromStatus: INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION,
            toStatus: INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION,
            eventType: "INSTALLER_CANDIDATE_EXHAUSTED",
            actorType: "SYSTEM",
            actorId: null,
            reason: "DUPLICATE_INSTALLER_REQUEST",
            metadata: {
              customerRequestId,
              installerId: candidate.businessNumber,
              issueId: issue.id,
            },
            createdAt: options.now,
          },
        });
      }
      return {
        assignmentId: null,
        status:
          options.assignmentSource === "ADMIN_RETRY"
            ? options.currentOrderStatus ?? INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION
            : INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION,
        activeAttempt: null,
        reasonCode: "DUPLICATE_INSTALLER_REQUEST",
      } satisfies AssignmentDispatchResult;
    }

    if (options.candidateRun) {
      await recordCandidateRun(tx as never, orderId, options.now, options.candidateRun);
    }

    const existingCount = await tx.installationInstallerAssignmentAttempt.count({
      where: { installationOrderId: orderId },
    });
    const waitsForAdminReview = ["AUTO", "ADMIN_RETRY"].includes(options.assignmentSource);
    const token = waitsForAdminReview ? null : options.tokenFactory();
    const assignment = await tx.installationInstallerAssignmentAttempt.create({
      data: {
        installationOrderId: orderId,
        customerRequestId,
        installerId: candidate.businessNumber,
        assignmentNumber: existingCount + 1,
        assignmentSource: options.assignmentSource,
        matchTier: candidate.matchTier ?? null,
        candidateRank: options.assignmentSource === "AUTO" ? existingCount + 1 : 1,
        selectionSnapshot: {
          installer: candidate,
          ...(options.actorId ? { createdByAdminId: options.actorId } : {}),
        },
        installerTokenHash: token ? hashInstallerToken(token) : null,
        installerTokenExpiresAt: null,
        installerNotifiedAt: null,
        status: waitsForAdminReview ? "WAITING_ADMIN_REVIEW" : "WAITING_INSTALLER_RESPONSE",
      },
    });
    if (token) {
      const responseUrl = `${stripTrailingSlash(options.baseUrl ?? getSmsLinkBaseUrl())}/i/i/${encodeURIComponent(token)}`;
      const smsContent = buildInstallerAssignmentRequestSmsContent({
        addressMain: options.smsContext?.addressMain,
        installDate: options.smsContext?.installDate,
        responseUrl,
      });
      const normalizedCandidatePhone = normalizePhone11(candidate.phone);

      await tx.installationNotification.upsert({
        where: { idempotencyKey: `installer-assignment-request:${assignment.id}` },
        create: {
          installationOrderId: orderId,
          customerRequestId,
          assignmentAttemptId: assignment.id,
          smsType: "INSTALLER_ASSIGNMENT_REQUEST",
          recipientType: "INSTALLER",
          recipientPhoneEncrypted: encryptNullablePii(normalizedCandidatePhone),
          recipientPhoneHash: hmacPii(normalizedCandidatePhone),
          smsTemplateKey: smsContent.templateKey,
          ...toInstallationNotificationAlimtalkFields(smsContent),
          smsBody: smsContent.text,
          provider: "solapi",
          status: "PENDING",
          idempotencyKey: `installer-assignment-request:${assignment.id}`,
        },
        update: {},
      });
    }

    const issueResolutionOrderData = await resolveNoCandidateIssueAfterAssignment(
      tx as never,
      orderId,
      options.now,
    );

    await transitionInstallationOrderStatus(
      orderId,
      waitsForAdminReview
        ? INSTALLATION_ORDER_STATUSES.WAITING_ADMIN_REVIEW
        : INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE,
      {
        now: options.now,
        orderData: {
          activeAssignmentId: assignment.id,
          currentInstallerId: candidate.businessNumber,
          // 자동 배정은 일반 기사 배정이다. 예전에 총판 대행이었던 건이면 대행 표시를 푼다.
          agentProxy: false,
          ...issueResolutionOrderData,
        },
        event: {
          eventType: options.eventType,
          actorType: options.actorType,
          actorId: options.actorId ?? null,
          reason: options.reason ?? null,
          metadata: {
            customerRequestId,
            assignmentId: assignment.id,
            installerId: candidate.businessNumber,
            assignmentSource: options.assignmentSource,
          },
        },
      },
      tx as never,
    );

    return {
      assignmentId: assignment.id,
      status: waitsForAdminReview
        ? INSTALLATION_ORDER_STATUSES.WAITING_ADMIN_REVIEW
        : INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE,
      activeAttempt: {
        id: assignment.id,
        assignmentType: options.assignmentSource,
        assignmentStatus: waitsForAdminReview ? "WAITING_ADMIN_REVIEW" : "WAITING_INSTALLER_RESPONSE",
        smsRetryPending: false,
      },
    } satisfies AssignmentDispatchResult;
  });
}

async function resolveNoCandidateIssueAfterAssignment(
  tx: {
    installationIssue: {
      findFirst: (args: unknown) => Promise<{ id: string } | null>;
      update: (args: unknown) => Promise<unknown>;
      count: (args: unknown) => Promise<number>;
    };
  },
  orderId: string,
  now: Date,
) {
  const issue = await tx.installationIssue.findFirst({
    where: {
      installationOrderId: orderId,
      type: "INSTALLER_CANDIDATE_NOT_FOUND",
      status: "OPEN",
    },
    select: { id: true },
  });

  if (!issue) return {};

  await tx.installationIssue.update({
    where: { id: issue.id },
    data: {
      status: "RESOLVED",
      resolvedAt: now,
      resolutionNote: "기사 후보 재탐색 성공으로 자동 해결했습니다.",
      updatedAt: now,
    },
  });

  const remainingOpenIssueCount = await tx.installationIssue.count({
    where: {
      installationOrderId: orderId,
      status: "OPEN",
    },
  });

  if (remainingOpenIssueCount > 0) return {};

  return {
    hasOpenIssue: false,
    lastIssueId: null,
  };
}

function isAdminRetryableOrder(order: Pick<AdminRetryOrder, "status" | "hasOpenIssue">) {
  return order.hasOpenIssue;
}

function normalizeDispatchProgressStatus(status: string | null | undefined): AssignmentDispatchResult["status"] {
  if (
    status === INSTALLATION_ORDER_STATUSES.WAITING_ADMIN_REVIEW ||
    status === INSTALLATION_ORDER_STATUSES.WAITING_INSTALLER_RESPONSE
  ) {
    return status;
  }

  return INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION;
}

async function recordCandidateRun(
  tx: {
    installationInstallerCandidateRun: {
      findFirst: (args: unknown) => Promise<{ id: string } | null>;
      create: (args: unknown) => Promise<unknown>;
    };
  },
  orderId: string,
  now: Date,
  run: CandidateRunInput,
) {
  if ((run.assignmentSource === "AUTO" || run.assignmentSource === "SHADOW") && run.reasonCode) {
    const existingRun = await tx.installationInstallerCandidateRun.findFirst({
      where: {
        installationOrderId: orderId,
        customerRequestId: run.customerRequestId,
        assignmentSource: run.assignmentSource,
        reasonCode: run.reasonCode,
      },
      select: { id: true },
    });
    if (existingRun) return;
  }

  await tx.installationInstallerCandidateRun.create({
    data: {
      installationOrderId: orderId,
      customerRequestId: run.customerRequestId,
      assignmentSource: run.assignmentSource,
      reasonCode: run.reasonCode,
      inputSnapshot: {
        requiredCapabilities: run.requiredCapabilities,
        requiredAqaraAppCapability: run.requiredAqaraAppCapability,
        installAddress: run.installAddress,
        installDate: run.installDate,
        ...(run.selectionMode ? { selectionMode: run.selectionMode } : {}),
        ...(typeof run.excludedCount === "number" ? { excludedCount: run.excludedCount } : {}),
        ...(run.candidates.some((candidate) => typeof candidate.distanceMeters === "number")
          ? {
              candidateDistances: Object.fromEntries(
                run.candidates
                  .filter((candidate) => typeof candidate.distanceMeters === "number")
                  .map((candidate) => [
                    candidate.businessNumber,
                    { meters: candidate.distanceMeters, source: candidate.distanceSource ?? null },
                  ]),
              ),
            }
          : {}),
      },
      createdAt: now,
      candidates: {
        create: run.candidates.map((candidate, index) => ({
          installerId: candidate.businessNumber,
          rank: index + 1,
          isAutoRequestCandidate: candidate.businessNumber === run.selectedInstallerId,
          regionTier: candidate.matchTier ?? null,
          monthlyDispatchCount: candidate.monthlyDispatchCount ?? 0,
          lastRequestedAt: candidate.lastRequestedAt ?? null,
          excludedReason: null,
          decisionReason: [
            candidate.matchTier ?? "MATCHED",
            typeof candidate.distanceMeters === "number"
              ? `${(candidate.distanceMeters / 1000).toFixed(1)}km${candidate.distanceSource === "STRAIGHT" ? "(직선)" : ""}`
              : null,
            `월 ${candidate.monthlyDispatchCount ?? 0}건`,
            candidate.hasApp === false ? "앱 없음" : null,
          ]
            .filter(Boolean)
            .join(" / "),
        })),
      },
    },
  });
}

/**
 * 자동 배정 후보. 거리 + 지역 기준(20km 이내)으로 고르고, 고객 주소 좌표를 못 구하거나
 * 지도 API 가 실패하면 기존 지역 기준으로 돌아간다(그때는 시·군·구 일치 기사만 자동 배정).
 */
async function selectDispatchCandidates(
  installAddress: string,
  installers: Awaited<ReturnType<typeof listDispatchCandidateInstallers>>,
): Promise<
  | { mode: "DISTANCE"; candidates: DispatchCandidate[]; excludedCount: number }
  | { mode: "REGION"; candidates: DispatchCandidate[]; excludedCount: 0 }
> {
  const ranked = await rankInstallersByDistance(installAddress, installers);
  // 앱 우선: 조건에 맞는 앱 기사가 있으면 그중에서 먼저 고르고, 없을 때만 앱 없는 기사에게 간다.
  if (ranked.status === "OK") {
    return {
      mode: "DISTANCE",
      candidates: preferAppInstallers(ranked.candidates, "DISTANCE"),
      excludedCount: ranked.excludedCount,
    };
  }
  return {
    mode: "REGION",
    candidates: preferAppInstallers(findBestMatchingInstallers(installAddress, installers), "REGION"),
    excludedCount: 0,
  };
}

type DispatchCandidate = DispatchCandidateInstaller & {
  matchTier: InstallationMatchTier;
  distanceMeters?: number;
  distanceSource?: "DRIVING" | "STRAIGHT";
};

export class InstallationDispatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstallationDispatchError";
  }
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

function getActiveCustomerRequest(order: ReadyOrder) {
  if (!order.activeCustomerRequestId) {
    return order.customerRequests[0] ?? null;
  }

  return (
    order.customerRequests.find((request) => request.id === order.activeCustomerRequestId) ??
    order.customerRequests[0] ??
    null
  );
}

async function recordSkippedAutoRequestCandidateRun(orderId: string, now: Date) {
  const order = (await prisma.installationOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      source: {
        select: {
          memo: true,
          addressEncrypted: true,
        },
      },
      activeCustomerRequestId: true,
      activeAssignmentId: true,
      customerRequests: {
        where: {
          status: { in: ["SUBMITTED", "FALLBACK_USED"] },
        },
        orderBy: { updatedAt: "desc" },
        take: 1,
        select: {
          id: true,
          installAddressEncrypted: true,
          installDate: true,
        },
      },
    },
  })) as (ReadyOrder & { status: string; activeAssignmentId: string | null }) | null;

  if (!order) return false;

  const customerRequest = getActiveCustomerRequest(order);
  const productRequirement = getDispatchRequirement(order);
  await prisma.$transaction(async (tx) => {
    const reasonCode = await getSkippedAutoRequestReasonCode(tx as never, order, customerRequest, now);
    await recordCandidateRun(tx as never, order.id, now, {
      customerRequestId: customerRequest?.id ?? null,
      assignmentSource: "AUTO",
      reasonCode,
      requiredCapabilities: productRequirement.requiredCapabilities,
      requiredAqaraAppCapability: productRequirement.requiredAqaraAppCapability,
      installAddress: decryptNullablePii(customerRequest?.installAddressEncrypted) ?? null,
      installDate: customerRequest?.installDate ?? null,
      candidates: [],
    });
  });

  return true;
}

async function getSkippedAutoRequestReasonCode(
  tx: {
    installationInstallerAssignmentAttempt: {
      findFirst: (args: unknown) => Promise<{ status: string } | null>;
    };
  },
  order: ReadyOrder & { status: string; activeAssignmentId: string | null },
  customerRequest: ReadyOrder["customerRequests"][number] | null,
  now: Date,
) {
  if (order.status !== INSTALLATION_ORDER_STATUSES.READY_FOR_CANDIDATE_SELECTION) {
    return "STATUS_NOT_AUTO_REQUESTABLE";
  }

  if (order.activeAssignmentId) {
    const activeAssignment = await tx.installationInstallerAssignmentAttempt.findFirst({
      where: { id: order.activeAssignmentId },
      select: { status: true },
    });
    return activeAssignment?.status === "SYSTEM_SMS_RETRY_PENDING"
      ? "SYSTEM_SMS_RETRY_PENDING"
      : "ACTIVE_ASSIGNMENT_EXISTS";
  }

  if (!customerRequest?.installDate) {
    return "MISSING_INSTALL_DATE";
  }

  const minInstallDate = toKstDateString(addDays(now, 2)).replace(/-/g, "");
  const maxInstallDate = toKstDateString(addDays(now, 30)).replace(/-/g, "");
  const normalizedInstallDate = customerRequest.installDate.replace(/-/g, "");
  if (normalizedInstallDate < minInstallDate) {
    return "INSTALL_DATE_TOO_SOON";
  }
  if (normalizedInstallDate > maxInstallDate) {
    return "INSTALL_DATE_TOO_LATE";
  }

  if (!customerRequest.installAddressEncrypted) {
    return "UNPARSABLE_INSTALL_ADDRESS";
  }

  return "STATUS_NOT_AUTO_REQUESTABLE";
}

function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

function toKstDateString(date: Date) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
