import { prisma } from "@/lib/prisma";
import type { InstallationOrderInstaller } from "@/lib/installation/installer/matcher";
import { normalizePhoneList } from "@/lib/installation/installer/app-priority";
import dispatcherConfig from "@/lib/installation/installer/dispatcher-config.json";
import { BACKFILL_ASSIGNMENT_SOURCE } from "@/lib/installation/installer/assignment-source";

export type InstallerSourceClient = {
  installer: {
    findMany: (args: unknown) => Promise<unknown[]>;
  };
  installationInstallerAssignmentAttempt?: {
    findMany: (args: unknown) => Promise<unknown[]>;
  };
  backofficeSetting?: {
    findUnique: (args: unknown) => Promise<{ value: string } | null>;
  };
};

export type InstallerContactClient = {
  installer: {
    findUnique: (args: unknown) => Promise<{
      id: string;
      name?: string;
      branch?: string | null;
      phone: string;
      region?: string | null;
      coverage?: string | null;
      serviceAreas?: string[];
      active?: boolean;
      capabilities?: string[];
      aqaraAppCapability?: string;
    } | null>;
  };
};

export type DispatchCandidateInstaller = InstallationOrderInstaller & {
  /** 기사 본인 이름 (branchName 은 상호가 있으면 상호다) */
  personName?: string;
  serviceAreas: string[];
  capabilities: string[];
  aqaraAppCapability: string;
  hasAqaraHubInventory: boolean;
  monthlyDispatchCount: number;
  lastRequestedAt: Date | null;
  active: boolean;
  /** 기사 앱 설치(기기 등록) 여부. 앱 우선 예외 설정에 든 기사도 true. 알 수 없으면 undefined (순서에 영향 없음) */
  hasApp?: boolean;
};

type ListDispatchCandidateInstallersOptions = {
  requiredCapabilities?: string[];
  requiredAqaraAppCapability?: string;
  /** 「이번 달」 기준 시각. 테스트용. */
  now?: Date;
};

/**
 * 「이번 달 배정 수」로 세는 배정 상태: 지금 맡고 있거나(응답 대기·문자 재시도) 수락·완료한 건.
 * 거절·무응답·관리자 교체·취소로 끝난 요청은 일을 맡은 게 아니므로 세지 않는다.
 * installer.monthly_dispatch_count 칸은 앱이 갱신하지 않아(가져오기 때 값 그대로) 쓰지 않는다.
 */
const MONTHLY_COUNTED_ASSIGNMENT_STATUSES = [
  "WAITING_INSTALLER_RESPONSE",
  "SYSTEM_SMS_RETRY_PENDING",
  "INSTALLER_ACCEPTED",
  "ADMIN_COMPLETED",
] as const;

const AQARA_APP_CAPABILITY_RANK: Record<string, number> = {
  NONE: 0,
  DOORLOCK_AND_APP: 1,
  DOORLOCK_AND_APP_AND_HUB: 2,
};

type InstallerRow = {
  id: string;
  name: string;
  phone: string;
  branch: string | null;
  region: string | null;
  coverage: string | null;
  serviceAreas: string[];
  capabilities?: string[];
  aqaraAppCapability?: string;
  hasAqaraHubInventory?: boolean;
  monthlyDispatchCount?: number;
  lastRequestedAt?: Date | null;
  active?: boolean;
  devices?: Array<{ id: string }>;
};

type InstallerLastRequestRow = {
  installerId: string;
  createdAt: Date;
};

