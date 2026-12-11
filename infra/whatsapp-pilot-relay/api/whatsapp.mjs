import { forwardWhatsAppWebhook } from "../whatsapp-relay.mjs";

const handler = {
  fetch(request) {
    return forwardWhatsAppWebhook(request);
  },
};

export default handler;
