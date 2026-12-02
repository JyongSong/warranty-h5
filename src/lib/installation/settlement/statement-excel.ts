import "server-only";

import ExcelJS from "exceljs";
import sharp from "sharp";
import {
  formatYm,
  listMonthStatements,
  type StatementView,
} from "./statements";
import { statementStage } from "./statement-stage";
import { TAX_DOC_TYPE_LABEL, formatBusinessNumber } from "@/lib/installer/settlement-info-shared";

/** 엑셀에 넣는 증빙 사진: 셀에는 작게 보이고, 크게 늘리면 글자를 읽을 수 있는 정도로 줄인다(응답 4.5MB 제한). */
const THUMB_MAX_PX = 640;
const THUMB_QUALITY = 65;
/** 셀 안에 보이는 크기(px) */
const CELL_IMG_W = 100;
const CELL_IMG_H = 128;
const MAX_PHOTOS = 3;

type Thumb = { buffer: Buffer; width: number; height: number };

async function loadThumb(url: string | null): Promise<Thumb | null> {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const { data, info } = await sharp(Buffer.from(await res.arrayBuffer()))
      .rotate()
      .resize({ width: THUMB_MAX_PX, height: THUMB_MAX_PX, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: THUMB_QUALITY })
      .toBuffer({ resolveWithObject: true });
    return { buffer: data, width: info.width, height: info.height };
  } catch (error) {
    console.error("[api/settlement/statements/export/thumb]", error);
    return null;
  }
}

function evidenceNo(s: StatementView): string {
  if (s.flow === "CASH") {
    return [s.cashReceiptNo ? `승인번호 ${s.cashReceiptNo}` : "", s.cashReceiptDate ?? ""].filter(Boolean).join(" · ");
  }
  return [s.ntsConfirmNum ? `국세청 ${s.ntsConfirmNum}` : "", s.invoiceIssueDate ? `작성 ${s.invoiceIssueDate}` : ""]
    .filter(Boolean)
    .join(" · ");
}

const KST = (iso: string | null) =>
  iso ? new Date(new Date(iso).getTime() + 9 * 3600_000).toISOString().slice(0, 10) : "";

/**
 * 그 달 정산서 전체 엑셀(정산서·추가 정산서 모두). 제출된 증빙 사진은 작게 줄여 「증빙」 칸에 넣는다.
 */
export async function buildMonthStatementWorkbook(ym: string): Promise<Uint8Array<ArrayBuffer>> {
  const statements = await listMonthStatements(ym);
  const thumbs = await Promise.all(
    statements.map((s) => Promise.all(s.evidencePhotoUrls.slice(0, MAX_PHOTOS).map(loadThumb))),
  );

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(`${formatYm(ym)} 정산`);
  ws.columns = [
    { header: "기사", key: "installer", width: 18 },
    { header: "증빙 방식", key: "docType", width: 16 },
    { header: "건수", key: "lines", width: 7 },
    { header: "정산 금액", key: "base", width: 12, style: { numFmt: "#,##0" } },
    { header: "부가세", key: "vat", width: 10, style: { numFmt: "#,##0" } },
    { header: "지급액", key: "pay", width: 12, style: { numFmt: "#,##0" } },
    { header: "진행 상태", key: "stage", width: 20 },
    { header: "증빙 번호·일자", key: "evidenceNo", width: 30 },
    { header: "제출일", key: "submitted", width: 11 },
    { header: "사업자등록번호", key: "bizNo", width: 14 },
    { header: "상호", key: "bizName", width: 18 },
    { header: "대표자", key: "rep", width: 10 },
    { header: "이메일", key: "email", width: 24 },
    { header: "은행", key: "bank", width: 10 },
    { header: "계좌번호", key: "account", width: 18 },
    { header: "예금주", key: "holder", width: 10 },
    { header: "지급일", key: "paid", width: 11 },
    // 사진 한 장에 한 칸(엑셀은 한 칸 안의 가로 위치를 열 너비로 정확히 못 잡는다). 머리글은 하나로 합친다.
    ...Array.from({ length: MAX_PHOTOS }, (_, k) => ({ header: "증빙", key: `photo${k}`, width: 15 })),
  ];
  const photoCol = ws.columns.length - MAX_PHOTOS; // 0-based, 첫 사진 칸
  ws.mergeCells(1, photoCol + 1, 1, photoCol + MAX_PHOTOS);
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];

  statements.forEach((s, i) => {
    const row = ws.addRow({
      installer: s.seq > 1 ? `${s.installerName} (추가 ${s.seq - 1})` : s.installerName,
      docType: s.taxDocType ? TAX_DOC_TYPE_LABEL[s.taxDocType] : "미선택",
      lines: s.lineCount,
      base: s.baseAmount,
      vat: s.vatAmount,
      pay: s.payAmount,
      stage: statementStage(s).text,
      evidenceNo: evidenceNo(s),
      submitted: KST(s.evidenceSubmittedAt),
      bizNo: s.businessNumber ? formatBusinessNumber(s.businessNumber) : "",
      bizName: s.businessName ?? "",
      rep: s.representativeName ?? "",
      email: s.invoiceEmail ?? "",
      bank: s.bankName ?? "",
      account: s.accountNumber ?? "(복호화 실패)",
      holder: s.accountHolder ?? "",
      paid: KST(s.paidAt),
    });
    row.alignment = { vertical: "middle", wrapText: true };
    const imgs = thumbs[i];
    const missing = imgs.filter((t) => !t).length;
    if (imgs.length === 0) notePhotoCell(row, photoCol, s.ntsConfirmNum ? "앱 발행(팝빌)" : "");
    else if (missing > 0) notePhotoCell(row, photoCol, `사진 ${missing}장 불러오지 못함`);
    const present = imgs.filter((t): t is Thumb => Boolean(t));
    if (present.length === 0) return;
    row.height = (CELL_IMG_H + 8) * 0.75; // px → pt
    present.forEach((t, k) => {
      const scale = Math.min(CELL_IMG_W / t.width, CELL_IMG_H / t.height);
      const id = wb.addImage({ buffer: t.buffer as unknown as ExcelJS.Buffer, extension: "jpeg" });
      ws.addImage(id, {
        tl: { col: photoCol + k + 0.05, row: row.number - 1 + 0.03 },
        ext: { width: Math.round(t.width * scale), height: Math.round(t.height * scale) },
        editAs: "oneCell",
      });
    });
  });

  const sum = (f: (s: StatementView) => number) => statements.reduce((a, s) => a + f(s), 0);
  const total = ws.addRow({
    installer: `합계 (${statements.length}장)`,
    lines: sum((s) => s.lineCount),
    base: sum((s) => s.baseAmount),
    vat: sum((s) => s.vatAmount),
    pay: sum((s) => s.payAmount),
  });
  total.font = { bold: true };

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}
/** 사진 칸에 글자 메모(사진 없음·실패) */
function notePhotoCell(row: ExcelJS.Row, col0: number, text: string) {
  if (text) row.getCell(col0 + 1).value = text;
}
