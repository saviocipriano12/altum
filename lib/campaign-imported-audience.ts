export type CampaignImportedAudience = { batchTag: string; label: string };

export function campaignImportBatchTag(value: unknown) {
  if (typeof value !== "string") return null;
  const candidate = value.trim().toLowerCase();
  return /^imp_(?:[a-z0-9]{8,12}|[a-f0-9]{32})$/.test(candidate) ? candidate : null;
}

export function readCampaignImportedAudience(value: unknown, tags: string[]) {
  if (value === undefined) {
    const importTags = tags.flatMap(tag => {
      const batchTag = campaignImportBatchTag(tag);
      return batchTag ? [{ tag, batchTag }] : [];
    });
    if (importTags.length === 1) {
      const [{ tag, batchTag }] = importTags;
      return { audience: { batchTag, label: "" }, tags: tags.filter(candidate => candidate !== tag) };
    }
    return { audience: null, tags };
  }
  if (value === null) return { audience: null, tags };
  const row = typeof value === "object" && !Array.isArray(value) ? value as Partial<CampaignImportedAudience> : {};
  const audience = {
    batchTag: campaignImportBatchTag(row.batchTag) || "",
    label: typeof row.label === "string" ? row.label.trim().slice(0, 120) : "",
  };
  return { audience, tags };
}
