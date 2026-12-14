"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { AsSymptomCategory } from "@/lib/installation/as/symptom-codes";
import {
  createAsOrderAction,
  lookupOriginalInstallerAction,
  recommendAsInstallersAction,
} from "../actions";
import type {
  AsAgentInfo,
  AsAssignableInstaller,
  AsInstallerRecommendation,
  AsOriginalInstallRecord,
} from "@/lib/installation/as/service";
import OriginalInstallCards from "../OriginalInstallCards";
import InstallerNameSearch from "../InstallerNameSearch";

const input = "h-9 w-full rounded-md border border-zinc-300 px-3 text-sm text-zinc-900 outline-none focus:border-zinc-950";
const label = "text-xs font-semibold text-zinc-600";
const btnPrimary = "h-9 rounded-md bg-zinc-900 px-4 text-sm font-semibold text-white disabled:bg-zinc-400";
const btnSecondary = "h-9 rounded-md border border-zinc-300 bg-white px-3 text-sm font-semibold text-zinc-700";

type SelectedInstaller = { id: string; name: string; from: "original" | "address" | "search" } | null;
type AssignMode = "agent" | "installer" | "later";

const FROM_LABEL: Record<NonNullable<SelectedInstaller>["from"], string> = {
  original: "원 시공 이력",
  address: "주소 추천",
  search: "이름 검색",
};

