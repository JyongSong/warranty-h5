import "server-only";

import { prisma } from "@/lib/prisma";
import { sendAssignmentPushToInstaller } from "@/lib/installer/devices";
import { sendSmsWithResult } from "@/lib/sms";

/** 앱이 없는 기사가 정산서를 볼 수 있는 웹 주소 */
const INSTALLER_WEB_URL = "https://www.aqaralife-service.kr/installer";

export type SettlementNotifyResult = { channel: "PUSH" | "SMS" | "NONE" };

/**
 * 정산 알림: 앱 푸시를 먼저 보내고, 받을 기기가 없거나 한 대도 안 갔으면 문자(LMS)로 보낸다.
 * 앱을 설치하지 않은 기사(아이폰 등)도 정산서·기한·반려·지급 소식을 놓치지 않게 하려는 것.
 * 실패해도 호출한 쪽(발행·지급 등)을 막지 않는다.
 */
export async function notifyInstallerSettlement(
  installerId: string,
  msg: { title: string; body: string },
): Promise<SettlementNotifyResult> {
  try {
    if ((await sendAssignmentPushToInstaller(installerId, msg)) > 0) return { channel: "PUSH" };
  } catch (error) {
    console.error("[settlement-notify/push]", installerId, error);
  }
  try {
    const installer = await prisma.installer.findUnique({ where: { id: installerId }, select: { phone: true } });
    const text = `[아카라라이프] ${msg.title}\n${msg.body}\n\n아래 주소로 접속해 확인해 주세요. (휴대폰 번호로 로그인)\n${INSTALLER_WEB_URL}`;
    const r = await sendSmsWithResult(installer?.phone, text, msg.title.slice(0, 40));
    if (r.ok) return { channel: "SMS" };
    console.error("[settlement-notify/sms]", installerId, r.error);
  } catch (error) {
    console.error("[settlement-notify/sms]", installerId, error);
  }
  return { channel: "NONE" };
}
