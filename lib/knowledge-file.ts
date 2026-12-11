export const KNOWLEDGE_TEXT_LIMIT = 1600;
export const KNOWLEDGE_FILE_TEXT_LIMIT = 8000;
export const KNOWLEDGE_FILE_BYTE_LIMIT = 10 * 1024 * 1024;

export type KnowledgeFileFormat = "pdf" | "docx" | "txt";
export type KnowledgeFile = { name: string; format: KnowledgeFileFormat; digest: string };

export function knowledgeFileFormat(name: string): KnowledgeFileFormat | null {
  const extension = name.split(".").pop()?.toLowerCase();
  return extension === "pdf" || extension === "docx" || extension === "txt" ? extension : null;
}

export function readKnowledgeFileMetadata(value: unknown): KnowledgeFile | null {
  if (!value || typeof value !== "object") return null;
  const { name, format, digest } = value as Partial<KnowledgeFile>;
  if (typeof name !== "string" || name.length > 180 || /[\u0000-\u001f\u007f/\\]/u.test(name)) return null;
  if (typeof digest !== "string" || !/^[a-f\d]{64}$/.test(digest) || !format || knowledgeFileFormat(name) !== format) return null;
  return { name, format, digest };
}

function words(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Picks a contiguous excerpt. The commercial assistant verifies any quoted text against the source. */
export function knowledgeFileExcerpt(content: string, question: string, limit: number) {
  if (content.length <= limit) return content;
  const terms = Array.from(new Set(words(question).filter(word => word.length >= 3))).slice(0, 24);
  const overlap = Math.floor(limit / 4);
  let best = content.slice(0, limit).trim();
  let bestScore = -1;
  for (let start = 0; start < content.length;) {
    const raw = content.slice(start, start + limit);
    const boundary = raw.length === limit ? raw.lastIndexOf(" ") : -1;
    const end = boundary > limit - overlap ? boundary : raw.length;
    const excerpt = raw.slice(0, end).trim();
    const present = new Set(words(excerpt));
    const prefixes = new Set(Array.from(present).filter(word => word.length >= 6).map(word => word.slice(0, 5)));
    const score = terms.reduce((total, term) => {
      if (present.has(term)) return total + term.length;
      return total + (term.length >= 6 && prefixes.has(term.slice(0, 5)) ? 2 : 0);
    }, 0);
    if (score > bestScore) {
      best = excerpt;
      bestScore = score;
    }
    if (start + raw.length >= content.length && end === raw.length) break;
    start += Math.max(1, end - overlap);
  }
  return best;
}
