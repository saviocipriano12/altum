import type { MetadataRoute } from "next";
import { isPilotEnvironment } from "@/scripts/pilot-environment.mjs";

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://cyprian.company")
  .trim()
  .replace(/\/+$/, "");

export default function robots(): MetadataRoute.Robots {
  const privatePaths = ["/admin", "/cliente", "/api/", "/login", "/cadastro"];
  const rules = [
    { userAgent: "*", allow: "/", disallow: privatePaths },
    { userAgent: "OAI-SearchBot", allow: "/", disallow: privatePaths },
  ];
  if (isPilotEnvironment(process.env)) return { rules };
  return { rules, sitemap: `${SITE_URL}/sitemap.xml`, host: SITE_URL };
}
