import type { Metadata } from "next";
import Diagnostic from "./quiz";

export const metadata: Metadata = {
  title: { absolute: "Diagnóstico empresarial gratuito | Cyprian Company" },
  description: "Descubra quais serviços digitais podem atender as necessidades da sua empresa.",
  alternates: {canonical:"https://cyprian.company/comercial/diagnostico"},
  openGraph: {title:"Diagnóstico empresarial | Cyprian Company",description:"Identifique oportunidades de tecnologia e crescimento.",url:"https://cyprian.company/comercial/diagnostico",siteName:"Cyprian Company"},
};

export default function DiagnosticPage() { return <Diagnostic/>; }
