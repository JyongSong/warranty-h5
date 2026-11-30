"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import { compressImage } from "@/lib/installer/image";
import {
  INFO_DOC_TYPE_LABEL,
  INFO_DOC_TYPE_ORDER,
  formatBusinessNumber,
  isValidBusinessNumber,
  type TaxDocType,
} from "@/lib/installer/settlement-info-shared";
import type { SettlementInfoView } from "@/lib/installer/settlement-info";
import { getBackofficeButtonClass } from "../../backoffice-button-styles";
import { getAdminDocUploadTargetsAction, saveSettlementInfoByAdminAction } from "./settlement-info-actions";

let supabaseBrowser: ReturnType<typeof createClient> | null = null;
function getSupabaseBrowser() {
  if (!supabaseBrowser) {
    supabaseBrowser = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
      { auth: { persistSession: false } },
    );
  }
  return supabaseBrowser;
}

const ERR: Record<string, string> = {
  TAX_DOC_TYPE_INVALID: "증빙 종류를 골라 주세요.",
  BUSINESS_NUMBER_INVALID: "사업자등록번호가 올바르지 않습니다.",
  BUSINESS_NAME_REQUIRED: "상호를 입력해 주세요.",
  REPRESENTATIVE_REQUIRED: "대표자를 입력해 주세요.",
  BANK_NAME_REQUIRED: "은행을 입력해 주세요.",
  ACCOUNT_HOLDER_REQUIRED: "예금주를 입력해 주세요.",
  ACCOUNT_NUMBER_INVALID: "계좌번호를 확인해 주세요.",
  EMAIL_INVALID: "이메일 형식이 올바르지 않습니다.",
  PHOTO_REQUIRED: "사진 경로가 올바르지 않습니다. 다시 골라 주세요.",
  PHOTO_MISSING: "사진 업로드가 끝나지 않았습니다. 다시 시도해 주세요.",
  NOT_FOUND: "기사를 찾을 수 없습니다.",
  UPLOAD_TARGET_FAILED: "사진 업로드 준비에 실패했습니다.",
  SAVE_FAILED: "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.",
};

/**
 * 본사 대리 입력(최고 관리자만). 기사에게 받은 서류·전화 내용으로 정산 정보를 대신 등록·수정한다.
 * 저장하면 바로 「승인」 상태가 된다. 사진은 선택(비우면 이전 사진 유지).
 */
