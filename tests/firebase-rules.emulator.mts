import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readFile } from "node:fs/promises";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { deleteField, doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { getBytes, ref, uploadBytes } from "firebase/storage";

const PROJECT_ID = "demo-altum-rules";
let environment: RulesTestEnvironment;

const identities = {
  agencyAdmin: "agency-admin",
  tenantOwner: "tenant-a-owner",
  tenantAdmin: "tenant-a-admin",
  tenantAgent: "tenant-a-agent-a",
  tenantAgentB: "tenant-a-agent-b",
  tenantViewer: "tenant-a-viewer",
  otherTenantAdmin: "tenant-b-admin",
} as const;

async function source(path: string) {
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

async function seedAuthorizationFixtures() {
  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const activeUser = (role: string) => ({ role, status: "active" });
    const membership = (tenantId: string, userId: string, role: string) => ({
      tenantId,
      userId,
      role,
      status: "active",
      isDefault: true,
      capabilities: [],
    });

    await Promise.all([
      setDoc(doc(db, "users", identities.agencyAdmin), activeUser("agency_admin")),
      setDoc(doc(db, "users", identities.tenantOwner), activeUser("client_owner")),
      setDoc(doc(db, "users", identities.tenantAdmin), activeUser("client_admin")),
      setDoc(doc(db, "users", identities.tenantAgent), activeUser("client_agent")),
      setDoc(doc(db, "users", identities.tenantAgentB), activeUser("client_agent")),
      setDoc(doc(db, "users", identities.tenantViewer), activeUser("client_viewer")),
      setDoc(doc(db, "users", identities.otherTenantAdmin), activeUser("client_admin")),
      setDoc(
        doc(db, "tenant_users", `tenant-a_${identities.tenantOwner}`),
        membership("tenant-a", identities.tenantOwner, "client_owner")
      ),
      setDoc(
        doc(db, "tenant_users", `tenant-a_${identities.tenantAdmin}`),
        membership("tenant-a", identities.tenantAdmin, "client_admin")
      ),
      setDoc(
        doc(db, "tenant_users", `tenant-a_${identities.tenantAgent}`),
        membership("tenant-a", identities.tenantAgent, "client_agent")
      ),
      setDoc(
        doc(db, "tenant_users", `tenant-a_${identities.tenantAgentB}`),
        membership("tenant-a", identities.tenantAgentB, "client_agent")
      ),
      setDoc(
        doc(db, "tenant_users", `tenant-a_${identities.tenantViewer}`),
        membership("tenant-a", identities.tenantViewer, "client_viewer")
      ),
      setDoc(
        doc(db, "tenant_users", `tenant-b_${identities.otherTenantAdmin}`),
        membership("tenant-b", identities.otherTenantAdmin, "client_admin")
      ),
      setDoc(doc(db, "leads", "lead-a"), {
        tenantId: "tenant-a",
        assignedTo: identities.tenantAgent,
        name: "Lead A",
      }),
      setDoc(doc(db, "leads", "lead-b"), {
        tenantId: "tenant-a",
        assignedTo: identities.tenantAgentB,
        name: "Lead B",
      }),
      setDoc(doc(db, "tenant_channels", "scope-personal"), {
        tenantId: "tenant-a", channelScope: "personal", ownerUserId: identities.tenantAgentB,
      }),
      setDoc(doc(db, "chats", "scope-chat-a"), { tenantId: "tenant-a", leadId: "lead-a", assignedTo: identities.tenantAgent }),
      setDoc(doc(db, "chats", "scope-chat-b"), { tenantId: "tenant-a", leadId: "lead-b", assignedTo: identities.tenantAgentB }),
      setDoc(doc(db, "chats", "scope-chat-personal"), {
        tenantId: "tenant-a", leadId: "lead-a", assignedTo: identities.tenantAgent, channelId: "scope-personal",
        channelScope: "personal", channelOwnerUserId: identities.tenantAgent,
      }),
      setDoc(doc(db, "messages", "scope-message-a"), { tenantId: "tenant-a", leadId: "lead-a", chatId: "scope-chat-a" }),
      setDoc(doc(db, "messages", "scope-message-b"), { tenantId: "tenant-a", leadId: "lead-b", chatId: "scope-chat-b" }),
      setDoc(doc(db, "messages", "scope-message-personal"), { tenantId: "tenant-a", leadId: "lead-a", chatId: "scope-chat-personal" }),
      setDoc(doc(db, "messages", "scope-message-inconsistent"), { tenantId: "tenant-a", leadId: "lead-b", chatId: "scope-chat-a" }),
      setDoc(doc(db, "pipeline", "pipeline-a"), { tenantId: "tenant-a", stages: [] }),
      setDoc(doc(db, "automations", "automation-a"), { tenantId: "tenant-a", enabled: false }),
      setDoc(doc(db, "ai_logs", "log-a"), { tenantId: "tenant-a", status: "ok" }),
    ]);
  });
}

