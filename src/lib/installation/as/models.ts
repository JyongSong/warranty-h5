// A/S 모델명 선택지. ERP 품목명(2025~ 판매분)에서 뽑았다 — 색상·판매처 변형(K100 LGE, 다크실버 등)은 본 모델로 묶는다.
export const AS_MODELS = ["K100", "L100", "L100 SE", "U100", "비디오 도어벨 G4", "기타"] as const;
export type AsModel = (typeof AS_MODELS)[number];

export function isValidAsModel(value: string): value is AsModel {
  return (AS_MODELS as readonly string[]).includes(value);
}

/** ERP 품목명 문자열에서 모델을 고른다. 도어락이 먼저, 여러 개면 처음 나온 것. 못 고르면 null. */
export function detectAsModel(text: string | null | undefined): AsModel | null {
  if (!text) return null;
  const t = text.toUpperCase();
  if (/L100\s*SE/.test(t)) return "L100 SE";
  const hits: Array<[number, AsModel]> = [];
  for (const [re, model] of [
    [/K100/, "K100"],
    [/L100/, "L100"],
    [/U100/, "U100"],
  ] as const) {
    const i = t.search(re);
    if (i >= 0) hits.push([i, model]);
  }
  if (hits.length > 0) return hits.sort((a, b) => a[0] - b[0])[0][1];
  if (t.includes("도어벨") || t.includes("G4")) return "비디오 도어벨 G4";
  return null;
}

export const AS_WARRANTY_LABEL: Record<string, string> = { FREE: "무상", PAID: "유상" };