export async function listDispatchCandidateInstallers(
  options: ListDispatchCandidateInstallersOptions = {},
  client: InstallerSourceClient = prisma as unknown as InstallerSourceClient,
): Promise<DispatchCandidateInstaller[]> {
  const requiredCapabilities = options.requiredCapabilities?.filter(Boolean) ?? [];
  const installers = await client.installer.findMany({
    where: {
      active: true,
      ...(requiredCapabilities.length > 0
        ? { capabilities: { hasEvery: requiredCapabilities } }
        : {}),
    },
    orderBy: [{ monthlyDispatchCount: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      phone: true,
      branch: true,
      region: true,
      coverage: true,
      serviceAreas: true,
      capabilities: true,
      aqaraAppCapability: true,
      hasAqaraHubInventory: true,
      monthlyDispatchCount: true,
      active: true,
      devices: { select: { id: true }, take: 1 },
    },
  });

  const installerRows = installers as InstallerRow[];
  const installerIds = installerRows.map((installer) => installer.id);
  const [lastRequestedAtByInstallerId, monthlyCountByInstallerId, appExemptPhones] = await Promise.all([
    listLastRequestedAtByInstallerId(installerIds, client),
    listMonthlyAssignmentCountByInstallerId(installerIds, client, options.now ?? new Date()),
    loadAppFirstExemptPhones(client),
  ]);
  const hasAppById = new Map(
    installerRows.map((installer) => [
      installer.id,
      installer.devices === undefined
        ? undefined
        : installer.devices.length > 0 || appExemptPhones.has(installer.phone.replace(/\D/g, "")),
    ]),
  );

  return installerRows
    .map(toDispatchCandidateInstaller)
    .map((installer) => ({
      ...installer,
      monthlyDispatchCount: monthlyCountByInstallerId
        ? monthlyCountByInstallerId.get(installer.businessNumber) ?? 0
        : installer.monthlyDispatchCount,
      lastRequestedAt:
        lastRequestedAtByInstallerId.get(installer.businessNumber) ??
        installer.lastRequestedAt ??
        null,
      hasApp: hasAppById.get(installer.businessNumber),
    }))
    .filter((installer) =>
      canSupportAqaraAppCapability(
        installer.aqaraAppCapability,
        options.requiredAqaraAppCapability ?? "NONE",
      ),
    );
}

async function loadAppFirstExemptPhones(client: InstallerSourceClient) {
  if (!client.backofficeSetting) return new Set<string>();
  const row = await client.backofficeSetting.findUnique({
    where: { key: dispatcherConfig.appFirstExemptPhones.key },
    select: { value: true },
  });
  return normalizePhoneList(row?.value);
}

export async function listReviewInstallersById(
  installerIds: string[],
  client: InstallerSourceClient = prisma as unknown as InstallerSourceClient,
) {
  const uniqueIds = Array.from(new Set(installerIds.filter(Boolean)));
  if (uniqueIds.length === 0) return new Map<string, InstallationOrderInstaller>();

  const installers = await client.installer.findMany({
    where: { id: { in: uniqueIds } },
    select: {
      id: true,
      name: true,
      phone: true,
      branch: true,
      region: true,
      coverage: true,
      serviceAreas: true,
    },
  });

  return new Map(
    (installers as InstallerRow[]).map((installer) => [
      installer.id,
      toReviewInstaller(installer),
    ]),
  );
}

export async function getInstallerContact(
  installerId: string,
  client: InstallerContactClient = prisma as unknown as InstallerContactClient,
) {
  return client.installer.findUnique({
    where: { id: installerId },
    select: {
      id: true,
      name: true,
      branch: true,
      phone: true,
      region: true,
      coverage: true,
      serviceAreas: true,
      active: true,
      capabilities: true,
      aqaraAppCapability: true,
    },
  });
}

function toDispatchCandidateInstaller(installer: InstallerRow): DispatchCandidateInstaller {
  return {
    businessNumber: installer.id,
    personName: installer.name,
    branchName: installer.branch?.trim() || installer.name,
    phone: installer.phone,
    installationRegion: installer.region ?? "",
    possibleRegion: getPossibleRegion(installer),
    impossibleRegion: "",
    serviceAreas: installer.serviceAreas,
    capabilities: installer.capabilities ?? [],
    aqaraAppCapability: installer.aqaraAppCapability ?? "NONE",
    hasAqaraHubInventory: installer.hasAqaraHubInventory ?? false,
    monthlyDispatchCount: installer.monthlyDispatchCount ?? 0,
    lastRequestedAt: installer.lastRequestedAt ?? null,
    active: installer.active ?? true,
  };
}

function toReviewInstaller(installer: InstallerRow): InstallationOrderInstaller {
  return {
    businessNumber: installer.id,
    branchName: installer.branch?.trim() || installer.name,
    phone: installer.phone,
    installationRegion: installer.region,
    possibleRegion: getPossibleRegion(installer) || null,
    impossibleRegion: null,
  };
}

function getPossibleRegion(installer: InstallerRow) {
  return installer.serviceAreas.length > 0
    ? installer.serviceAreas.join(", ")
    : installer.coverage ?? "";
}

function canSupportAqaraAppCapability(candidate: string, required: string) {
  const requiredRank = AQARA_APP_CAPABILITY_RANK[required] ?? 0;
  if (requiredRank === 0) return true;

  return (AQARA_APP_CAPABILITY_RANK[candidate] ?? 0) >= requiredRank;
}

async function listLastRequestedAtByInstallerId(
  installerIds: string[],
  client: InstallerSourceClient,
) {
  if (!client.installationInstallerAssignmentAttempt || installerIds.length === 0) {
    return new Map<string, Date>();
  }

  // 출처(자동·관리자 직접·재실행)를 가리지 않는다. 시범 기간처럼 관리자가 직접 배정할 때도
  // 「오래전에 요청받은 기사 먼저」 순서가 실제 요청 이력을 따라가야 한다.
  // 이전 방식 배정 건을 옮겨 온 기록(BACKFILL)은 실제로 요청한 게 아니라서 뺀다.
  const rows = await client.installationInstallerAssignmentAttempt.findMany({
    where: {
      installerId: { in: installerIds },
      assignmentSource: { not: BACKFILL_ASSIGNMENT_SOURCE },
    },
    orderBy: { createdAt: "desc" },
    distinct: ["installerId"],
    select: {
      installerId: true,
      createdAt: true,
    },
  });

  return new Map(
    (rows as InstallerLastRequestRow[]).map((row) => [row.installerId, row.createdAt]),
  );
}

/** 이번 달(Asia/Seoul) 1일 0시를 UTC Date 로. */
export function getKstMonthStart(now: Date) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), 1) - 9 * 60 * 60 * 1000);
}

