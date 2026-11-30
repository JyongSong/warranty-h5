import { NextResponse } from "next/server";
import {
  fetchDispatchShadowComparison,
  fetchDispatchShadowSnapshot,
  isDispatchShadowAuthorized,
  parseComparisonRange,
} from "@/lib/installation/dispatch-shadow/report";

// 자동 배정 시범 기간 — SongGPT 가 읽는 읽기 전용 API. 쓰기 메서드는 두지 않는다.
// GET /api/internal/dispatch-shadow/snapshot
// GET /api/internal/dispatch-shadow/comparison?from=YYYY-MM-DD&to=YYYY-MM-DD
// 인증: Authorization: Bearer <DISPATCH_SHADOW_API_KEY>
// 형식: claudedocs/dispatch-shadow-api.md
export const dynamic = "force-dynamic";

const RESOURCES = ["snapshot", "comparison"] as const;

export async function GET(req: Request, { params }: { params: Promise<{ resource: string }> }) {
  if (!isDispatchShadowAuthorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { resource } = await params;
  if (!(RESOURCES as readonly string[]).includes(resource)) {
    return NextResponse.json({ error: `Unknown resource. Available: ${RESOURCES.join(", ")}` }, { status: 404 });
  }

  try {
    if (resource === "snapshot") {
      const { piiDecryptFailures, ...body } = await fetchDispatchShadowSnapshot();
      // 고객 주소가 담긴 응답이라 언제 얼마나 가져갔는지 남긴다
      console.info("[api/dispatch-shadow]", { resource, rows: body.orders.length });
      if (piiDecryptFailures > 0) console.warn("[api/dispatch-shadow] PII 복호화 실패", { piiDecryptFailures });
      return NextResponse.json(body, {
        headers: { "Cache-Control": "no-store", "X-Pii-Decrypt-Failures": String(piiDecryptFailures) },
      });
    }

    const range = parseComparisonRange(new URL(req.url).searchParams);
    if ("error" in range) return NextResponse.json({ error: range.error }, { status: 400 });
    const body = await fetchDispatchShadowComparison(range);
    console.info("[api/dispatch-shadow]", { resource, rows: body.orders.length });
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(`[api/dispatch-shadow/${resource}]`, error);
    return NextResponse.json({ error: "데이터 조회에 실패했습니다." }, { status: 500 });
  }
}
