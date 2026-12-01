-- 자동 배정 시범(그림자) 모드: InstallationIssueType 에 SHADOW_DISPATCH_MANUAL 추가
-- 코드 배포 전에 먼저 실행. 단일 문장, 다시 실행해도 안전(IF NOT EXISTS).
ALTER TYPE "InstallationIssueType" ADD VALUE IF NOT EXISTS 'SHADOW_DISPATCH_MANUAL';

-- 확인 (따로 실행)
-- select unnest(enum_range(null::"InstallationIssueType"))::text;