export default function AdminSettlementInfoForm({
  installerId,
  info,
  onClose,
}: {
  installerId: string;
  info: SettlementInfoView | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [taxDocType, setTaxDocType] = useState<TaxDocType | "">(info?.taxDocType ?? "");
  const [businessNumber, setBusinessNumber] = useState(info ? formatBusinessNumber(info.businessNumber) : "");
  const [businessName, setBusinessName] = useState(info?.businessName ?? "");
  const [representativeName, setRepresentativeName] = useState(info?.representativeName ?? "");
  const [invoiceEmail, setInvoiceEmail] = useState(info?.invoiceEmail ?? "");
  const [bankName, setBankName] = useState(info?.bankName ?? "");
  const [accountNumber, setAccountNumber] = useState(info?.accountNumber ?? "");
  const [accountHolder, setAccountHolder] = useState(info?.accountHolder ?? "");
  const [licenseFile, setLicenseFile] = useState<File | null>(null);
  const [bankbookFile, setBankbookFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bizDigits = businessNumber.replace(/\D/g, "");
  const bizOk = isValidBusinessNumber(bizDigits);
  const canSave =
    Boolean(taxDocType) &&
    bizOk &&
    businessName.trim() !== "" &&
    representativeName.trim() !== "" &&
    bankName.trim() !== "" &&
    accountNumber.replace(/\D/g, "").length >= 8 &&
    accountHolder.trim() !== "" &&
    !busy;

  async function pick(list: FileList | null, set: (f: File | null) => void) {
    if (!list || list.length === 0) return;
    set(await compressImage(list[0]));
  }

  async function save() {
    if (!confirm(`${info ? "정산 정보를 수정" : "정산 정보를 대신 등록"}하고 바로 승인 처리할까요?`)) return;
    setBusy(true);
    setError(null);
    try {
      const files = [licenseFile, bankbookFile].filter((f): f is File => Boolean(f));
      const uploaded: string[] = [];
      if (files.length > 0) {
        const res = await getAdminDocUploadTargetsAction(installerId, files.length);
        if (!res.ok) {
          setError(ERR[res.error] ?? res.error);
          return;
        }
        const supabase = getSupabaseBrowser();
        for (let i = 0; i < files.length; i++) {
          const t = res.targets[i];
          const up = await supabase.storage.from(res.bucket).uploadToSignedUrl(t.path, t.token, files[i]);
          if (up.error) throw up.error;
          uploaded.push(t.path);
        }
      }
      let next = 0;
      const licensePath = licenseFile ? uploaded[next++] : "";
      const bankbookPath = bankbookFile ? uploaded[next++] : "";
      const res = await saveSettlementInfoByAdminAction({
        installerId,
        data: {
          taxDocType,
          businessNumber: bizDigits,
          businessName,
          representativeName,
          invoiceEmail,
          bankName,
          accountNumber,
          accountHolder,
          businessLicensePhotoPath: licensePath,
          bankbookPhotoPath: bankbookPath,
        },
      });
      if (!res.ok) {
        setError(ERR[res.error] ?? res.error);
        return;
      }
      onClose();
      router.refresh();
    } catch (e) {
      console.error(e);
      setError("사진 업로드에 실패했습니다. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  const field = "w-full rounded-md border border-zinc-300 px-3 py-2 text-sm";
  return (
    <div className="space-y-4 rounded-lg border border-blue-200 bg-blue-50/40 p-4">
      <div>
        <h4 className="text-sm font-bold text-zinc-800">{info ? "정산 정보 직접 수정" : "정산 정보 대신 등록"}</h4>
        <p className="mt-1 text-xs text-zinc-500">
          최고 관리자 전용. 저장하면 바로 「승인」 상태가 되고 변경 이력이 남습니다. 사진은 선택이며, 비워 두면 이전 사진을 그대로 둡니다.
        </p>
      </div>

      <div>
        <div className="mb-1 text-xs font-semibold text-zinc-600">증빙 종류</div>
        <div className="flex flex-wrap gap-4 text-sm">
          {INFO_DOC_TYPE_ORDER.map((t) => (
            <label key={t} className="flex items-center gap-2">
              <input type="radio" checked={taxDocType === t} onChange={() => setTaxDocType(t)} />
              {INFO_DOC_TYPE_LABEL[t]}
            </label>
          ))}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="사업자등록번호" hint={bizDigits.length === 10 && !bizOk ? "번호가 올바르지 않습니다" : undefined}>
          <input
            className={field}
            inputMode="numeric"
            placeholder="000-00-00000"
            value={businessNumber}
            onChange={(e) => setBusinessNumber(formatBusinessNumber(e.target.value.replace(/\D/g, "").slice(0, 10)))}
          />
        </Field>
        <Field label="상호 (사업자등록증 그대로)">
          <input className={field} value={businessName} onChange={(e) => setBusinessName(e.target.value)} />
        </Field>
        <Field label="대표자">
          <input className={field} value={representativeName} onChange={(e) => setRepresentativeName(e.target.value)} />
        </Field>
        <Field label="이메일 (선택)">
          <input className={field} value={invoiceEmail} onChange={(e) => setInvoiceEmail(e.target.value)} />
        </Field>
        <Field label="은행">
          <input className={field} value={bankName} onChange={(e) => setBankName(e.target.value)} />
        </Field>
        <Field label="계좌번호 (평생계좌 말고 실제 계좌번호)">
          <input className={field} inputMode="numeric" value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} />
        </Field>
        <Field label="예금주">
          <input className={field} value={accountHolder} onChange={(e) => setAccountHolder(e.target.value)} />
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={`사업자등록증 사진 (선택${info?.businessLicensePhotoPath ? " · 비우면 기존 사진 유지" : ""})`}>
          <input type="file" accept="image/*" className="text-sm" onChange={(e) => pick(e.target.files, setLicenseFile)} />
        </Field>
        <Field label={`통장 사본 사진 (선택${info?.bankbookPhotoPath ? " · 비우면 기존 사진 유지" : ""})`}>
          <input type="file" accept="image/*" className="text-sm" onChange={(e) => pick(e.target.files, setBankbookFile)} />
        </Field>
      </div>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <div className="flex gap-2">
        <button className={getBackofficeButtonClass("primary", "sm")} disabled={!canSave} onClick={save}>
          {busy ? "저장 중…" : "저장 후 승인"}
        </button>
        <button className={getBackofficeButtonClass("secondary", "sm")} disabled={busy} onClick={onClose}>
          취소
        </button>
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-zinc-600">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-red-600">{hint}</span> : null}
    </label>
  );
}
