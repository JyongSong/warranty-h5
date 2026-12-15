// A/S 자재: 기사가 처리 완료 때 「쓴 자재」를 고른다 (선택). 목록은 본사가 준 표 그대로 (2026-12-15).
export const AS_MATERIALS = [
  { code: "L100_OUTER", label: "L100 외측" },
  { code: "L100_INNER", label: "L100 내측" },
  { code: "L100_MORTISE", label: "L100 모티스" },
  { code: "K100_OUTER", label: "K100 외측" },
  { code: "K100_INNER", label: "K100 내측" },
  { code: "K100_MORTISE", label: "K100 모티스" },
] as const;

export type AsMaterialCode = (typeof AS_MATERIALS)[number]["code"];
export type AsUsedMaterial = { code: AsMaterialCode; qty: number };

const LABEL = new Map<string, string>(AS_MATERIALS.map((m) => [m.code, m.label]));
export const AS_MATERIAL_MAX_QTY = 99;

export function getAsMaterialLabel(code: string): string {
  return LABEL.get(code) ?? code;
}

/**
 * 기사 입력을 저장할 모양으로 정리한다: 모르는 코드·0 이하 수량은 버리고, 같은 자재는 수량을 합친다.
 * 수량이 정수가 아니거나 너무 크면 null (요청 자체가 잘못됨).
 */
export function normalizeAsMaterials(input: unknown): AsUsedMaterial[] | null {
  if (input == null) return [];
  if (!Array.isArray(input)) return null;
  const merged = new Map<AsMaterialCode, number>();
  for (const row of input) {
    const code = (row as { code?: unknown })?.code;
    const qty = (row as { qty?: unknown })?.qty;
    if (typeof code !== "string" || !LABEL.has(code)) continue;
    if (typeof qty !== "number" || !Number.isInteger(qty)) return null;
    if (qty <= 0) continue;
    const total = (merged.get(code as AsMaterialCode) ?? 0) + qty;
    if (total > AS_MATERIAL_MAX_QTY) return null;
    merged.set(code as AsMaterialCode, total);
  }
  // 표 순서대로 저장해 화면마다 같은 순서로 보이게 한다.
  return AS_MATERIALS.flatMap((m) => (merged.has(m.code) ? [{ code: m.code, qty: merged.get(m.code)! }] : []));
}

/** DB(jsonb) 값을 화면용으로 읽는다. 깨진 값은 빈 목록. */
export function readAsMaterials(value: unknown): AsUsedMaterial[] {
  return normalizeAsMaterials(value) ?? [];
}

/** 「L100 외측 ×1, K100 모티스 ×2」. 없으면 null */
export function formatAsMaterials(materials: AsUsedMaterial[]): string | null {
  if (materials.length === 0) return null;
  return materials.map((m) => `${getAsMaterialLabel(m.code)} ×${m.qty}`).join(", ");
}
