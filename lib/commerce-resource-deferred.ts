/** Only raised before any handler business effect starts. It permits durable
 * source requeue, never replay of a partially executed handler. */
export class CommerceResourceDeferred extends Error {
  constructor() { super("COMMERCE_RESOURCE_BUSY_RETRY"); this.name = "CommerceResourceDeferred"; }
}

/** Only the new read-only parent lookup can raise this before any business
 * effect. A failed read is not an uncertain financial write or safe replay. */
export class CommerceReadDeferred extends CommerceResourceDeferred {
  constructor() { super(); this.message = "COMMERCE_AUTHORITATIVE_READ_UNAVAILABLE"; this.name = "CommerceReadDeferred"; }
}