before(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: await source("firestore.rules") },
    storage: { rules: await source("storage.rules") },
  });
  await seedAuthorizationFixtures();
});

test("o CRM pode atualizar o contato e a autorização de campanha é gravada pelo servidor", async () => {
  const manager = environment.authenticatedContext(identities.tenantOwner).firestore();
  const lead = doc(manager, "leads", `campaign-permission-rules-${Date.now()}`);
  const record = { tenantId: "tenant-a", nome: "Contato QA" };
  const permission = { allowed: true, phone: "5511955510111" };
  await assertFails(setDoc(lead, { ...record, whatsappCampaignConsent: permission }));
  await assertSucceeds(setDoc(lead, record));
  await assertFails(updateDoc(lead, { whatsappCampaignConsent: permission }));
  await environment.withSecurityRulesDisabled(async context => {
    await updateDoc(doc(context.firestore(), "leads", lead.id), { whatsappCampaignConsent: permission });
  });
  await assertSucceeds(updateDoc(lead, { nome: "Nome revisado" }));
  await assertFails(updateDoc(lead, { "whatsappCampaignConsent.allowed": false }));
});

test("a intenção do comprador só pode ser registrada pelo servidor", async () => {
  const manager = environment.authenticatedContext(identities.tenantOwner).firestore();
  const lead = doc(manager, "leads", `buyer-intent-rules-${Date.now()}`);
  const record = { tenantId: "tenant-a", nome: "Contato QA" };
  await assertFails(setDoc(lead, { ...record, aiBuyerIntent: { kind: "purchase_requested" } }));
  await assertSucceeds(setDoc(lead, record));
  await assertFails(updateDoc(lead, { aiBuyerIntent: { kind: "purchase_requested" } }));
  await environment.withSecurityRulesDisabled(async context => {
    await updateDoc(doc(context.firestore(), "leads", lead.id), { aiBuyerIntent: { kind: "evaluating" } });
  });
  await assertSucceeds(updateDoc(lead, { nome: "Nome revisado" }));
  await assertFails(updateDoc(lead, { "aiBuyerIntent.kind": "purchase_requested" }));
  await assertFails(updateDoc(lead, { aiBuyerIntent: deleteField() }));
});

test("índice do CRM não aceita chaves forjadas nem dados de contato divergentes", async () => {
  const manager = environment.authenticatedContext(identities.tenantOwner).firestore();
  const lead = doc(manager, "leads", "indexed-contact");
  const index = { crmContactLookupScope: "1:tenant-a", crmContactLookupTokens: ["fixture-key"] };
  const record = { tenantId: "tenant-a", nome: "Contato fictício", email: "antigo@qa.invalid" };
  await assertFails(setDoc(lead, { ...record, ...index }));
  await environment.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), "leads", lead.id), { ...record, ...index }));
  await assertSucceeds(updateDoc(lead, { nome: "Nome atualizado" }));
  await assertFails(updateDoc(lead, { email: "alterado@qa.invalid" }));
  await assertFails(updateDoc(lead, { crmContactLookupTokens: [] }));
  await assertFails(updateDoc(lead, { email: "alterado@qa.invalid", crmContactLookupScope: deleteField() }));
  await assertSucceeds(updateDoc(lead, {
    email: "alterado@qa.invalid", crmContactLookupScope: deleteField(), crmContactLookupTokens: deleteField(),
  }));
});

