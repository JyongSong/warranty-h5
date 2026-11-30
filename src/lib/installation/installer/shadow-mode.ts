import dispatcherConfig from "@/lib/installation/installer/dispatcher-config.json";
import { prisma } from "@/lib/prisma";

/**
 * 자동 배정 시범(그림자) 모드.
 *
 * 켜져 있으면 자동 배정은 기사 후보를 평소처럼 계산해 assignmentSource "SHADOW" 로 기록만 하고,
 * 배정 요청(푸시·문자)은 보내지 않는다. 주문은 「수동 배정 필요 (시범 기간)」 예외로 관리자에게 넘어간다.
 * 고객 입력 직후·관리자 주문 입력 직후처럼 cron 밖에서 부르는 자동 배정도 같은 스위치를 따르도록
 * dispatch.ts 가 직접 읽는다.
 */
export const DISPATCH_SHADOW_MODE_KEY = dispatcherConfig.shadowMode.key;

export async function isDispatchShadowModeEnabled(): Promise<boolean> {
  const row = await prisma.backofficeSetting.findUnique({
    where: { key: DISPATCH_SHADOW_MODE_KEY },
    select: { value: true },
  });
  return row?.value === "true";
}

// 클라이언트 화면도 쓰므로 prisma 를 import 하지 않는 파일에 둔다.
export {
  SHADOW_DISPATCH_ISSUE_TYPE,
  SHADOW_MISMATCH_REASONS,
  normalizeShadowMismatchReason,
  type ShadowMismatchReason,
} from "@/lib/installation/installer/shadow-mismatch-reasons";
