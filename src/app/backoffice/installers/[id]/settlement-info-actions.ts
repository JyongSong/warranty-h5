"use server";

import { revalidatePath } from "next/cache";
import { getCurrentBackofficeUser } from "@/lib/login/backofficeAuth";
import { BACKOFFICE_READ_ONLY_ERROR, canEditBackoffice, canManageBackofficeSettings } from "@/lib/login/backofficeRoles";
import {
  SettlementInfoError,
  reviewSettlementInfo,
  saveSettlementInfoByAdmin,
  type SettlementInfoInput,
} from "@/lib/installer/settlement-info";
import { COMPLETION_PHOTO_BUCKET, createInstallerDocUploadTargets } from "@/lib/installer/storage";

export type ReviewSettlementInfoResult = { ok: true } | { ok: false; error: string };

export async function reviewSettlementInfoAction(input: {
  installerId: string;
  approve: boolean;
  rejectReason?: string;
}): Promise<ReviewSettlementInfoResult> {
  const admin = await getCurrentBackofficeUser();
  if (!admin) return { ok: false, error: "UNAUTHORIZED" };
  if (!canEditBackoffice(admin.level)) return { ok: false, error: BACKOFFICE_READ_ONLY_ERROR };
  try {
    await reviewSettlementInfo({ ...input, adminId: admin.id });
    revalidatePath(`/backoffice/installers/${input.installerId}`);
    return { ok: true };
  } catch (error) {
    if (error instanceof SettlementInfoError) return { ok: false, error: error.message };
    console.error("[backoffice/installer/settlement-info/review]", error);
    return { ok: false, error: "REVIEW_FAILED" };
  }
}

// ─── 본사 대리 입력(최고 관리자만) ───────────────────────────────

const SUPER_ADMIN_ONLY = "최고 관리자만 정산 정보를 직접 입력할 수 있습니다.";

export type AdminDocUploadTargetsResult =
  | { ok: true; bucket: string; targets: Array<{ path: string; token: string }> }
  | { ok: false; error: string };

/** 대리 입력용 사진 업로드 자리. 경로는 그 기사의 installer-docs/<id>/ 아래다. */
export async function getAdminDocUploadTargetsAction(
  installerId: string,
  count: number,
): Promise<AdminDocUploadTargetsResult> {
  const admin = await getCurrentBackofficeUser();
  if (!admin) return { ok: false, error: "UNAUTHORIZED" };
  if (!canManageBackofficeSettings(admin.level)) return { ok: false, error: SUPER_ADMIN_ONLY };
  if (!Number.isInteger(count) || count < 1 || count > 2) return { ok: false, error: "PHOTO_COUNT_INVALID" };
  try {
    const targets = await createInstallerDocUploadTargets(installerId, count);
    return { ok: true, bucket: COMPLETION_PHOTO_BUCKET, targets };
  } catch (error) {
    console.error("[backoffice/installer/settlement-info/upload-targets]", error);
    return { ok: false, error: "UPLOAD_TARGET_FAILED" };
  }
}

export async function saveSettlementInfoByAdminAction(input: {
  installerId: string;
  data: SettlementInfoInput;
}): Promise<ReviewSettlementInfoResult> {
  const admin = await getCurrentBackofficeUser();
  if (!admin) return { ok: false, error: "UNAUTHORIZED" };
  if (!canManageBackofficeSettings(admin.level)) return { ok: false, error: SUPER_ADMIN_ONLY };
  try {
    await saveSettlementInfoByAdmin({ installerId: input.installerId, adminId: admin.id, data: input.data });
    revalidatePath(`/backoffice/installers/${input.installerId}`);
    revalidatePath("/backoffice/installers/settlement-info");
    return { ok: true };
  } catch (error) {
    if (error instanceof SettlementInfoError) return { ok: false, error: error.message };
    console.error("[backoffice/installer/settlement-info/admin-save]", error);
    return { ok: false, error: "SAVE_FAILED" };
  }
}
