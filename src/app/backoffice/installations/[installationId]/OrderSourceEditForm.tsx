"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { updateOrderSourceByAdminAction } from "./edit-actions";
import { getAdminEditErrorMessage } from "./admin-edit-messages";

export type OrderSourceEditValues = {
  customerName: string | null;
  customerPhone: string | null;
  address: string | null;
};

/**
 * 주문 정보 탭의 원천 고객명·전화·주소 수정.
 * 고객 입력 문자가 나가기 전(고객 문자 발송 필요)에만 보인다.
 */
export default function OrderSourceEditForm({
  orderId,
  initial,
}: {
  orderId: string;
  initial: OrderSourceEditValues;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState(initial.customerName ?? "");
  const [phone, setPhone] = useState(initial.customerPhone ?? "");
  const [address, setAddress] = useState(initial.address ?? "");
  const [reason, setReason] = useState("");

  function startEdit() {
    setCustomerName(initial.customerName ?? "");
    setPhone(initial.customerPhone ?? "");
    setAddress(initial.address ?? "");
    setReason("");
    setError(null);
    setNotice(null);
    setOpen(true);
  }

  async function save() {
    if (!reason.trim()) {
      setError(getAdminEditErrorMessage("EDIT_REASON_REQUIRED"));
      return;
    }
    setBusy(true);
    setError(null);
    const result = await updateOrderSourceByAdminAction({
      orderId,
      customerName,
      customerPhone: phone,
      address,
      reason,
    });
    setBusy(false);
    if (!result.ok) {
      setError(getAdminEditErrorMessage(result.error));
      return;
    }
    setNotice(result.message ?? "수정했습니다.");
    setOpen(false);
    setReason("");
    router.refresh();
  }

  const inputClass = "h-9 rounded-md border border-zinc-300 px-3 text-sm outline-none focus:border-zinc-950";

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs leading-5 text-zinc-500">
          고객 입력 문자가 나가기 전까지 고객명·전화번호·주소를 고칠 수 있습니다. 전화번호는 고객이 문자를 받을 휴대폰 번호여야
          합니다.
        </p>
        {!open ? (
          <button
            type="button"
            onClick={startEdit}
            className="shrink-0 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm font-semibold text-zinc-800 hover:bg-zinc-50"
          >
            수정
          </button>
        ) : null}
      </div>

      {notice && !open ? <p className="mt-3 text-sm font-semibold text-emerald-700">{notice}</p> : null}

      {open ? (
        <div className="mt-4 grid gap-3">
          <label className="grid gap-1">
            <span className="text-xs font-bold text-zinc-600">고객명</span>
            <input value={customerName} onChange={(event) => setCustomerName(event.target.value)} className={inputClass} />
          </label>
          <label className="grid gap-1">
            <span className="text-xs font-bold text-zinc-600">고객 전화 (휴대폰)</span>
            <input
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              inputMode="tel"
              className={inputClass}
              placeholder="010-0000-0000"
            />
          </label>
          <label className="grid gap-1">
            <span className="text-xs font-bold text-zinc-600">주소 (원천 주소)</span>
            <input value={address} onChange={(event) => setAddress(event.target.value)} className={inputClass} />
          </label>
          <label className="grid gap-1">
            <span className="text-xs font-bold text-zinc-600">수정 사유 (이력에 남습니다)</span>
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={2}
              className="rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-950"
              placeholder="예: ERP 번호가 일반전화라 고객 휴대폰으로 변경"
            />
          </label>
          {error ? <p className="text-sm font-semibold text-red-700">{error}</p> : null}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={save}
              className="rounded-md bg-zinc-950 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? "저장 중…" : "저장"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setOpen(false)}
              className="rounded-md border border-zinc-300 px-4 py-2 text-sm font-semibold text-zinc-700"
            >
              취소
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
