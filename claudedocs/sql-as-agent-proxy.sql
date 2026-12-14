-- A/S 총판 대행 (feat/as-agent-proxy) — 배포 전에 Supabase SQL Editor 에서 한 번 실행.
-- 컬럼 하나 추가, 기본값 false 라 기존 A/S 건은 그대로 일반 배정으로 남는다.
ALTER TABLE as_orders ADD COLUMN IF NOT EXISTS agent_proxy boolean NOT NULL DEFAULT false;

-- 확인 (결과: agent_proxy | boolean | false)
SELECT column_name, data_type, column_default
FROM information_schema.columns
WHERE table_name = 'as_orders' AND column_name = 'agent_proxy';
