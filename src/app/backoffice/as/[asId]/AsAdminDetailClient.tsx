"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type {
  AsAdminDetail,
  AsAgentInfo,
  AsAssignableInstaller,
  AsInstallerRecommendation,
  AsOriginalInstallRecord,
} from "@/lib/installation/as/service";
import type { CompletionPhoto } from "@/lib/installer/storage";
import OriginalInstallCards from "../OriginalInstallCards";
import { AS_WARRANTY_LABEL } from "@/lib/installation/as/models";
import { formatAsMaterials } from "@/lib/installation/as/materials";
import InstallerNameSearch from "../InstallerNameSearch";
import {
  approveAsCompletionAction,
  assignAsOrderAction,
  assignAsOrderToAgentAction,
  cancelAsOrderAction,
  lookupOriginalInstallerAction,
  recommendAsInstallersAction,
  rejectAsCompletionAction,
} from "../actions";

const STATUS_LABEL: Record<string, string> = {
  WAITING_ASSIGNMENT: "배정 대기",
  WAITING_INSTALLER_RESPONSE: "기사 응답 대기",
  INSTALLER_ASSIGNED: "처리 중",
  WAITING_HQ_REVIEW: "검수 대기",
  COMPLETED: "완료",
  CANCELLED: "취소",
};

const btn = "h-9 rounded-md bg-zinc-900 px-4 text-sm font-semibold text-white disabled:bg-zinc-400";
const btnSec = "h-9 rounded-md border border-zinc-300 bg-white px-3 text-sm font-semibold text-zinc-700";
const btnDanger = "h-9 rounded-md border border-red-500 bg-white px-3 text-sm font-semibold text-red-600";

const ERROR_TEXT: Record<string, string> = {
  AGENT_NOT_CONFIGURED: "총판 계정이 설정되지 않았습니다.",
  AS_ORDER_NOT_ASSIGNABLE: "배정 대기 상태가 아니라 배정할 수 없습니다. 새로고침해 주세요.",
  INSTALLER_NOT_AVAILABLE: "재직 중인 기사가 아닙니다.",
};

