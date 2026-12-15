import { requireBackofficeUserPage } from "@/lib/login/backofficeAuth";
import { AS_SYMPTOM_CATEGORIES } from "@/lib/installation/as/symptom-codes";
import { listAsAssignOptions } from "@/lib/installation/as/service";
import AsRegisterClient from "./AsRegisterClient";

export const dynamic = "force-dynamic";

export default async function AsRegisterPage() {
  const user = await requireBackofficeUserPage("/backoffice/as/register", "edit");
  const { installers, agent } = await listAsAssignOptions();
  return <AsRegisterClient categories={AS_SYMPTOM_CATEGORIES} installers={installers} agent={agent} adminName={user.name ?? user.email} />;
}
