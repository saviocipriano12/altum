import { parseArgs } from "node:util";
import { deleteApp, getApp } from "firebase-admin/app";

const { values } = parseArgs({ options: {
  project: { type: "string" },
  tenant: { type: "string" },
  apply: { type: "boolean", default: false },
} });
const { project, tenant } = values;
const apply = values.apply === true;
if (!project || !/^[A-Za-z0-9][A-Za-z0-9-]{2,79}$/.test(project) ||
    !tenant || !tenant.trim() || tenant !== tenant.trim() || tenant.includes("/") || tenant.length > 180) {
  throw new Error("Informe --project PROJETO e --tenant EMPRESA. Use --apply para gravar.");
}
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { backfillCrmContactLookupPage } = await import("../lib/server/crm/contact-lookup.ts");
try {
  if (getApp().options.projectId !== project) throw new Error("O projeto do Firebase não corresponde a --project.");
  if (!(await adminDb.collection("tenants").doc(tenant).get()).exists) throw new Error("A empresa não existe nesse projeto.");
  let cursor: string | undefined;
  let inspected = 0;
  let pending = 0;
  do {
    const page = await backfillCrmContactLookupPage(tenant, cursor, apply);
    inspected += page.inspected;
    pending += page.pending;
    cursor = page.nextCursor;
  } while (cursor);
  console.log(JSON.stringify({ project, tenant, applied: apply, inspected, entriesNeedingUpdate: pending }));
} finally {
  await deleteApp(getApp());
}