/** 배정 이력을 읽을 수 없는 클라이언트(일부 테스트)면 null — 그때는 installer 칸 값을 그대로 쓴다. */
async function listMonthlyAssignmentCountByInstallerId(
  installerIds: string[],
  client: InstallerSourceClient,
  now: Date,
) {
  if (!client.installationInstallerAssignmentAttempt) return null;
  if (installerIds.length === 0) return new Map<string, number>();

  const rows = (await client.installationInstallerAssignmentAttempt.findMany({
    where: {
      installerId: { in: installerIds },
      status: { in: [...MONTHLY_COUNTED_ASSIGNMENT_STATUSES] },
      createdAt: { gte: getKstMonthStart(now) },
      // 이전 방식 배정 건을 옮겨 온 기록은 이번 달 배정이 아니다.
      assignmentSource: { not: BACKFILL_ASSIGNMENT_SOURCE },
    },
    select: { installerId: true, installationOrderId: true },
  })) as Array<{ installerId: string; installationOrderId: string }>;

  // 한 주문을 같은 기사에게 두 번 보낸 경우(재배정 등)는 한 건으로 센다.
  const ordersByInstaller = new Map<string, Set<string>>();
  for (const row of rows) {
    const orders = ordersByInstaller.get(row.installerId) ?? new Set<string>();
    orders.add(row.installationOrderId);
    ordersByInstaller.set(row.installerId, orders);
  }
  return new Map([...ordersByInstaller].map(([installerId, orders]) => [installerId, orders.size]));
}
