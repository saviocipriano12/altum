import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Autorizar aplicativo | Cyprian",
  referrer: "no-referrer",
};

export default function ConsentLayout({ children }: { children: ReactNode }) {
  return children;
}
