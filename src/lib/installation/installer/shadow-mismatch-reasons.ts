// 자동 배정 시범 기간 상수. 백오피스 화면(클라이언트)에서도 쓰므로 서버 전용 import 를 두지 않는다.

/** 관리자가 시스템 추천과 다른 기사를 골랐을 때 고르는 이유. 학습용 집계에 쓴다. */
export const SHADOW_MISMATCH_REASONS = {
  DISTANCE: "거리 (더 가까운 기사)",
  INSTALLER_PREFERENCE: "기사 선호·숙련도",
  INSTALLER_UNAVAILABLE: "추천 기사 일정 안 됨",
  PRODUCT: "품목·작업 특성",
  CUSTOMER_REQUEST: "고객 지정·요청",
  WORKLOAD: "배정 물량 조절",
  OTHER: "기타",
} as const;

export type ShadowMismatchReason = keyof typeof SHADOW_MISMATCH_REASONS;

export function normalizeShadowMismatchReason(value: unknown): ShadowMismatchReason | null {
  return typeof value === "string" && Object.hasOwn(SHADOW_MISMATCH_REASONS, value)
    ? (value as ShadowMismatchReason)
    : null;
}

/** 시범 모드가 관리자에게 넘긴 주문에 열던 예외 유형 (2026-12-18 이후 새로 열지 않음 — 남은 건은 배정하면 닫힌다) */
export const SHADOW_DISPATCH_ISSUE_TYPE = "SHADOW_DISPATCH_MANUAL";
