import { notFound } from "next/navigation";
import { requireBackofficeUserPage } from "@/lib/login/backofficeAuth";
import { getAsOrderForAdmin, listAsAssignOptions } from "@/lib/installation/as/service";
import AsAdminDetailClient from "./AsAdminDetailClient";

export const dynamic = "force-dynamic";

export default async function AsAdminDetailPage({
  params,
}: {
  params: Promise<{ asId: string }>;
}) {
  const { asId } = await params;
  await requireBackofficeUserPage(`/backoffice/as/${asId}`);
  const detail = await getAsOrderForAdmin(asId);
  if (!detail) notFound();

  const { installers, agent } =
    detail.status === "WAITING_ASSIGNMENT" ? await listAsAssignOptions() : { installers: [], agent: null };
  return <AsAdminDetailClient detail={detail} installers={installers} agent={agent} />;
}