test("conversas e mensagens seguem a atribuição atual e o canal pessoal", async () => {
  const agentA = environment.authenticatedContext(identities.tenantAgent).firestore();
  const agentB = environment.authenticatedContext(identities.tenantAgentB).firestore();
  const manager = environment.authenticatedContext(identities.tenantOwner).firestore();
  const outsider = environment.authenticatedContext(identities.otherTenantAdmin).firestore();
  await assertSucceeds(getDoc(doc(agentA, "chats", "scope-chat-a")));
  await assertSucceeds(getDoc(doc(agentA, "messages", "scope-message-a")));
  await assertFails(getDoc(doc(agentA, "messages", "scope-message-b")));
  await assertFails(getDoc(doc(agentA, "chats", "scope-chat-personal")));
  await assertFails(getDoc(doc(agentA, "messages", "scope-message-personal")));
  await assertSucceeds(getDoc(doc(agentB, "messages", "scope-message-personal")));
  await assertSucceeds(getDoc(doc(manager, "messages", "scope-message-b")));
  await assertFails(getDoc(doc(manager, "messages", "scope-message-inconsistent")));
  await assertFails(getDoc(doc(outsider, "messages", "scope-message-a")));
});

after(async () => {
  await environment.cleanup();
});

test("nega leitura de registro comercial pertencente a outro tenant", async () => {
  const db = environment.authenticatedContext(identities.otherTenantAdmin).firestore();
  await assertFails(getDoc(doc(db, "leads", "lead-a")));
});

test("permite alteracao comercial legitima sem mudar o tenant", async () => {
  const db = environment.authenticatedContext(identities.tenantAdmin).firestore();
  await assertSucceeds(updateDoc(doc(db, "leads", "lead-a"), { name: "Lead atualizado" }));
});

test("reserva a identidade de restauracao e os campos de conversa ao servidor", async () => {
  const db = environment.authenticatedContext(identities.tenantAdmin).firestore();
  await assertFails(setDoc(doc(db, "leads", "forged-restore"), { tenantId: "tenant-a", commercialCrmRestoredGeneration: "1:0" }));
  await assertFails(updateDoc(doc(db, "leads", "lead-a"), { restorationTrashId: "older-record" }));
  const fields = doc(db, "leads", "lead-a", "commercial_case_fields_v1", "case-a");
  await assertFails(setDoc(fields, { tenantId: "tenant-a", leadId: "lead-a", fields: {} }));
  await environment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "leads", "lead-a", "commercial_case_fields_v1", "case-a"),
      { tenantId: "tenant-a", leadId: "lead-a", fields: {} });
  });
  await assertFails(getDoc(fields));
});

test("reserva a troca da oportunidade e permite atualizar outras informações da conversa", async () => {
  const db = environment.authenticatedContext(identities.tenantAdmin).firestore();
  const chatId = "chat-without-opportunity";
  await environment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "chats", chatId), { tenantId: "tenant-a", leadId: null, opportunityUnlinked: true });
  });
  const chat = doc(db, "chats", chatId);
  await assertFails(setDoc(doc(db, "chats", "unlinked-forged"), { tenantId: "tenant-a", opportunityUnlinked: true }));
  await assertFails(updateDoc(chat, { opportunityUnlinked: false }));
  await assertFails(updateDoc(chat, { leadId: "lead-a" }));
  await assertSucceeds(updateDoc(chat, { lastMessage: "Atendimento normal" }));
});

test("vendedores do mesmo tenant so leem a propria carteira", async () => {
  const agentADb = environment.authenticatedContext(identities.tenantAgent).firestore();
  const agentBDb = environment.authenticatedContext(identities.tenantAgentB).firestore();

  await assertSucceeds(getDoc(doc(agentADb, "leads", "lead-a")));
  await assertFails(getDoc(doc(agentADb, "leads", "lead-b")));
  await assertSucceeds(getDoc(doc(agentBDb, "leads", "lead-b")));
  await assertFails(updateDoc(doc(agentADb, "leads", "lead-b"), { name: "Tentativa indevida" }));
});

