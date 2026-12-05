"use client";

import SubscriptionScreen from "@/components/client/subscription-screen";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";

export default function ClienteFaturamentoPage() {
  const { tenant } = useClienteTenant();
  return <SubscriptionScreen tenantId={tenant?.tenantId} />;
}