export default function AsAdminDetailClient({
  detail,
  installers,
  agent,
}: {
  detail: AsAdminDetail;
  installers: AsAssignableInstaller[];
  agent: AsAgentInfo;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<AsInstallerRecommendation[]>([]);
  const [history, setHistory] = useState<AsOriginalInstallRecord[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");

  async function run(fn: () => Promise<{ ok: true } | { ok: false; error: string }>) {
    setBusy(true);
    setError(null);
    const res = await fn();
    setBusy(false);
    if (res.ok) router.refresh();
    else setError(res.error);
  }

  // 이력이 나와도 바로 배정하지 않는다. ERP 원장은 기사를 37%만 채워 두기
  // 때문에 대부분은 업체까지만 알 수 있고, 누구를 보낼지는 담당자가 고른다.
  async function findOriginal() {
    setBusy(true);
    setError(null);
    setNotice(null);
    setHistory([]);
    const res = await lookupOriginalInstallerAction({
      orderNo: detail.orderNo ?? "",
      phone: detail.customerPhone ?? "",
      customerName: detail.customerName ?? "",
      address: detail.address ?? "",
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setHistory(res.records);
    if (res.records.length === 0) {
      setNotice("원 시공 이력을 찾지 못했습니다. 주소로 추천하거나 직접 지정하세요.");
    }
  }

  async function recommend() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await recommendAsInstallersAction(detail.address ?? "");
    setBusy(false);
    if (res.ok) {
      setCandidates(res.recommendations);
      setHistory([]);
    } else setError(res.error);
  }

  return (
    <div className="mx-auto max-w-2xl p-4">
      <button className="mb-2 text-sm font-semibold text-zinc-500" onClick={() => router.push("/backoffice/as/search")}>
        ← 목록으로
      </button>
      <div className="mb-3 flex items-center justify-between">
        <h1 className="text-lg font-bold text-zinc-900">A/S 상세</h1>
        <span className="rounded-full bg-zinc-100 px-3 py-1 text-sm font-semibold text-zinc-700">
          {STATUS_LABEL[detail.status] ?? detail.status}
        </span>
      </div>

      <div className="grid gap-2 rounded-lg border border-zinc-200 bg-white p-4 text-sm">
        <Row label="증상" value={`${detail.symptomCode} · ${detail.symptomLabel}`} />
        {detail.symptomDetail ? <Row label="접수 내용" value={detail.symptomDetail} /> : null}
        <Row label="고객" value={detail.customerName ?? "-"} />
        <Row label="연락처" value={detail.customerPhone ?? "-"} />
        <Row label="주소" value={detail.address ?? "-"} />
        <Row label="유무상" value={detail.warrantyType ? (AS_WARRANTY_LABEL[detail.warrantyType] ?? detail.warrantyType) : "-"} />
        <Row label="모델명" value={detail.modelName ?? "-"} />
        <Row label="주문번호" value={detail.orderNo ?? "-"} />
        <Row label="출고일" value={detail.shipDate ?? "-"} />
        <Row label="설치일" value={detail.installDate ?? "-"} />
        {detail.memo ? <Row label="메모" value={detail.memo} /> : null}
        <Row label="담당자" value={detail.createdByName ?? "-"} />
        <Row
          label="담당 기사"
          value={`${detail.installerName ?? "미지정"}${detail.agentProxy ? " (총판 대행)" : ""}`}
        />
        {detail.installerRejectReason ? (
          <Row label="기사 거절 사유" value={detail.installerRejectReason} />
        ) : null}
      </div>

      {error ? <div className="mt-3 text-sm text-red-600">{ERROR_TEXT[error] ?? error}</div> : null}

      {/* Assign panel */}
      {detail.status === "WAITING_ASSIGNMENT" ? (
        <div className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 p-4">
          <div className="mb-2 text-sm font-semibold text-zinc-700">배정</div>
          <div className="mb-3 rounded-md border border-violet-200 bg-violet-50 p-3">
            {agent ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-violet-900">
                  총판 <b>{agent.name}</b>
                  {agent.branch ? ` · ${agent.branch}` : ""}
                </span>
                <button
                  className="h-9 rounded-md bg-violet-700 px-4 text-sm font-semibold text-white disabled:bg-zinc-400"
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm(`총판 ${agent.name} 에게 대행 배정할까요?`)) return;
                    run(() => assignAsOrderToAgentAction(detail.id));
                  }}
                >
                  총판 대행 배정
                </button>
              </div>
            ) : (
              <span className="text-sm text-red-700">총판 계정이 설정되지 않았습니다.</span>
            )}
          </div>
          <div className="mb-2 text-xs font-semibold text-zinc-600">또는 기사 지정</div>
          <div className="mb-2">
            <InstallerNameSearch
              installers={installers}
              disabled={busy}
              onSelect={(i) => {
                if (!window.confirm(`${i.name} 기사에게 배정할까요?`)) return;
                run(() => assignAsOrderAction(detail.id, i.id));
              }}
            />
          </div>
          <div className="mb-2 flex flex-wrap gap-2">
            <button className={btnSec} disabled={busy} onClick={findOriginal}>
              원 시공 이력 찾기
            </button>
            <button className={btnSec} disabled={busy} onClick={recommend}>
              주소로 기사 추천
            </button>
          </div>
          {notice ? <div className="mb-2 text-sm text-zinc-600">{notice}</div> : null}
          {history.length > 0 ? (
            <div className="mb-2">
              <OriginalInstallCards
                records={history}
                onSelect={(installer) => run(() => assignAsOrderAction(detail.id, installer.id))}
              />
            </div>
          ) : null}
          {candidates.length > 0 ? (
            <div className="grid gap-1">
              {candidates.map((c) => (
                <button
                  key={c.installerId}
                  disabled={busy}
                  onClick={() => run(() => assignAsOrderAction(detail.id, c.installerId))}
                  className="flex items-center justify-between rounded-md border border-zinc-200 bg-white px-3 py-2 text-left text-sm hover:border-zinc-400"
                >
                  <span>
                    {c.name} <span className="text-zinc-400">· {c.region ?? "-"}</span>
                  </span>
                  <span className="text-xs text-zinc-400">{c.matchTier ?? ""}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Review panel */}
      {detail.status === "WAITING_HQ_REVIEW" ? (
        <div className="mt-4 rounded-lg border border-zinc-200 bg-white p-4">
          <div className="mb-2 text-sm font-semibold text-zinc-700">완료 검수</div>
          <Row label="처리 내용" value={detail.resolutionDetail ?? "-"} />
          <Row label="용역비" value={detail.serviceFee != null ? `${detail.serviceFee.toLocaleString()}원` : "-"} />
          <Row label="AS 자재" value={formatAsMaterials(detail.usedMaterials) ?? "사용 안 함"} />
          {detail.photos.length > 0 ? (
            <PhotoGrid photos={detail.photos} />
          ) : (
            <div className="text-sm text-zinc-400">첨부 사진 없음</div>
          )}

          {!rejectOpen ? (
            <div className="mt-3 flex gap-2">
              <button className={btn} disabled={busy} onClick={() => run(() => approveAsCompletionAction(detail.id))}>
                승인 (완료 처리)
              </button>
              <button className={btnDanger} disabled={busy} onClick={() => setRejectOpen(true)}>
                반려
              </button>
            </div>
          ) : (
            <div className="mt-3">
              <textarea
                className="w-full rounded-md border border-zinc-300 p-2 text-sm"
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="반려 사유 (기사에게 전달됩니다)"
              />
              <div className="mt-2 flex gap-2">
                <button
                  className={btnDanger}
                  disabled={busy}
                  onClick={() => run(() => rejectAsCompletionAction(detail.id, reason))}
                >
                  반려 확정
                </button>
                <button className={btnSec} disabled={busy} onClick={() => setRejectOpen(false)}>
                  취소
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {/* Completed read-only */}
      {detail.status === "COMPLETED" ? (
        <div className="mt-4 rounded-lg border border-zinc-200 bg-white p-4">
          <div className="mb-2 text-sm font-semibold text-zinc-700">처리 결과</div>
          <Row label="처리 내용" value={detail.resolutionDetail ?? "-"} />
          <Row label="용역비" value={detail.serviceFee != null ? `${detail.serviceFee.toLocaleString()}원` : "-"} />
          <Row label="AS 자재" value={formatAsMaterials(detail.usedMaterials) ?? "사용 안 함"} />
          {detail.photos.length > 0 ? (
            <PhotoGrid photos={detail.photos} />
          ) : null}
        </div>
      ) : null}

      {detail.status !== "COMPLETED" && detail.status !== "CANCELLED" ? (
        <div className="mt-4">
          <button
            className={btnSec}
            disabled={busy}
            onClick={() => {
              const r = window.prompt("취소 사유를 입력하세요");
              if (r && r.trim()) run(() => cancelAsOrderAction(detail.id, r.trim()));
            }}
          >
            A/S 취소
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 완료 사진 그리드. 서명 URL 을 못 만든 사진은 빼지 않고 빈 칸으로 남긴다.
 * 조용히 빼면 검수자가 "원래 이만큼만 올라왔다" 고 오해한 채 승인하게 된다.
 */
function PhotoGrid({ photos }: { photos: CompletionPhoto[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {photos.map((p, i) =>
        p.url ? (
          <a key={p.path} href={p.url} target="_blank" rel="noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={p.url}
              alt={`photo-${i + 1}`}
              className="h-24 w-24 rounded-md border border-zinc-200 object-cover"
            />
          </a>
        ) : (
          <div
            key={p.path}
            title={p.path}
            className="flex h-24 w-24 flex-col items-center justify-center rounded-md border border-dashed border-red-300 bg-red-50 text-center text-[11px] font-bold leading-tight text-red-700"
          >
            ⚠<br />
            불러오지 못함
          </div>
        ),
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[88px_1fr] gap-2 py-1">
      <div className="text-xs font-semibold text-zinc-500">{label}</div>
      <div className="text-zinc-900">{value}</div>
    </div>
  );
}
