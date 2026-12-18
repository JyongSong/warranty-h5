import dispatcherConfig from "@/lib/installation/installer/dispatcher-config.json";
import { prisma } from "@/lib/prisma";

/**
 * 자동 배정 시범(그림자) 모드.
 *
 * 켜져 있으면 자동 배정은 평소처럼 추천 기사로 「배정 승인 대기」 배정을 만들고(승인 전에는 기사에게
 * 아무것도 안 간다), 후보 기록만 assignmentSource "SHADOW" 로 남긴다. 관리자가 승인하면 추천 일치,
 * 다른 기사로 직접 배정하면 불일치로 시범 비교(dispatch-shadow/report.ts)에 잡힌다.
 * (2026-12-18 이전에는 배정을 만들지 않고 「수동 배정 필요 (시범 기간)」 예외로 넘겼다.)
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
