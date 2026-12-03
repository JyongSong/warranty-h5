"use client";

import Link from "next/link";
import Script from "next/script";
import { useMemo, useState } from "react";
import {
  ADMIN_ORDER_ITEM_CUSTOM,
  ADMIN_ORDER_ITEM_NAME_MAX,
  ADMIN_ORDER_ITEM_OPTIONS,
  ADMIN_ORDER_ITEM_QUANTITY_MAX,
  ADMIN_ORDER_ITEMS_MAX,
} from "@/lib/installation/orders/source/admin-order-items";
import { getBackofficeButtonClass } from "../backoffice-button-styles";
import { createManualOrderAction } from "./actions";

// ERP·CJ 어디에도 없는 예외 건을 관리자가 직접 접수한다.
// 접수하면 고객 입력 문자 없이 곧바로 기사 배정 단계로 들어간다.
// 최고 관리자는 「이미 설치 완료된 건」으로 접수할 수 있다: 이전 방식으로 배정해 설치가 끝난 건을
// 고른 기사가 설치일에 완료한 것으로 바로 「설치 완료」로 만들고 정산 금액을 확정한다.

export type BackfillInstallerOption = {
  id: string;
  name: string;
  phone: string;
  branch: string | null;
  active: boolean;
};

const CAPABILITY_OPTIONS = [
  { value: "NONE", label: "연동 없음" },
  { value: "DOORLOCK_AND_APP", label: "도어락 + 앱" },
  { value: "DOORLOCK_AND_APP_AND_HUB", label: "도어락 + 앱 + 허브" },
];

const TIME_SLOTS = ["오전 09:00 - 12:00", "오후 12:00 - 15:00", "오후 15:00 - 18:00", "상담 후 조율"];

const ERROR_MESSAGES: Record<string, string> = {
  UNAUTHORIZED: "로그인이 필요합니다.",
  FORBIDDEN: "권한이 없습니다.",
  CUSTOMER_NAME_REQUIRED: "고객 이름을 입력해 주세요.",
  CUSTOMER_NAME_TOO_LONG: "고객 이름이 너무 깁니다.",
  CUSTOMER_PHONE_INVALID: "전화번호를 확인해 주세요.",
  CUSTOMER_PHONE_IS_SAFE_NUMBER: "050 안심번호는 만료되므로 고객 실제 휴대폰 번호를 입력해 주세요.",
  CUSTOMER_PHONE_NOT_MOBILE: "휴대폰 번호(010 등)를 입력해 주세요.",
  INSTALL_ADDRESS_REQUIRED: "설치 주소를 입력해 주세요.",
  INSTALL_ADDRESS_UNPARSEABLE: "주소에서 시/도·시/군/구를 읽지 못했습니다. 주소 검색으로 입력해 주세요.",
  INSTALL_DATE_INVALID: "설치일을 확인해 주세요.",
  ORDER_NUMBER_TOO_LONG: "주문번호는 50자 이내로 입력해 주세요.",
  ORDER_NUMBER_INVALID: "주문번호에는 띄어쓰기나 쉼표를 넣을 수 없습니다.",
  ORDER_NUMBER_DUPLICATE: "이미 있는 주문번호입니다. 다른 번호를 입력해 주세요.",
  INSTALL_ITEMS_REQUIRED: "설치 품목을 1개 이상 넣어 주세요.",
  INSTALL_ITEMS_TOO_MANY: `설치 품목은 ${ADMIN_ORDER_ITEMS_MAX}개까지 넣을 수 있습니다.`,
  INSTALL_ITEM_INVALID: "설치 품목을 다시 골라 주세요.",
  INSTALL_ITEM_NAME_REQUIRED: "직접 입력 품목의 이름을 적어 주세요.",
  INSTALL_ITEM_NAME_TOO_LONG: `품목 이름은 ${ADMIN_ORDER_ITEM_NAME_MAX}자 이내로 적어 주세요.`,
  INSTALL_ITEM_QUANTITY_INVALID: `수량은 1~${ADMIN_ORDER_ITEM_QUANTITY_MAX} 사이로 입력해 주세요.`,
  NOTE_TOO_LONG: "메모는 1000자 이내로 입력해 주세요.",
  MANUAL_ORDER_CREATE_FAILED: "접수에 실패했습니다. 잠시 후 다시 시도해 주세요.",
  BACKFILL_INSTALL_DATE_FUTURE: "이미 설치가 끝난 건은 오늘 이후 날짜를 넣을 수 없습니다.",
  BACKFILL_INSTALLER_REQUIRED: "설치한 기사를 골라 주세요.",
  BACKFILL_INSTALLER_NOT_FOUND: "기사를 찾지 못했습니다. 다시 골라 주세요.",
  BACKFILL_CAPABILITY_INVALID: "연동 수준을 골라 주세요.",
  BACKFILL_EXTRA_AMOUNT_INVALID: "기타 금액은 0 이상의 숫자로 입력해 주세요.",
  BACKFILL_EXTRA_REASON_TOO_LONG: "기타 금액 사유는 200자 이내로 적어 주세요.",
};

