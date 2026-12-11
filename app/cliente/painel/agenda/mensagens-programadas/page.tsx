"use client";

import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ScheduledFollowUpWorkspace } from "./scheduled-follow-up-workspace";

export default function ScheduledFollowUpPage() {
  const { tenant, hasModule } = useClienteTenant();
  if (!tenant) return null;
  return <ScheduledFollowUpWorkspace
    key={JSON.stringify([tenant.tenantId, tenant.userId])}
    tenantId={tenant.tenantId}
    timeZone={tenant.companyTimeZone}
    available={hasModule("crm") && hasModule("inbox")}
  />;
}
