import type { StatementView } from "./statements";

type StageInput = Pick<StatementView, "flow" | "paidAt" | "ntsSendState" | "evidenceStatus" | "payDeferred" | "payYm" | "ntsConfirmNum">;

/**
 * 정산서 하나의 진행 단계(백오피스 화면·엑셀 공용). cls 는 화면 배지 색.
 */
export function statementStage(s: StageInput): { text: string; cls: string } {
  if (!s.flow) return { text: "증빙 종류 미선택", cls: "bg-zinc-100 text-zinc-600" };
  if (s.flow === "TAX") {
    if (s.paidAt) return { text: "지급 완료", cls: "bg-emerald-100 text-emerald-800" };
    if (s.ntsSendState === "FAILED") return { text: "국세청 전송 실패", cls: "bg-red-100 text-red-700" };
    if (s.evidenceStatus === "CONFIRMED" && s.payDeferred) {
      return { text: `기한 후 제출 · ${Number(s.payYm.slice(5))}월 지급`, cls: "bg-amber-100 text-amber-800" };
    }
    if (s.evidenceStatus === "CONFIRMED") {
      return { text: s.ntsConfirmNum ? "지급 대기 · 앱 발행" : "지급 대기", cls: "bg-blue-100 text-blue-800" };
    }
    if (s.evidenceStatus === "SUBMITTED") return { text: "계산서 확인 필요", cls: "bg-amber-100 text-amber-800" };
    if (s.evidenceStatus === "REJECTED") return { text: "계산서 반려", cls: "bg-red-100 text-red-700" };
    return { text: "계산서 대기", cls: "bg-zinc-100 text-zinc-600" };
  }
  // 현금영수증: 세금계산서와 같은 순서(영수증 → 확인 → 지급)
  if (s.paidAt) {
    // 2026-12 전 방식(지급 뒤 영수증)으로 지급된 건
    if (s.evidenceStatus === "CONFIRMED") return { text: "지급 완료", cls: "bg-emerald-100 text-emerald-800" };
    if (s.evidenceStatus === "SUBMITTED") return { text: "영수증 확인 필요", cls: "bg-amber-100 text-amber-800" };
    return { text: "지급 완료 · 영수증 대기", cls: "bg-red-100 text-red-700" };
  }
  if (s.evidenceStatus === "CONFIRMED" && s.payDeferred) {
    return { text: `기한 후 제출 · ${Number(s.payYm.slice(5))}월 지급`, cls: "bg-amber-100 text-amber-800" };
  }
  if (s.evidenceStatus === "CONFIRMED") return { text: "지급 대기", cls: "bg-blue-100 text-blue-800" };
  if (s.evidenceStatus === "SUBMITTED") return { text: "영수증 확인 필요", cls: "bg-amber-100 text-amber-800" };
  if (s.evidenceStatus === "REJECTED") return { text: "영수증 반려", cls: "bg-red-100 text-red-700" };
  return { text: "영수증 대기", cls: "bg-zinc-100 text-zinc-600" };
}
