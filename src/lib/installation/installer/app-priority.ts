import type { InstallationMatchTier } from "@/lib/installation/installer/matcher";

/**
 * 앱 우선 배정.
 *
 * 조건(능력·지역·거리)에 맞는 후보 가운데 기사 앱을 깐 기사를 먼저 고른다. 앱 기사가 한 명도 없을 때만
 * 앱 없는 기사에게 간다. 앱 기사끼리·앱 없는 기사끼리의 순서는 원래 정렬(거리 구간 → 지역 → 배정 수 …)을 그대로 둔다.
 * 아이폰이라 앱을 못 까는 기사처럼 앱 기사로 볼 사람은 설정 installation.dispatcher.appFirstExemptPhones 에 둔다.
 *
 * 지역 기준(거리 조회 실패)일 때는 시·군·구 일치 기사만 자동 배정되므로, 시·군·구 일치 묶음 안에서만 앱 기사를 앞으로 올린다.
 * (광역 앱 기사를 시·군·구 일치 기사 앞에 두면 자동 배정이 아예 멈춘다.)
 */
export function preferAppInstallers<T extends { hasApp?: boolean; matchTier: InstallationMatchTier }>(
  candidates: T[],
  mode: "DISTANCE" | "REGION",
): T[] {
  const group = (candidate: T) =>
    (mode === "REGION" && candidate.matchTier !== "EXACT_DISTRICT" ? 2 : 0) + (candidate.hasApp === false ? 1 : 0);
  return candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => group(a.candidate) - group(b.candidate) || a.index - b.index)
    .map(({ candidate }) => candidate);
}

export function normalizePhoneList(value: string | null | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .split(/[,\n;]/)
      .map((phone) => phone.replace(/\D/g, ""))
      .filter(Boolean),
  );
}
