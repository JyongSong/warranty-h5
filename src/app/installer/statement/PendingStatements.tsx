import Link from "next/link";
import type { CSSProperties } from "react";
import type { StatementView } from "@/lib/installation/settlement/statements";
import * as ui from "../ui";

/**
 * 「처리할 정산서」: 달과 관계없이 지금 제출해야 할 정산서를 한곳에 모은다.
 * 10·11월처럼 여러 달을 한꺼번에 발행하면 「이력·정산」을 달마다 넘겨 봐야 해서 놓치기 쉽다.
 */

const won = (n: number) => `${n.toLocaleString()}원`;
const ymLabel = (ym: string) => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const md = (date: string) => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;

function todo(s: StatementView): string {
  if (!s.infoStatus || !s.flow) return "정산 정보 등록 필요";
  if (s.evidenceStatus === "REJECTED") return "반려 · 다시 제출";
  return s.flow === "TAX" ? "세금계산서 제출 필요" : "현금영수증 제출 필요";
}

/** 「이력·정산」 맨 위에 두는 목록 */
export function PendingStatementsBox({ statements }: { statements: StatementView[] }) {
  if (statements.length === 0) return null;
  const upcoming = statements.filter((s) => !s.deadlinePassed).map((s) => s.invoiceDeadline).sort()[0];
  const late = statements.some((s) => s.deadlinePassed);
  return (
    <section style={box}>
      <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 8 }}>📄 처리할 정산서 {statements.length}장</div>
      {statements.map((s) => (
        <Link key={s.id} href={`/installer/statement/${s.id}`} style={row}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700 }}>
              {ymLabel(s.ym)} {s.seq > 1 ? `추가 정산서 ${s.seq - 1}` : "정산서"}
            </div>
            <div style={{ fontSize: 13, color: "#71717a" }}>{won(s.payAmount)}</div>
          </div>
          <span style={ui.badge("#fee2e2", "#991b1b")}>{todo(s)} ›</span>
        </Link>
      ))}
      <p style={note}>
        {upcoming
          ? `${md(upcoming)}까지 ${statements.length > 1 ? "모두 " : ""}제출하시면 ${Number(upcoming.slice(5, 7))}월 중에 지급됩니다.`
          : null}
        {late ? `${upcoming ? " " : ""}기한이 지난 정산서도 지금 제출하시면 다음 달 중에 지급됩니다.` : null}
      </p>
    </section>
  );
}

/** 홈(설치) 화면 위쪽 한 줄 안내 */
export function PendingStatementsBanner({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <Link href="/installer/history" style={banner}>
      <span>
        📄 처리할 정산서 <b>{count}장</b>이 있습니다
      </span>
      <span style={{ fontWeight: 800 }}>보기 ›</span>
    </Link>
  );
}

const box: CSSProperties = {
  ...ui.card,
  border: "1.5px solid #fca5a5",
  background: "#fff7f7",
};
const row: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 10,
  padding: "10px 0",
  borderTop: "1px solid #fde2e2",
  textDecoration: "none",
  color: "inherit",
};
const note: CSSProperties = { margin: "8px 0 0", fontSize: 13, color: "#991b1b", lineHeight: 1.5, wordBreak: "keep-all" };
const banner: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 10,
  padding: "12px 14px",
  marginBottom: 12,
  borderRadius: 12,
  background: "#fef2f2",
  border: "1px solid #fecaca",
  color: "#991b1b",
  fontSize: 14,
  textDecoration: "none",
};
