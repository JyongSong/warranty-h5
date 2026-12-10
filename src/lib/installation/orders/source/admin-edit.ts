import { prisma } from "@/lib/prisma";
import { isKoreanMobileNumber, isSafeVirtualNumber } from "@/lib/phone";
import {
  decryptNullablePii,
  encryptNullablePii,
  hmacPii,
  normalizeNameForHash,
  normalizePhone11,
} from "@/lib/piiCrypto";
import { INSTALLATION_ORDER_STATUSES } from "@/lib/installation/orders/status";

export class AdminOrderSourceEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdminOrderSourceEditError";
  }
}

/** 원천 주문의 고객 전화 형식 오류 예외. 전화번호를 고치면 함께 닫는다. */
export const ORDER_CUSTOMER_PHONE_INVALID_ISSUE_TYPE = "ORDER_CUSTOMER_PHONE_INVALID";

/**
 * 관리자가 주문 정보(원천 고객명·전화·주소)를 고칠 수 있는지.
 * 고객 입력 문자가 나가기 전에만 허용한다. 문자가 나간 뒤에는 고객 요청에 담긴
 * 번호·주소를 쓰므로 「예약 정보 수정」으로 고친다.
 */
export function isOrderSourceEditableByAdmin(order: {
  status: string;
  activeCustomerRequestId: string | null;
}) {
  return (
    order.status === INSTALLATION_ORDER_STATUSES.CUSTOMER_INPUT_SMS_REQUIRED &&
    !order.activeCustomerRequestId
  );
}

export type AdminOrderSourceEditInput = {
  adminId: string;
  orderId: string;
  customerName: string;
  customerPhone: string;
  address: string;
  reason: string;
  now?: Date;
};

export type AdminOrderSourceEditResult = {
  changedFields: string[];
  /** 전화번호 형식 오류 예외를 닫았는지 */
  resolvedPhoneIssue: boolean;
  /** 이 수정 뒤 남은 열린 예외가 있는지 */
  hasOpenIssue: boolean;
};

function normalizeInput(input: AdminOrderSourceEditInput) {
  const customerName = input.customerName.trim();
  const address = input.address.trim();
  const reason = input.reason.trim();

  if (!reason) throw new AdminOrderSourceEditError("EDIT_REASON_REQUIRED");
  if (!customerName) throw new AdminOrderSourceEditError("CUSTOMER_NAME_REQUIRED");
  if (!address) throw new AdminOrderSourceEditError("SOURCE_ADDRESS_REQUIRED");

  let customerPhone: string;
  try {
    customerPhone = normalizePhone11(input.customerPhone);
  } catch {
    throw new AdminOrderSourceEditError("CUSTOMER_PHONE_INVALID");
  }
  // 고객 입력 링크를 문자로 받고, 기사가 며칠 뒤 거는 번호라 휴대폰만 받는다.
  if (isSafeVirtualNumber(customerPhone)) {
    throw new AdminOrderSourceEditError("CUSTOMER_PHONE_IS_SAFE_NUMBER");
  }
  if (!isKoreanMobileNumber(customerPhone)) {
    throw new AdminOrderSourceEditError("CUSTOMER_PHONE_NOT_MOBILE");
  }

  return { customerName, customerPhone, address, reason };
}

function safeDecrypt(value: string | null | undefined) {
  try {
    return decryptNullablePii(value)?.trim() || null;
  } catch {
    return null;
  }
}

function safeNormalizePhone(value: string | null) {
  if (!value) return null;
  try {
    return normalizePhone11(value);
  } catch {
    return value;
  }
}

