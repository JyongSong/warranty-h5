"use client";

import type { CSSProperties } from "react";
import { AS_MATERIALS, AS_MATERIAL_MAX_QTY } from "@/lib/installation/as/materials";
import * as ui from "../../../ui";

/** 한 줄 = 자재 하나. code 가 빈 줄은 「사용 안 함」이라 제출 때 빠진다. */
export type AsMaterialRow = { code: string; qty: number };

/**
 * A/S 자재 사용 (선택). 자재를 고르고 수량은 기본 1, +/− 로 바꾼다.
 * 여러 자재를 썼으면 「+ 자재 추가」로 줄을 늘린다. 이미 고른 자재는 다른 줄에서 고를 수 없다.
 */
export default function AsMaterialPicker({
  rows,
  onChange,
}: {
  rows: AsMaterialRow[];
  onChange: (rows: AsMaterialRow[]) => void;
}) {
  const update = (index: number, patch: Partial<AsMaterialRow>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const remove = (index: number) => {
    const next = rows.filter((_, i) => i !== index);
    onChange(next.length > 0 ? next : [{ code: "", qty: 1 }]);
  };
  const chosen = new Set(rows.map((r) => r.code).filter(Boolean));
  const canAdd = rows.every((r) => r.code) && rows.length < AS_MATERIALS.length;

  return (
    <div style={ui.card}>
      <label style={ui.label}>AS 자재 사용 (선택)</label>
      <div style={{ display: "grid", gap: 8 }}>
        {rows.map((row, index) => (
          <div key={index} style={rowStyle}>
            <select
              style={{ ...ui.input, flex: 1, minWidth: 0, paddingRight: 8 }}
              value={row.code}
              onChange={(e) => update(index, { code: e.target.value, qty: row.qty || 1 })}
              aria-label={`자재 ${index + 1}`}
            >
              <option value="">사용 안 함</option>
              {AS_MATERIALS.map((m) => (
                <option key={m.code} value={m.code} disabled={m.code !== row.code && chosen.has(m.code)}>
                  {m.label}
                </option>
              ))}
            </select>
            <div style={{ ...stepper, opacity: row.code ? 1 : 0.4 }}>
              <button
                type="button"
                style={stepButton}
                disabled={!row.code || row.qty <= 1}
                onClick={() => update(index, { qty: row.qty - 1 })}
                aria-label="수량 줄이기"
              >
                −
              </button>
              <span style={qtyText}>{row.qty}</span>
              <button
                type="button"
                style={stepButton}
                disabled={!row.code || row.qty >= AS_MATERIAL_MAX_QTY}
                onClick={() => update(index, { qty: row.qty + 1 })}
                aria-label="수량 늘리기"
              >
                +
              </button>
            </div>
            {rows.length > 1 ? (
              <button type="button" style={removeButton} onClick={() => remove(index)} aria-label="이 자재 빼기">
                ✕
              </button>
            ) : null}
          </div>
        ))}
      </div>
      <button
        type="button"
        style={{ ...addButton, opacity: canAdd ? 1 : 0.4 }}
        disabled={!canAdd}
        onClick={() => onChange([...rows, { code: "", qty: 1 }])}
      >
        + 자재 추가
      </button>
    </div>
  );
}

const rowStyle: CSSProperties = { display: "flex", gap: 8, alignItems: "center" };
const stepper: CSSProperties = {
  display: "flex",
  alignItems: "center",
  border: "1px solid #d4d4d8",
  borderRadius: 10,
  height: 52,
  flexShrink: 0,
};
const stepButton: CSSProperties = {
  width: 40,
  height: "100%",
  border: "none",
  background: "transparent",
  fontSize: 22,
  fontWeight: 700,
  color: "#18181b",
  cursor: "pointer",
};
const qtyText: CSSProperties = { minWidth: 24, textAlign: "center", fontSize: 16, fontWeight: 700 };
const removeButton: CSSProperties = {
  width: 36,
  height: 52,
  border: "none",
  background: "transparent",
  color: "#71717a",
  fontSize: 18,
  cursor: "pointer",
  flexShrink: 0,
};
const addButton: CSSProperties = {
  marginTop: 10,
  border: "1px dashed #a1a1aa",
  background: "#fff",
  borderRadius: 10,
  width: "100%",
  height: 44,
  fontSize: 15,
  fontWeight: 700,
  color: "#3f3f46",
  cursor: "pointer",
};
