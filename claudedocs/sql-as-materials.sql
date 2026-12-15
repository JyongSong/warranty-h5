-- A/S 자재 사용 (feat/as-materials) — 배포 전에 Supabase SQL Editor 에서 한 번 실행.
-- 기사가 처리 완료 때 고른 자재 [{ code, qty }]. 예전 건·안 쓴 건은 빈 배열.
ALTER TABLE as_orders ADD COLUMN IF NOT EXISTS used_materials jsonb NOT NULL DEFAULT '[]'::jsonb;

-- 확인: 1줄 (used_materials | jsonb | '[]'::jsonb)
SELECT column_name, data_type, column_default
FROM information_schema.columns
WHERE table_name = 'as_orders' AND column_name = 'used_materials';