export default function AsRegisterClient({
  categories,
  installers,
  agent,
}: {
  categories: AsSymptomCategory[];
  installers: AsAssignableInstaller[];
  agent: AsAgentInfo;
}) {
  const router = useRouter();
  // 대부분 총판 대행이라 기본값으로 둔다. 총판 계정이 없으면 기사 지정부터.
  const [mode, setMode] = useState<AssignMode>(agent ? "agent" : "installer");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [address, setAddress] = useState("");
  const [categoryCode, setCategoryCode] = useState(categories[0]?.code ?? "");
  const [symptomCode, setSymptomCode] = useState("");
  const [symptomDetail, setSymptomDetail] = useState("");
  const [orderNo, setOrderNo] = useState("");
  const [memo, setMemo] = useState("");
  const [selected, setSelected] = useState<SelectedInstaller>(null);
  const [originalInstallationOrderId, setOriginalInstallationOrderId] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<AsInstallerRecommendation[]>([]);
  const [history, setHistory] = useState<AsOriginalInstallRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const symptoms = useMemo(
    () => categories.find((c) => c.code === categoryCode)?.symptoms ?? [],
    [categories, categoryCode],
  );

  const canSubmit = symptomCode.length > 0 && !busy && (mode !== "agent" || agent !== null);

  async function findOriginal() {
    setBusy(true);
    setError(null);
    setNotice(null);
    setHistory([]);
    const res = await lookupOriginalInstallerAction({
      orderNo,
      phone: customerPhone,
      customerName,
      address,
    });
    setBusy(false);
    if (!res.ok) {
      setError("조회에 실패했습니다.");
      return;
    }
    setHistory(res.records);
    if (res.records.length === 0) {
      setNotice(
        "원 설치 이력을 찾지 못했습니다. 안심번호(0503…)로 접수된 건은 전화로 찾히지 않으니 주소나 고객명을 채우고 다시 조회해 보세요.",
      );
    }
  }

  async function recommendByAddress() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await recommendAsInstallersAction(address);
    setBusy(false);
    if (!res.ok) {
      setError("추천에 실패했습니다.");
      return;
    }
    setCandidates(res.recommendations);
    setHistory([]);
    if (res.recommendations.length === 0) setNotice("주소에 맞는 후보가 없습니다.");
  }

  async function submit() {
    setBusy(true);
    setError(null);
    const res = await createAsOrderAction({
      customerName,
      customerPhone,
      address,
      symptomCode,
      symptomDetail,
      orderNo,
      memo,
      originalInstallationOrderId,
      assignToAgent: mode === "agent",
      assignInstallerId: mode === "installer" ? (selected?.id ?? null) : null,
    });
    setBusy(false);
    if (res.ok) {
      router.push("/backoffice/as/search");
    } else {
      setError(res.error);
    }
  }

  return (
    <div className="mx-auto max-w-2xl p-4">
      <h1 className="mb-1 text-lg font-bold text-zinc-900">A/S 등록</h1>
      <p className="mb-4 text-sm text-zinc-500">고객·증상 정보를 입력하고 총판 대행 또는 기사에게 보냅니다.</p>

      <div className="grid gap-4 rounded-lg border border-zinc-200 bg-white p-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="고객명">
            <input className={input} value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </Field>
          <Field label="연락처">
            <input className={input} value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} inputMode="tel" placeholder="010-1234-5678" />
          </Field>
        </div>
        <Field label="주소">
          <input className={input} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="서울 관악구 …" />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="증상 분류">
            <select
              className={input}
              value={categoryCode}
              onChange={(e) => {
                setCategoryCode(e.target.value);
                setSymptomCode("");
              }}
            >
              {categories.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="증상 코드 (필수)">
            <select className={input} value={symptomCode} onChange={(e) => setSymptomCode(e.target.value)}>
              <option value="">선택</option>
              {symptoms.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} · {s.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="상세 증상">
          <textarea
            className="min-h-[72px] w-full rounded-md border border-zinc-300 p-3 text-sm text-zinc-900 outline-none focus:border-zinc-950"
            value={symptomDetail}
            onChange={(e) => setSymptomDetail(e.target.value)}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="연결 주문번호">
            <input className={input} value={orderNo} onChange={(e) => setOrderNo(e.target.value)} placeholder="ISU…" />
          </Field>
          <Field label="메모">
            <input className={input} value={memo} onChange={(e) => setMemo(e.target.value)} />
          </Field>
        </div>

        <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3">
          <div className="mb-2 text-xs font-semibold text-zinc-600">배정</div>
          <div className="mb-3 flex flex-wrap gap-2">
            {(
              [
                ["agent", "총판 대행"],
                ["installer", "기사 지정"],
                ["later", "나중에 배정"],
              ] as const
            ).map(([value, text]) => (
              <button
                key={value}
                type="button"
                onClick={() => setMode(value)}
                className={`h-9 rounded-md px-3 text-sm font-semibold ${
                  mode === value
                    ? value === "agent"
                      ? "bg-violet-700 text-white"
                      : "bg-zinc-900 text-white"
                    : "border border-zinc-300 bg-white text-zinc-700"
                }`}
              >
                {text}
              </button>
            ))}
          </div>

          {mode === "agent" ? (
            agent ? (
              <div className="rounded-md bg-violet-50 px-3 py-2 text-sm text-violet-900">
                등록과 함께 총판 <b>{agent.name}</b>
                {agent.branch ? ` · ${agent.branch}` : ""} 에게 보냅니다. 용역비는 총판이 처리 완료 때 입력합니다.
              </div>
            ) : (
              <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                총판 계정이 설정되지 않았습니다. 기사 지정이나 나중에 배정을 고르세요.
              </div>
            )
          ) : null}

          {mode === "later" ? (
            <div className="text-sm text-zinc-500">접수만 하고, A/S 상세에서 나중에 배정합니다.</div>
          ) : null}

          {mode === "installer" ? (
            <>
              <div className="mb-2 flex flex-wrap gap-2">
                <button type="button" className={btnSecondary} disabled={busy} onClick={findOriginal}>
                  원 시공 이력 찾기 (주문번호·전화·주소·이름)
                </button>
                <button type="button" className={btnSecondary} disabled={busy} onClick={recommendByAddress}>
                  주소로 기사 추천
                </button>
              </div>
              <div className="mb-2">
                <InstallerNameSearch
                  installers={installers}
                  disabled={busy}
                  onSelect={(i) => {
                    setSelected({ id: i.id, name: i.name, from: "search" });
                    setOriginalInstallationOrderId(null);
                  }}
                />
              </div>
              {selected ? (
                <div className="mb-2 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                  지정됨: <b>{selected.name}</b> ({FROM_LABEL[selected.from]})
                  <button
                    type="button"
                    className="ml-2 text-xs text-zinc-500 underline"
                    onClick={() => {
                      setSelected(null);
                      setOriginalInstallationOrderId(null);
                    }}
                  >
                    해제
                  </button>
                </div>
              ) : (
                <div className="mb-2 text-sm text-zinc-500">미지정 시 접수만 되고 나중에 배정합니다.</div>
              )}
              {history.length > 0 ? (
                <div className="mb-2">
                  <OriginalInstallCards
                    records={history}
                    onSelect={(installer) => setSelected({ ...installer, from: "original" })}
                    onLinkOrder={setOriginalInstallationOrderId}
                  />
                </div>
              ) : null}
              {candidates.length > 0 ? (
                <div className="grid gap-1">
                  {candidates.map((c) => (
                    <button
                      key={c.installerId}
                      type="button"
                      onClick={() => {
                        setSelected({ id: c.installerId, name: c.name, from: "address" });
                        setOriginalInstallationOrderId(null);
                      }}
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
            </>
          ) : null}
        </div>

        {notice ? <div className="text-sm text-zinc-600">{notice}</div> : null}
        {error ? <div className="text-sm text-red-600">등록 실패: {error}</div> : null}

        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={() => router.push("/backoffice/as/search")}>
            취소
          </button>
          <button type="button" className={btnPrimary} disabled={!canSubmit} onClick={submit}>
            {busy ? "처리 중…" : "등록"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({ label: text, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className={label}>{text}</span>
      {children}
    </label>
  );
}
