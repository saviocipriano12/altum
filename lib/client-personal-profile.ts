export const CLIENT_PROFILE_NAME_MAX = 100;
export const CLIENT_AVATAR_EDGE = 320;
export const CLIENT_AVATAR_SOURCE_MAX = 12 * 1024 * 1024;
export const CLIENT_AVATAR_UPLOAD_MAX = 245_760;

export type ClientPersonalProfile = {
  name: string;
  avatar: string | null;
  revision: number;
};

export function normalizePersonalName(value: unknown) {
  if (typeof value !== "string") return null;
  const name = value.normalize("NFC").trim().replace(/\p{Zs}+/gu, " ");
  if (!name || name.length > CLIENT_PROFILE_NAME_MAX || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)) return null;
  return name;
}

export function personalInitials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => [...part][0]?.toLocaleUpperCase("pt-BR") || "").join("") || "US";
}
