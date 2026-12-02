import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/adminAuth";
import { isValidYm } from "@/lib/installation/settlement/statements";
import { buildMonthStatementWorkbook } from "@/lib/installation/settlement/statement-excel";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * 그 달 정산서 전체 엑셀(증빙 사진 포함).
 * 계좌번호가 들어가므로 수정 권한(edit)이 있는 관리자만 받는다.
 */
export async function GET(req: NextRequest) {
  const { errorResponse } = await requireAdminApi("edit");
  if (errorResponse) return errorResponse;

  const ym = new URL(req.url).searchParams.get("ym") ?? "";
  if (!isValidYm(ym)) return NextResponse.json({ error: "YM_INVALID" }, { status: 400 });

  try {
    const body = await buildMonthStatementWorkbook(ym);
    const filename = `정산서_${ym}.xlsx`;
    return new NextResponse(body, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: unknown) {
    console.error("[api/settlement/statements/export]", err);
    return NextResponse.json({ error: "EXPORT_FAILED" }, { status: 500 });
  }
}
