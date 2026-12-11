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