test("usuario nao altera o proprio papel, status ou membership", async () => {
  const agentDb = environment.authenticatedContext(identities.tenantAgent).firestore();

  await assertFails(updateDoc(doc(agentDb, "users", identities.tenantAgent), { role: "agency_admin" }));
  await assertFails(updateDoc(doc(agentDb, "users", identities.tenantAgent), { status: "blocked" }));
  await assertFails(
    updateDoc(doc(agentDb, "tenant_users", `tenant-a_${identities.tenantAgent}`), {
      role: "client_owner",
    })
  );
});

test("nega tenant hopping em leads inclusive para usuario da agencia", async () => {
  const tenantDb = environment.authenticatedContext(identities.tenantAdmin).firestore();
  const agencyDb = environment.authenticatedContext(identities.agencyAdmin).firestore();

  await assertFails(updateDoc(doc(tenantDb, "leads", "lead-a"), { tenantId: "tenant-b" }));
  await assertFails(updateDoc(doc(agencyDb, "leads", "lead-a"), { tenantId: "tenant-b" }));
});

test("viewer nao grava configuracao operacional e admin do tenant pode editar pipeline", async () => {
  const viewerDb = environment.authenticatedContext(identities.tenantViewer).firestore();
  const adminDb = environment.authenticatedContext(identities.tenantAdmin).firestore();

  await assertFails(updateDoc(doc(viewerDb, "pipeline", "pipeline-a"), { stages: ["novo"] }));
  await assertFails(updateDoc(doc(viewerDb, "automations", "automation-a"), { enabled: true }));
  await assertSucceeds(updateDoc(doc(adminDb, "pipeline", "pipeline-a"), { stages: ["novo"] }));
});

test("documentos tecnicos permanecem server-only", async () => {
  const tenantDb = environment.authenticatedContext(identities.tenantAdmin).firestore();
  const agencyDb = environment.authenticatedContext(identities.agencyAdmin).firestore();

  await assertFails(updateDoc(doc(tenantDb, "ai_logs", "log-a"), { status: "changed" }));
  await assertFails(updateDoc(doc(agencyDb, "ai_logs", "log-a"), { status: "changed" }));
  await assertFails(setDoc(doc(tenantDb, "jobs", "forged-job"), { tenantId: "tenant-a" }));
});

test("Storage aceita somente criacao de midia pelo operador no tenant correto", async () => {
  const agentStorage = environment.authenticatedContext(identities.tenantAgent).storage();
  const viewerStorage = environment.authenticatedContext(identities.tenantViewer).storage();
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const path = `chat-media/tenant-a/chat-a/${identities.tenantAgent}/safe.png`;
  const metadata = {
    contentType: "image/png",
    customMetadata: {
      tenantId: "tenant-a",
      chatId: "chat-a",
      uploadedBy: identities.tenantAgent,
    },
  };

  await assertSucceeds(uploadBytes(ref(agentStorage, path), bytes, metadata));
  const stored = await assertSucceeds(getBytes(ref(agentStorage, path)));
  assert.equal(stored.byteLength, bytes.byteLength);

  await assertFails(uploadBytes(ref(agentStorage, path), bytes, metadata));
  await assertFails(
    uploadBytes(
      ref(agentStorage, `chat-media/tenant-b/chat-a/${identities.tenantAgent}/wrong-tenant.png`),
      bytes,
      { ...metadata, customMetadata: { ...metadata.customMetadata, tenantId: "tenant-b" } }
    )
  );
  await assertFails(
    uploadBytes(
      ref(viewerStorage, `chat-media/tenant-a/chat-a/${identities.tenantViewer}/viewer.png`),
      bytes,
      {
        ...metadata,
        customMetadata: { ...metadata.customMetadata, uploadedBy: identities.tenantViewer },
      }
    )
  );
});