export async function updateInstallationOrderSourceByAdmin(
  input: AdminOrderSourceEditInput,
): Promise<AdminOrderSourceEditResult> {
  const now = input.now ?? new Date();
  const normalized = normalizeInput(input);

  return prisma.$transaction(async (tx) => {
    const order = await tx.installationOrder.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        status: true,
        activeCustomerRequestId: true,
        source: {
          select: {
            id: true,
            customerNameEncrypted: true,
            phoneEncrypted: true,
            addressEncrypted: true,
          },
        },
      },
    });
    if (!order) throw new AdminOrderSourceEditError("ORDER_NOT_FOUND");
    if (!order.source) throw new AdminOrderSourceEditError("ORDER_SOURCE_NOT_FOUND");
    if (!isOrderSourceEditableByAdmin(order)) {
      throw new AdminOrderSourceEditError("ORDER_SOURCE_NOT_EDITABLE");
    }

    const before = {
      customerName: safeDecrypt(order.source.customerNameEncrypted),
      customerPhone: safeNormalizePhone(safeDecrypt(order.source.phoneEncrypted)),
      address: safeDecrypt(order.source.addressEncrypted),
    };
    const after = {
      customerName: normalized.customerName,
      customerPhone: normalized.customerPhone,
      address: normalized.address,
    };
    const changedFields = (Object.keys(after) as Array<keyof typeof after>).filter(
      (key) => (before[key] ?? null) !== after[key],
    );
    if (changedFields.length === 0) throw new AdminOrderSourceEditError("NOTHING_CHANGED");

    await tx.installationOrderSource.update({
      where: { id: order.source.id },
      data: {
        customerNameEncrypted: encryptNullablePii(normalized.customerName),
        customerNameHash: hmacPii(normalizeNameForHash(normalized.customerName)),
        phoneEncrypted: encryptNullablePii(normalized.customerPhone),
        phoneHash: hmacPii(normalized.customerPhone),
        addressEncrypted: encryptNullablePii(normalized.address),
      },
    });

    // 개인정보는 이력에 평문으로 남기지 않는다. 바뀐 항목 이름만 남긴다.
    await tx.installationOrderStatusEvent.create({
      data: {
        installationOrderId: order.id,
        fromStatus: order.status,
        toStatus: order.status,
        eventType: "ADMIN_EDITED_ORDER_SOURCE",
        actorType: "ADMIN",
        actorId: input.adminId,
        reason: normalized.reason,
        metadata: { changedFields },
        createdAt: now,
      },
    });

    // 번호가 이제 휴대폰 형식이므로 형식 오류 예외를 닫는다. 다른 예외가 없으면
    // 자동 발송이 다음 주기에 고객 입력 문자를 보낸다.
    let resolvedPhoneIssue = false;
    const phoneIssues = await tx.installationIssue.findMany({
      where: {
        installationOrderId: order.id,
        type: ORDER_CUSTOMER_PHONE_INVALID_ISSUE_TYPE,
        status: "OPEN",
      },
      select: { id: true, title: true },
    });
    const resolutionNote = `주문 정보 수정으로 전화번호 정정: ${normalized.reason}`;
    for (const issue of phoneIssues) {
      await tx.installationIssue.update({
        where: { id: issue.id },
        data: {
          status: "RESOLVED",
          resolvedByAdminId: input.adminId,
          resolvedAt: now,
          resolutionNote,
          updatedAt: now,
        },
      });
      await tx.installationOrderStatusEvent.create({
        data: {
          installationOrderId: order.id,
          fromStatus: order.status,
          toStatus: order.status,
          eventType: "ISSUE_RESOLVED",
          actorType: "ADMIN",
          actorId: input.adminId,
          reason: resolutionNote,
          metadata: { issueId: issue.id, issueTitle: issue.title },
          createdAt: now,
        },
      });
      resolvedPhoneIssue = true;
    }

    const remainingOpenIssueCount = await tx.installationIssue.count({
      where: { installationOrderId: order.id, status: "OPEN" },
    });
    if (resolvedPhoneIssue && remainingOpenIssueCount === 0) {
      await tx.installationOrder.update({
        where: { id: order.id },
        data: { hasOpenIssue: false },
      });
    }

    return {
      changedFields,
      resolvedPhoneIssue,
      hasOpenIssue: remainingOpenIssueCount > 0,
    };
  });
}
