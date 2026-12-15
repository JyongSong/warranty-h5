"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { AsSymptomCategory } from "@/lib/installation/as/symptom-codes";
import { AS_MODELS } from "@/lib/installation/as/models";
import {
  createAsOrderAction,
  lookupAsOrderNoAction,
  lookupOriginalInstallerAction,
  recommendAsInstallersAction,
  type AsOrderNoLookupResult,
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
const btnSecondary = "h-9 rounded-md border border-zinc-300 bg-white px-3 text-sm font-semibold text-zinc-700 disabled:text-zinc-400";

type SelectedInstaller = { id: string; name: string; from: "original" | "address" | "search" } | null;
type AssignMode = "agent" | "installer" | "later";

const FROM_LABEL: Record<NonNullable<SelectedInstaller>["from"], string> = {
  original: "원 시공 이력",
  address: "주소 추천",
  search: "이름 검색",
};

const ERROR_TEXT: Record<string, string> = {
  CUSTOMER_NAME_REQUIRED: "고객명을 입력하세요.",
  CUSTOMER_PHONE_REQUIRED: "연락처를 입력하세요.",
  ADDRESS_REQUIRED: "주소를 입력하세요.",
  WARRANTY_TYPE_REQUIRED: "유무상을 고르세요.",
  MODEL_NAME_REQUIRED: "모델명을 고르세요.",
  INVALID_SYMPTOM_CODE: "증상 코드를 고르세요.",
  SYMPTOM_CODE_REQUIRED: "증상 코드를 고르세요.",
  SYMPTOM_DETAIL_REQUIRED: "접수 내용을 입력하세요.",
  AGENT_NOT_CONFIGURED: "총판 계정이 설정되지 않았습니다.",
};

export default function AsRegisterClient({
  categories,
  installers,
  agent,
  adminName,
}: {
  categories: AsSymptomCategory[];
  installers: AsAssignableInstaller[];
  agent: AsAgentInfo;
  /** 접수하는 관리자 = 담당자 */
  adminName: string;
}) {
  const router = useRouter();
  // 대부분 총판 대행이라 기본값으로 둔다. 총판 계정이 없으면 기사 지정부터.
  const [mode, setMode] = useState<AssignMode>(agent ? "agent" : "installer");
  const [orderNo, setOrderNo] = useState("");
  const [lookup, setLookup] = useState<AsOrderNoLookupResult | null>(null);
  const [lookupNo, setLookupNo] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [address, setAddress] = useState("");
  const [warrantyType, setWarrantyType] = useState<"" | "FREE" | "PAID">("");
  const [modelName, setModelName] = useState("");
  const [shipDate, setShipDate] = useState("");
  const [installDate, setInstallDate] = useState("");
  const [categoryCode, setCategoryCode] = useState(categories[0]?.code ?? "");
  const [symptomCode, setSymptomCode] = useState("");
  const [symptomDetail, setSymptomDetail] = useState("");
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

  const missing = [
    !customerName.trim() && "고객명",
    customerPhone.replace(/\D/g, "").length < 9 && "연락처",
    !address.trim() && "주소",
    !warrantyType && "유무상",
    !modelName && "모델명",
    !symptomCode && "증상 코드",
    !symptomDetail.trim() && "접수 내용",
  ].filter(Boolean) as string[];
  const canSubmit = missing.length === 0 && !busy && (mode !== "agent" || agent !== null);

  async function lookupOrderNo() {
    const no = orderNo.trim();
    if (!no) return;
    setBusy(true);
    setError(null);
    const res = await lookupAsOrderNoAction(no);
    setBusy(false);
    if (!res.ok) {
      setError("조회에 실패했습니다.");
      return;
    }
    setLookup(res.result);
    setLookupNo(no);
  }

  // 조회 결과로 채울 수 있는 칸만 덮어쓴다. 채운 뒤에도 담당자가 고칠 수 있다.
  function applyLookup() {
    if (!lookup) return;
    const erp = lookup.erp;
    const install = lookup.installs[0];
    const name = erp?.customerName ?? install?.customerName;
    const addr = erp?.address ?? install?.address;
    if (name) setCustomerName(name);
    if (erp?.phone) setCustomerPhone(erp.phone);
    if (addr) setAddress(addr);
    if (erp?.model) setModelName(erp.model);
    if (erp?.shipDate) setShipDate(erp.shipDate);
    if (install?.installDate) setInstallDate(install.installDate);
    if (install?.installationOrderId) setOriginalInstallationOrderId(install.installationOrderId);
  }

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
      warrantyType,
      modelName,
      shipDate: shipDate || null,
      installDate: installDate || null,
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
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h1 className="mb-1 text-lg font-bold text-zinc-900">A/S 등록</h1>
          <p className="text-sm text-zinc-500">고객·증상 정보를 입력하고 총판 대행 또는 기사에게 보냅니다.</p>
        </div>
        <div className="shrink-0 rounded-md bg-zinc-100 px-3 py-1.5 text-sm text-zinc-700">
          담당자 <b>{adminName}</b>
        </div>
      </div>

      <div className="grid gap-4 rounded-lg border border-zinc-200 bg-white p-4">
        {/* 연결 주문번호 조회 */}
        <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3">
          <Field label="주문번호 (선택)">
            <div className="flex gap-2">
              <input
                className={input}
                value={orderNo}
                onChange={(e) => setOrderNo(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    lookupOrderNo();
                  }
                }}
                placeholder="쇼핑몰 주문번호 · 수주번호 · 출고번호"
              />
              <button
                type="button"
                className={`${btnSecondary} shrink-0 whitespace-nowrap`}
                disabled={busy || !orderNo.trim()}
                onClick={lookupOrderNo}
              >
                조회
              </button>
            </div>
          </Field>
          {lookup ? <LookupResult orderNo={lookupNo} result={lookup} onApply={applyLookup} /> : null}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="고객명 *">
            <input className={input} value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </Field>
          <Field label="연락처 *">
            <input className={input} value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} inputMode="tel" placeholder="010-1234-5678" />
          </Field>
        </div>
        <Field label="주소 *">
          <input className={input} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="서울 관악구 …" />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="유무상 *">
            <div className="flex h-9 gap-2">
              {(
                [
                  ["FREE", "무상"],
                  ["PAID", "유상"],
                ] as const
              ).map(([value, text]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setWarrantyType(value)}
                  className={`flex-1 rounded-md text-sm font-semibold ${
                    warrantyType === value ? "bg-zinc-900 text-white" : "border border-zinc-300 bg-white text-zinc-700"
                  }`}
                >
                  {text}
                </button>
              ))}
            </div>
          </Field>
          <Field label="모델명 *">
            <select className={input} value={modelName} onChange={(e) => setModelName(e.target.value)}>
              <option value="">선택</option>
              {AS_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="출고일">
            <input type="date" className={input} value={shipDate} onChange={(e) => setShipDate(e.target.value)} />
          </Field>
          <Field label="설치일">
            <input type="date" className={input} value={installDate} onChange={(e) => setInstallDate(e.target.value)} />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="증상 분류 *">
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
          <Field label="증상 코드 *">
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
        <Field label="접수 내용 (상세 증상) *">
          <textarea
            className="min-h-[72px] w-full rounded-md border border-zinc-300 p-3 text-sm text-zinc-900 outline-none focus:border-zinc-950"
            value={symptomDetail}
            onChange={(e) => setSymptomDetail(e.target.value)}
          />
        </Field>
        <Field label="메모">
          <input className={input} value={memo} onChange={(e) => setMemo(e.target.value)} />
        </Field>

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
                  onSelect={(i) => setSelected({ id: i.id, name: i.name, from: "search" })}
                />
              </div>
              {selected ? (
                <div className="mb-2 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                  지정됨: <b>{selected.name}</b> ({FROM_LABEL[selected.from]})
                  <button type="button" className="ml-2 text-xs text-zinc-500 underline" onClick={() => setSelected(null)}>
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
                      onClick={() => setSelected({ id: c.installerId, name: c.name, from: "address" })}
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
        {error ? <div className="text-sm text-red-600">등록 실패: {ERROR_TEXT[error] ?? error}</div> : null}
        {missing.length > 0 ? (
          <div className="text-right text-xs text-zinc-500">필수 입력: {missing.join(", ")}</div>
        ) : null}

        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={() => router.push("/backoffice/as/search")}>
            취소
          </button>
          <button type="button" className={btnPrimary} disabled={!canSubmit} onClick={submit}>
            {busy ? "처리 중…" : "접수"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 주문번호 조회 결과: ERP 주문 + 우리 시스템 설치 기록. 「정보 적용」으로 아래 칸을 채운다. */
function LookupResult({
  orderNo,
  result,
  onApply,
}: {
  orderNo: string;
  result: AsOrderNoLookupResult;
  onApply: () => void;
}) {
  const { erp, erpFailed, installs } = result;
  const canApply = Boolean(erp) || installs.length > 0;
  return (
    <div className="mt-3 grid gap-2 text-sm">
      <div className="rounded-md border border-zinc-200 bg-white p-3">
        <div className="mb-1 text-xs font-semibold text-zinc-500">ERP · {orderNo}</div>
        {erp ? (
          <div className="grid gap-0.5">
            <Info label="출고일" value={erp.shipDate ?? "출고 기록 없음"} />
            <Info label="납기일" value={erp.dueDate ?? "-"} />
            <Info label="고객" value={[erp.customerName, erp.phone].filter(Boolean).join(" · ") || "-"} />
            <Info label="주소" value={erp.address ?? "-"} />
            <Info label="품목" value={erp.items ?? "-"} />
          </div>
        ) : erpFailed ? (
          <div className="text-red-600">ERP 조회에 실패했습니다. 잠시 후 다시 조회하세요.</div>
        ) : (
          <div className="text-zinc-500">ERP 에서 이 주문번호를 찾지 못했습니다.</div>
        )}
      </div>

      <div className="rounded-md border border-zinc-200 bg-white p-3">
        <div className="mb-1 text-xs font-semibold text-zinc-500">우리 시스템 설치 기록</div>
        {installs.length === 0 ? (
          <div className="text-zinc-500">설치 기록이 없습니다.</div>
        ) : (
          <div className="grid gap-1">
            {installs.map((r, i) => (
              <div key={r.installationOrderId ?? i} className="flex flex-wrap gap-x-3">
                <span>
                  설치일 <b>{r.installDate ?? "미완료"}</b>
                </span>
                <span>
                  기사 <b>{r.installerName ?? "-"}</b>
                  {r.branch && r.branch !== r.installerName ? ` · ${r.branch}` : ""}
                </span>
                {r.installationOrderId ? (
                  <a
                    className="text-blue-600 underline"
                    href={`/backoffice/installations/${r.installationOrderId}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    설치 건 보기
                  </a>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {canApply ? (
        <div className="flex items-center justify-end gap-2">
          <span className="text-xs text-zinc-500">고객명·연락처·주소·모델명·출고일·설치일을 채웁니다</span>
          <button type="button" className={btnPrimary} onClick={onApply}>
            정보 적용
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Info({ label: text, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[56px_1fr] gap-2">
      <span className="text-zinc-500">{text}</span>
      <span className="text-zinc-900">{value}</span>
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
