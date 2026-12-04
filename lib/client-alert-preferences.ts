import { readClientPreference, removeClientPreference, writeClientPreference } from "./client-storage";

const dismissKey = "altum-client-notify-prompt-dismissed";
export const browserAlertSettingsEvent = "cyprian:browser-alert-settings";

export function isAlertPromptDismissed() {
  return readClientPreference(dismissKey) === "true";
}

export function updateBrowserAlertSettings(dismissed?: boolean) {
  if (dismissed === true) writeClientPreference(dismissKey, "true");
  if (dismissed === false) removeClientPreference(dismissKey);
  window.dispatchEvent(new CustomEvent<boolean | undefined>(browserAlertSettingsEvent, { detail: dismissed }));
}
