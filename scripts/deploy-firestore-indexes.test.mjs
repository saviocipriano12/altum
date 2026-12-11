import assert from "node:assert/strict";
import test from "node:test";
import { deployFirestoreIndexes } from "./deploy-firestore-indexes.mjs";

const projectId = "demo-cyprian";
const indexesPath = `/v1/projects/${projectId}/databases/(default)/collectionGroups`;
const ordered = [{ fieldPath: "status", order: "ASCENDING" }, { fieldPath: "updatedAt", order: "DESCENDING" }];
const config = (collectionGroup, queryScope, fields = ordered) => ({ collectionGroup, queryScope, fields });
const existing = (id, definition, extra = {}, nameOrder = definition.fields.at(-1).order ?? "ASCENDING") => ({
  name: `projects/${projectId}/databases/(default)/collectionGroups/${definition.collectionGroup}/indexes/${id}`,
  queryScope: definition.queryScope,
  fields: [...definition.fields, { fieldPath: "__name__", order: nameOrder }],
  state: "READY",
  ...extra,
});

test("dry run walks every page and distinguishes scope, field mode and explicit document order", async () => {
  const itemsCollection = config("items", "COLLECTION");
  const itemsGroup = config("items", "COLLECTION_GROUP");
  const contactsArray = config("contacts", "COLLECTION", [{ fieldPath: "tenantId", order: "ASCENDING" }, { fieldPath: "leadIds", arrayConfig: "CONTAINS" }]);
  const contactsSort = config("contacts", "COLLECTION", [{ fieldPath: "tenantId", order: "ASCENDING" }, { fieldPath: "leadIds", order: "ASCENDING" }]);
  const dated = config("calendar", "COLLECTION", [...ordered, { fieldPath: "__name__", order: "ASCENDING" }]);
  const report = await deployFirestoreIndexes([itemsGroup, itemsCollection, contactsArray, dated], {
    projectId,
    dryRun: true,
    request: async (value, init) => {
      assert.equal(init, undefined);
      const url = new URL(value);
      assert.equal(url.pathname, `${indexesPath}/-/indexes`);
      if (url.searchParams.get("pageToken") === "second") {
        return { indexes: [existing("contacts-order", contactsSort), existing("date-opposite", config("calendar", "COLLECTION"))] };
      }
      assert.equal(url.searchParams.has("pageToken"), false);
      return { indexes: [existing("items-local", itemsCollection)], nextPageToken: "second" };
    },
  });
  assert.equal(report.required, 4);
  assert.equal(report.ready, 1);
  assert.equal(report.existing, 3);
  assert.deepEqual(report.missing, [itemsGroup, contactsArray, dated]);
  assert.deepEqual(report.pending, []);
});

test("the installer adds only the missing definitions with their original scope and handles a concurrent creation", async () => {
  const local = config("items", "COLLECTION");
  const crossCollection = config("items", "COLLECTION_GROUP");
  const array = config("contacts", "COLLECTION", [{ fieldPath: "tenantId", order: "ASCENDING" }, { fieldPath: "leadIds", arrayConfig: "CONTAINS" }]);
  const live = [existing("local", local), existing("unrelated", config("untouched", "COLLECTION"))];
  const published = [];
  await deployFirestoreIndexes([local, crossCollection, array], {
    projectId,
    log: () => undefined,
    request: async (value, init) => {
      const path = new URL(value).pathname;
      if (!init) {
        assert.equal(path, `${indexesPath}/-/indexes`);
        return { indexes: [...live] };
      }
      assert.equal(init.method, "POST");
      const spec = { collectionGroup: path.split("/").at(-2), ...JSON.parse(init.body) };
      published.push(spec);
      live.push(existing(`new-${published.length}`, spec));
      if (spec.collectionGroup === "contacts") throw Object.assign(new Error("Already exists"), { status: 409 });
      return {};
    },
  });
  assert.deepEqual(published, [crossCollection, array]);
  assert.ok(live.some(index => index.name.endsWith("/untouched/indexes/unrelated")));
});

test("a lost response is reconciled against the exact index before the installer moves on", async () => {
  const local = config("items", "COLLECTION");
  const crossCollection = config("items", "COLLECTION_GROUP");
  const next = config("calendar", "COLLECTION");
  const live = [existing("local", local)];
  const published = [];
  await deployFirestoreIndexes([crossCollection, next], {
    projectId,
    log: () => undefined,
    request: async (value, init) => {
      if (!init) return { indexes: [...live] };
      assert.equal(init.method, "POST");
      const spec = { collectionGroup: new URL(value).pathname.split("/").at(-2), ...JSON.parse(init.body) };
      published.push(spec);
      live.push(existing(`new-${published.length}`, spec));
      if (spec.collectionGroup === "items") throw new DOMException("Simulated response loss", "TimeoutError");
      return {};
    },
  });
  assert.deepEqual(published, [crossCollection, next]);
  assert.equal(live.length, 3);
});

test("a different existing index cannot confirm a lost creation response", async () => {
  const local = config("items", "COLLECTION");
  const target = config("items", "COLLECTION_GROUP");
  const published = [];
  await assert.rejects(() => deployFirestoreIndexes([target, config("calendar", "COLLECTION")], {
    projectId,
    request: async (value, init) => {
      if (!init) return { indexes: [existing("local", local)] };
      published.push(JSON.parse(init.body).queryScope);
      throw Object.assign(new Error("Provider unavailable"), { status: 503 });
    },
  }), /ainda não confirmou.*--check/);
  assert.deepEqual(published, ["COLLECTION_GROUP"]);
});

test("the plan identifies building and failed indexes and an installer stops before writing on repair", async () => {
  const building = config("items", "COLLECTION");
  const failed = config("calendar", "COLLECTION");
  const missing = config("contacts", "COLLECTION");
  const request = async (_value, init) => {
    assert.equal(init, undefined);
    return { indexes: [existing("building", building, { state: "CREATING" }), existing("failed", failed, { state: "NEEDS_REPAIR" })] };
  };
  const report = await deployFirestoreIndexes([building, failed, missing], { projectId, request, dryRun: true });
  assert.equal(report.ready, 0);
  assert.deepEqual(report.missing, [missing]);
  assert.deepEqual(report.pending, [{ ...building, state: "CREATING" }, { ...failed, state: "NEEDS_REPAIR" }]);
  await assert.rejects(() => deployFirestoreIndexes([missing, building, failed], { projectId, request }), /calendar.*NEEDS_REPAIR/);
});
