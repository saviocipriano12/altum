"use client";

import { LoaderCircle } from "lucide-react";
import Image from "next/image";

export function ClienteAppOpening() {
  return (
    <div className="grid min-h-dvh place-items-center bg-[#f7f6f4] px-6 text-[#202020]">
      <div className="grid justify-items-center gap-3 text-center">
        <Image src="/logo-a.png" alt="" width={64} height={64} unoptimized />
        <h1 className="text-2xl font-semibold tracking-tight">Cyprian</h1>
        <p role="status" className="flex items-center gap-2 text-sm text-[#55514d]">
          <LoaderCircle size={16} aria-hidden="true" className="text-[#b4470b] motion-safe:animate-spin" />
          Abrindo sua conta
        </p>
      </div>
    </div>
  );
}
