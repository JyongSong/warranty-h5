"use client";

import { useMemo, useState } from "react";
import type { AsAssignableInstaller } from "@/lib/installation/as/service";

const input = "h-9 w-full rounded-md border border-zinc-300 px-3 text-sm text-zinc-900 outline-none focus:border-zinc-950";

/** 재직 중인 기사를 이름·상호·지역으로 찾아 고른다. 원 시공 이력·주소 추천에 없는 기사에게 보낼 때 쓴다. */
export default function InstallerNameSearch({
  installers,
  disabled,
  onSelect,
}: {
  installers: AsAssignableInstaller[];
  disabled?: boolean;
  onSelect: (installer: AsAssignableInstaller) => void;
}) {
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const q = query.replace(/\s+/g, "").toLowerCase();
    if (!q) return [];
    return installers
      .filter((i) =>
        [i.name, i.branch ?? "", i.region ?? ""].some((v) => v.replace(/\s+/g, "").toLowerCase().includes(q)),
      )
      .slice(0, 20);
  }, [installers, query]);

  return (
    <div className="grid gap-1">
      <input
        className={input}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="기사 이름·상호·지역으로 검색"
      />
      {query.trim() && matches.length === 0 ? (
        <div className="text-sm text-zinc-500">검색 결과가 없습니다.</div>
      ) : null}
      {matches.map((i) => (
        <button
          key={i.id}
          type="button"
          disabled={disabled}
          onClick={() => {
            onSelect(i);
            setQuery("");
          }}
          className="flex items-center justify-between rounded-md border border-zinc-200 bg-white px-3 py-2 text-left text-sm hover:border-zinc-400"
        >
          <span>
            {i.name}
            {i.branch && i.branch !== i.name ? <span className="text-zinc-500"> · {i.branch}</span> : null}
            <span className="text-zinc-400"> · {i.region ?? "-"}</span>
          </span>
          <span className={`text-xs ${i.hasApp ? "text-emerald-600" : "text-zinc-400"}`}>
            {i.hasApp ? "앱 설치" : "앱 미설치"}
          </span>
        </button>
      ))}
    </div>
  );
}
