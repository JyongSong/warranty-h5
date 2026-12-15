-- A/S 총판 대행 (feat/as-agent-proxy) — 배포 전에 Supabase SQL Editor 에서 한 번 실행.
-- 컬럼 5개 추가. agent_proxy 는 기본값 false 라 기존 A/S 건은 일반 배정으로 남고, 나머지는 예전 건에서 비어 있다.
ALTER TABLE as_orders ADD COLUMN IF NOT EXISTS agent_proxy boolean NOT NULL DEFAULT false;


-- A/S 접수 항목 추가 (유무상·모델명·출고일·설치일). 예전 건은 비워 둔다.
ALTER TABLE as_orders ADD COLUMN IF NOT EXISTS warranty_type text;
ALTER TABLE as_orders ADD COLUMN IF NOT EXISTS model_name text;
ALTER TABLE as_orders ADD COLUMN IF NOT EXISTS ship_date text;
ALTER TABLE as_orders ADD COLUMN IF NOT EXISTS install_date text;

-- 확인 (결과 5줄: agent_proxy, install_date, model_name, ship_date, warranty_type)
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_name = 'as_orders'
  AND column_name IN ('agent_proxy', 'warranty_type', 'model_name', 'ship_date', 'install_date')
ORDER BY column_name;
