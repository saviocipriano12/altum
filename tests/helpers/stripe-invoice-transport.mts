import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import Stripe from 'stripe';

/** Transport-only fixture for pre-ordering regressions. Those tests construct
 * one current invoice; ordering tests keep an independent provider state map.
 * No request, policy, binding resolver or business assertion is substituted. */
export function installFictitiousInvoiceTransport() {
  const CJS=createRequire(import.meta.url)('stripe')as typeof Stripe;
  const protos=[...new Set([Stripe.resources.Invoices.prototype,CJS.resources.Invoices.prototype])];
  const originals=protos.map(p=>p.retrieve),snapshots=new Map<string,Stripe.Invoice>(),calls:string[]=[];
  for(const p of protos)p.retrieve=(async(id:string)=>{calls.push(id);assert(snapshots.has(id),'No real invoice retrieval: fixture must explicitly register current resource');return structuredClone(snapshots.get(id)!);})as typeof p.retrieve;
  return {
    calls,
    remember<T extends Stripe.Invoice>(invoice:T):T {snapshots.set(invoice.id,structuredClone(invoice));return invoice;},
    rememberEvent<T extends {data:{object:{id:string}}}>(event:T):T {snapshots.set(event.data.object.id,structuredClone(event.data.object)as unknown as Stripe.Invoice);return event;},
    restore(){protos.forEach((p,i)=>{p.retrieve=originals[i];});},
  };
}
