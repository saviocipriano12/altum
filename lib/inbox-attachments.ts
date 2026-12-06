export const INBOX_ATTACHMENT_COUNT = 10;
export const INBOX_ATTACHMENT_CAPTION_LIMIT = 1024;

const panelLimits = { image: 8, video: 32, audio: 16, document: 24 };
const cloudLimits = { ...panelLimits, image: 5, video: 16 };

const documents: Record<string, string> = {
  txt: "text/plain",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
};

const formatsByExtension: Record<string, string> = {
  ...documents,
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heif",
  mp4: "video/mp4", "3gp": "video/3gpp", mov: "video/quicktime", webm: "video/webm",
  aac: "audio/aac", amr: "audio/amr", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", opus: "audio/opus", wav: "audio/wav",
};

const officeContainers = new Set(["docx", "xlsx", "pptx"]);
const cloudImages = new Set(["image/jpeg", "image/png"]);
const cloudVideos = new Set(["video/mp4", "video/3gpp"]);
const mimeAliases: Record<string, string> = { "image/jpg": "image/jpeg", "application/x-zip-compressed": "application/zip", "application/x-pdf": "application/pdf" };

export function inboxAttachmentLimits(cloud: boolean) {
  return cloud ? cloudLimits : panelLimits;
}

export function inboxAttachmentAccept(cloud: boolean) {
  const media = cloud ? ["image/jpeg", "image/png", "video/mp4", "video/3gpp", "audio/*"] : ["image/*", "video/*", "audio/*"];
  return [...media, ...Object.keys(documents).filter(extension => !cloud || extension !== "zip").map(extension => `.${extension}`)].join(",");
}

export function inboxAttachmentMediaType(file: Pick<File, "type">) {
  const mime = file.type.toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "document";
}

export function prepareInboxAttachment(file: File, cloud: boolean): { file: File; error?: never } | { file?: never; error: string } {
  if (file.size === 0) return { error: "O arquivo está vazio." };
  const extension = file.name.toLowerCase().split(".").at(-1) || "";
  const originalType = file.type.toLowerCase().split(";")[0].trim();
  const declared = mimeAliases[originalType] || originalType;
  const inferred = formatsByExtension[extension];
  const documentMime = documents[extension];
  const generic = !declared || declared === "application/octet-stream";
  const containerType = declared === "application/zip" && officeContainers.has(extension);
  const normalizedType = generic || containerType ? inferred || declared : declared;
  const type = inboxAttachmentMediaType({ type: normalizedType });

  if (type === "document" && (!documentMime || normalizedType !== documentMime || (cloud && extension === "zip"))) {
    return { error: cloud ? "Escolha PDF, TXT ou um arquivo do Word, Excel ou PowerPoint." : "Escolha PDF, TXT, ZIP ou um arquivo do Word, Excel ou PowerPoint." };
  }
  if (cloud && type === "image" && !cloudImages.has(normalizedType)) return { error: "Use uma imagem JPG ou PNG neste canal." };
  if (cloud && type === "video" && !cloudVideos.has(normalizedType)) return { error: "Use um vídeo MP4 ou 3GP neste canal." };

  const limit = inboxAttachmentLimits(cloud)[type];
  if (file.size > limit * 1024 * 1024) return { error: `O arquivo passa do limite de ${limit} MB.` };
  const normalized = normalizedType !== originalType
    ? new File([file], file.name, { type: normalizedType, lastModified: file.lastModified }) : file;
  return { file: normalized };
}
