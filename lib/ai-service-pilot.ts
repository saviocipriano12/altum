import type { AiConversationRollout } from "./ai-conversation-rollout";
import { isExplicitAiTestConversation } from "./ai-exclusive-test-safety";
import { MODEL_LED_RESPONSE_FORMAT } from "./ai-model-led-conversation";

// Opt-in profiles only. Neither an incoming message nor a customer setting
// chooses a provider, changes permission scope or activates the pilot.
export const SERVICE_MODELS = {
  mini: { model:"gpt-5.4-mini-2026-03-17", inputUsdPerMillion:0.75, outputUsdPerMillion:4.5 },
  full: { model:"gpt-5.4-2026-03-05", inputUsdPerMillion:2.5, outputUsdPerMillion:15 },
} as const;
export type ServiceProfile = keyof typeof SERVICE_MODELS;
export function isServiceProfile(key: unknown): key is ServiceProfile {
  return key === "mini" || key === "full";
}
export function servicePilotFor(scope: {tenantId:string; chatId:string; rollout?:AiConversationRollout}, config?:string): ServiceProfile | undefined {
  if (!config || !scope.tenantId || !scope.chatId || scope.rollout?.mode !== "automatic" ||
    scope.rollout.exclusiveTest?.chatIds.length !== 1 || !isExplicitAiTestConversation(scope)) return;
  try {
    const pilot = JSON.parse(config);
    if (pilot.tenantId === scope.tenantId && pilot.chatId === scope.chatId && isServiceProfile(pilot.profile)) return pilot.profile;
  } catch { /* Missing or malformed server opt-in retains existing behavior. */ }
}

const base = MODEL_LED_RESPONSE_FORMAT.json_schema.schema;
// The model may request a read. The application owns all workflow actions.
const { nextAction: workflowAction, ...planFields } = base.properties;
void workflowAction;
export const SERVICE_RESPONSE_FORMAT = { type:"json_schema", json_schema:{
  name:"service_turn_v2", strict:true, schema: {
    ...base, required:[...base.required.filter(key=>key!=="nextAction"), "answerMode"],
    properties:{ ...planFields, answerMode:{type:"string", enum:["direct","verified_only","combine"]} },
  },
} } as const;
export function serviceRequest(profile:ServiceProfile, messages: readonly {role:string;content:string}[]) {
  return {model:SERVICE_MODELS[profile].model, messages, reasoning_effort:"low", response_format:SERVICE_RESPONSE_FORMAT,
    max_completion_tokens:1500, n:1, stream:false, store:false, service_tier:"default"};
}