type DaumPostcode = new (opts: { oncomplete: (data: { address: string }) => void }) => { open: () => void };

type ItemRow = {
  key: number;
  option: string;
  customName: string;
  quantity: string;
};

const inputClass =
  "h-9 min-w-0 rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-800 outline-none focus:border-zinc-950";
const labelClass = "text-xs font-bold text-zinc-600";

let nextItemKey = 1;
function newItemRow(): ItemRow {
  return {
    key: nextItemKey++,
    option: ADMIN_ORDER_ITEM_OPTIONS[0].value,
    customName: "",
    quantity: "1",
  };
}

export default function ManualOrderPanel({
  initialOrderNumber,
  backfillInstallers,
}: {
  initialOrderNumber: string;
  /** 최고 관리자에게만 넘어온다. null 이면 「이미 설치 완료된 건」을 보여 주지 않는다. */
  backfillInstallers: BackfillInstallerOption[] | null;
}) {
  // 미리 채운 순번. 관리자가 바꾸지 않았으면 접수 때 겹쳐도 서버가 다음 순번으로 넘긴다.
  const [suggestedOrderNumber, setSuggestedOrderNumber] = useState(initialOrderNumber);
  const [orderNumber, setOrderNumber] = useState(initialOrderNumber);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [addressDetail, setAddressDetail] = useState("");
  const [installDate, setInstallDate] = useState("");
  const [timeSlot, setTimeSlot] = useState("");
  const [items, setItems] = useState<ItemRow[]>(() => [newItemRow()]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    id: string;
    orderNumber: string;
    settlementTotal: number | null;
  } | null>(null);
  const [backfill, setBackfill] = useState(false);
  const [installerQuery, setInstallerQuery] = useState("");
  const [installerId, setInstallerId] = useState("");
  const [capability, setCapability] = useState("");
  const [extraAmount, setExtraAmount] = useState("");
  const [extraReason, setExtraReason] = useState("");

  const filteredInstallers = useMemo(() => {
    if (!backfillInstallers) return [];
    const query = installerQuery.trim().replace(/-/g, "");
    if (!query) return backfillInstallers;
    return backfillInstallers.filter(
      (installer) =>
        installer.id === installerId ||
        installer.name.includes(query) ||
        (installer.branch ?? "").includes(query) ||
        installer.phone.replace(/\D/g, "").includes(query),
    );
  }, [backfillInstallers, installerQuery, installerId]);
  const selectedInstaller = backfillInstallers?.find((installer) => installer.id === installerId) ?? null;

  function reset() {
    setOrderNumber(suggestedOrderNumber);
    setName("");
    setPhone("");
    setAddress("");
    setAddressDetail("");
    setInstallDate("");
    setTimeSlot("");
    setItems([newItemRow()]);
    setNote("");
    setError(null);
    // 같은 기사의 건을 이어서 넣는 경우가 많아 기사·연동 수준은 남기고 금액만 비운다.
    setExtraAmount("");
    setExtraReason("");
  }

  function openPostcode() {
    const Postcode = (window as unknown as { daum?: { Postcode: DaumPostcode } }).daum?.Postcode;
    if (!Postcode) {
      setError("주소 검색을 불러오는 중입니다. 잠시 후 다시 눌러 주세요.");
      return;
    }
    new Postcode({ oncomplete: (data) => setAddress(data.address) }).open();
  }

  function updateItem(key: number, patch: Partial<ItemRow>) {
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }

  async function submit() {
    setError(null);
    if (!installDate) {
      setError(ERROR_MESSAGES.INSTALL_DATE_INVALID);
      return;
    }
    const extra = extraAmount.trim() === "" ? 0 : Number(extraAmount.replace(/,/g, ""));
    if (backfill) {
      if (!selectedInstaller) {
        setError(ERROR_MESSAGES.BACKFILL_INSTALLER_REQUIRED);
        return;
      }
      if (!capability) {
        setError(ERROR_MESSAGES.BACKFILL_CAPABILITY_INVALID);
        return;
      }
      if (!Number.isInteger(extra) || extra < 0) {
        setError(ERROR_MESSAGES.BACKFILL_EXTRA_AMOUNT_INVALID);
        return;
      }
    }
    const capabilityLabel = CAPABILITY_OPTIONS.find((option) => option.value === capability)?.label ?? "";
    const confirmed = window.confirm(
      backfill && selectedInstaller
        ? `${name.trim() || "고객"} 님 건을 이미 설치 완료된 건으로 접수할까요?\n\n` +
            `기사: ${selectedInstaller.name}\n설치일: ${installDate} (이 날짜의 달에 정산)\n연동 수준: ${capabilityLabel}` +
            (extra > 0 ? `\n기타 금액: ${extra.toLocaleString("ko-KR")}원` : "") +
            `\n\n배정 없이 바로 「설치 완료」가 되고 정산 금액이 확정됩니다. 고객·기사에게 문자는 가지 않습니다.`
        : `${name.trim() || "고객"} 님 주문을 접수할까요?\n고객 입력 문자 없이 바로 기사 배정 단계로 들어갑니다.`,
    );
    if (!confirmed) return;

    setBusy(true);
    try {
      const result = await createManualOrderAction({
        orderNumber,
        orderNumberAuto: orderNumber.trim() === suggestedOrderNumber,
        customerName: name,
        customerPhone: phone,
        installAddress: address,
        installAddressDetail: addressDetail,
        installDate,
        installTimeSlot: timeSlot,
        items: items.map((item) => ({
          option: item.option,
          customName: item.option === ADMIN_ORDER_ITEM_CUSTOM ? item.customName : null,
          quantity: Number(item.quantity),
        })),
        note,
        backfill: backfill
          ? {
              installerId,
              achievedAqaraAppCapability: capability,
              extraAmount: extra,
              extraReason,
            }
          : null,
      });
      if (!result.ok) {
        setError(ERROR_MESSAGES[result.error] ?? `접수하지 못했습니다. (${result.error})`);
        return;
      }
      setCreated({
        id: result.installationOrderId,
        orderNumber: result.orderNumber,
        settlementTotal: result.settlementTotal,
      });
      reset();
      setSuggestedOrderNumber(result.nextOrderNumber);
      setOrderNumber(result.nextOrderNumber);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      setError(ERROR_MESSAGES.MANUAL_ORDER_CREATE_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-2xl rounded-lg border border-zinc-200 bg-white p-4">
      <Script src="//t1.daumcdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js" strategy="lazyOnload" />
      <p className="text-xs text-zinc-500">
        ERP·CJ에 없는 예외 건을 관리자가 직접 접수합니다. 고객 입력 문자 없이 바로 기사 배정 단계로 들어갑니다.
      </p>

      {created ? (
        <p className="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700">
          {created.orderNumber} 접수했습니다.
          {created.settlementTotal !== null
            ? ` 설치 완료 처리, 정산 금액 ${created.settlementTotal.toLocaleString("ko-KR")}원.`
            : ""}{" "}
          <Link href={`/backoffice/installations/${created.id}`} className="underline">
            설치 건 보기
          </Link>
        </p>
      ) : null}

      <div className="mt-4 grid gap-3">
        {backfillInstallers ? (
          <div className={`rounded-md border p-3 ${backfill ? "border-amber-300 bg-amber-50" : "border-zinc-200"}`}>
            <label className="flex items-center gap-2 text-sm font-bold text-zinc-800">
              <input type="checkbox" checked={backfill} onChange={(event) => setBackfill(event.target.checked)} />
              이미 설치 완료된 건 (이전 방식으로 배정한 건 정산용)
            </label>
            <p className="mt-1 text-xs text-zinc-500">
              배정 없이 고른 기사가 설치일에 완료한 것으로 바로 「설치 완료」가 되고 정산 금액이 확정됩니다.
              금액은 기사 요율로 계산하고, 차액은 기타 금액으로 더합니다. 최고 관리자만 보입니다.
            </p>
            {backfill ? (
              <div className="mt-3 grid gap-3">
                <div className="grid gap-1">
                  <span className={labelClass}>설치한 기사</span>
                  <div className="flex flex-wrap gap-2">
                    <input
                      value={installerQuery}
                      onChange={(event) => setInstallerQuery(event.target.value)}
                      placeholder="이름·소속·전화번호로 찾기"
                      aria-label="기사 찾기"
                      className={`${inputClass} w-48`}
                    />
                    <select
                      value={installerId}
                      onChange={(event) => setInstallerId(event.target.value)}
                      aria-label="설치한 기사"
                      className={`${inputClass} min-w-64 flex-1`}
                    >
                      <option value="">기사 선택 ({filteredInstallers.length}명)</option>
                      {filteredInstallers.map((installer) => (
                        <option key={installer.id} value={installer.id}>
                          {installer.name}
                          {installer.branch ? ` · ${installer.branch}` : ""} · {installer.phone}
                          {installer.active ? "" : " (비활성)"}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1">
                    <span className={labelClass}>연동 수준 (연동비 계산)</span>
                    <select
                      value={capability}
                      onChange={(event) => setCapability(event.target.value)}
                      className={inputClass}
                    >
                      <option value="">선택</option>
                      {CAPABILITY_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-1">
                    <span className={labelClass}>기타 금액 (원, 차액이 있을 때만)</span>
                    <input
                      value={extraAmount}
                      onChange={(event) => setExtraAmount(event.target.value)}
                      inputMode="numeric"
                      placeholder="0"
                      className={inputClass}
                    />
                  </label>
                </div>
                {extraAmount.trim() && extraAmount.trim() !== "0" ? (
                  <label className="grid gap-1">
                    <span className={labelClass}>기타 금액 사유 (비우면 「이전 방식 배정 건 차액」)</span>
                    <input
                      value={extraReason}
                      onChange={(event) => setExtraReason(event.target.value)}
                      maxLength={200}
                      className={inputClass}
                    />
                  </label>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <label className="grid gap-1">
          <span className={labelClass}>주문번호 (자동으로 채워지며 바꿀 수 있습니다)</span>
          <input
            value={orderNumber}
            onChange={(event) => setOrderNumber(event.target.value)}
            maxLength={50}
            placeholder="비워 두면 자동 번호"
            className={`${inputClass} sm:w-72`}
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1">
            <span className={labelClass}>고객 이름</span>
            <input value={name} onChange={(event) => setName(event.target.value)} className={inputClass} />
          </label>
          <label className="grid gap-1">
            <span className={labelClass}>전화번호</span>
            <input
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              inputMode="tel"
              placeholder={backfill ? "010-0000-0000 (안심번호도 가능)" : "010-0000-0000"}
              className={inputClass}
            />
          </label>
        </div>

        <label className="grid gap-1">
          <span className={labelClass}>설치 주소</span>
          <div className="flex gap-2">
            <input
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="도로명 또는 지번 주소"
              className={`${inputClass} flex-1`}
            />
            <button
              type="button"
              onClick={openPostcode}
              className="shrink-0 rounded-md border border-zinc-300 px-3 text-sm font-semibold text-zinc-800 hover:bg-zinc-50"
            >
              주소 검색
            </button>
          </div>
        </label>
        <label className="grid gap-1">
          <span className={labelClass}>상세 주소</span>
          <input
            value={addressDetail}
            onChange={(event) => setAddressDetail(event.target.value)}
            placeholder="동/호수"
            className={inputClass}
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1">
            <span className={labelClass}>{backfill ? "실제 설치일 (이 달에 정산)" : "설치일"}</span>
            <input
              type="date"
              value={installDate}
              onChange={(event) => setInstallDate(event.target.value)}
              className={inputClass}
            />
          </label>
          <label className="grid gap-1">
            <span className={labelClass}>시간대</span>
            <select value={timeSlot} onChange={(event) => setTimeSlot(event.target.value)} className={inputClass}>
              <option value="">선택 안 함</option>
              {TIME_SLOTS.map((slot) => (
                <option key={slot} value={slot}>
                  {slot}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid gap-2">
          <span className={labelClass}>설치 품목</span>
          {items.map((item) => (
            <div key={item.key} className="flex flex-wrap items-center gap-2">
              <select
                value={item.option}
                onChange={(event) => updateItem(item.key, { option: event.target.value })}
                className={`${inputClass} w-64`}
                aria-label="설치 품목"
              >
                {ADMIN_ORDER_ITEM_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
                <option value={ADMIN_ORDER_ITEM_CUSTOM}>직접 입력</option>
              </select>
              {item.option === ADMIN_ORDER_ITEM_CUSTOM ? (
                <input
                  value={item.customName}
                  onChange={(event) => updateItem(item.key, { customName: event.target.value })}
                  maxLength={ADMIN_ORDER_ITEM_NAME_MAX}
                  placeholder="품목 이름"
                  aria-label="직접 입력 품목 이름"
                  className={`${inputClass} w-48`}
                />
              ) : null}
              <input
                type="number"
                min={1}
                max={ADMIN_ORDER_ITEM_QUANTITY_MAX}
                value={item.quantity}
                onChange={(event) => updateItem(item.key, { quantity: event.target.value })}
                aria-label="수량"
                className={`${inputClass} w-20`}
              />
              {items.length > 1 ? (
                <button
                  type="button"
                  onClick={() => setItems((current) => current.filter((row) => row.key !== item.key))}
                  className="text-sm font-semibold text-zinc-500 hover:text-rose-600"
                >
                  삭제
                </button>
              ) : null}
            </div>
          ))}
          {items.length < ADMIN_ORDER_ITEMS_MAX ? (
            <button
              type="button"
              onClick={() => setItems((current) => [...current, newItemRow()])}
              className="w-fit text-sm font-semibold text-zinc-700 underline"
            >
              + 품목 추가
            </button>
          ) : null}
        </div>

        <label className="grid gap-1">
          <span className={labelClass}>메모 (기사에게 요청사항으로 보입니다)</span>
          <textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            maxLength={1000}
            className="rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-950"
          />
        </label>

        {error ? <p className="text-sm font-semibold text-rose-700">{error}</p> : null}
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={submit} className={getBackofficeButtonClass("primary")}>
            {busy ? "접수 중…" : backfill ? "설치 완료로 접수" : "접수"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              reset();
              setCreated(null);
            }}
            className="rounded-md border border-zinc-300 px-4 py-2 text-sm font-semibold text-zinc-700"
          >
            초기화
          </button>
        </div>
      </div>
    </div>
  );
}
