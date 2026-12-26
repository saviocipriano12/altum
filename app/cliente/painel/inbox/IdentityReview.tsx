"use client";

import { useEffect, useRef, useState } from "react";
import { Inbox } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";

type Item={id:string;assignment:"available"|"mine"|"team";channel:string;contact:string;text:string;reason:string;type:string;time:number};
export function IdentityReview({tenantId}:{tenantId:string}) {
  const [items,setItems]=useState<Item[]>([]);
  const [error,setError]=useState(false);
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const dialog=useRef<HTMLDialogElement>(null);
  const endpoint="/api/tenant/"+encodeURIComponent(tenantId)+"/inbox-review";
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load(){
      try{
        const res=await authedFetch(endpoint,{signal:controller.signal,cache:"no-store"});
        if(res.status===403){setItems([]);setError(false);dialog.current?.close();return;}
        if(!res.ok)throw Error();
        const data=await res.json();
        if(controller.signal.aborted)return;
        setItems(data.items);setError(false);
        if(!data.items.length)dialog.current?.close();
      }catch{if(!controller.signal.aborted)setError(true);}
      if(!controller.signal.aborted)timer=setTimeout(load,60000);
    }
    void load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[endpoint,refresh]);
  async function review(id:string,action:"claim"|"release"|"reviewed") {
    setBusy(true);setNotice("");
    try {
      const res=await authedFetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id,action})});
      if(res.status===409) {
        setNotice("A reserva mudou ou expirou. Confira a fila atualizada.");
      } else if(!res.ok) throw Error();
      else setItems(old=>action==="reviewed" ? old.filter(item=>item.id!==id) :
        old.map(item=>item.id!==id?item:{...item,assignment:action==="claim"?"mine":"available"}));
      setRefresh(n=>n+1);
    } catch {setError(true);} finally {setBusy(false);}
  }
  if(!items.length&&!error)return null;
  const label=error?"Verificar fila de revisão":"Revisar mensagens pendentes ("+items.length+")";
  return <>
    <button type="button" onClick={()=>dialog.current?.showModal()} title={label} aria-label={label} aria-haspopup="dialog"
      className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-orange-400">
      <Inbox className="h-4 w-4" aria-hidden="true"/>
      <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-orange-500 px-1 text-[11px] font-bold text-black" aria-hidden="true">
        {error?"!":items.length>50?"50+":items.length}
      </span>
    </button>
    <dialog ref={dialog} className="m-auto w-[min(92vw,480px)] max-h-[85dvh] rounded-2xl bg-white p-5 text-left text-sm text-neutral-950 backdrop:bg-black/40" aria-label="Mensagens em revisão">
      <div className="flex items-center justify-between gap-3"><strong>Mensagens em revisão</strong>
        <button type="button" className="p-2" onClick={()=>dialog.current?.close()}>Fechar</button></div>
      <p className="mb-3 text-neutral-600">A IA não respondeu. Ao assumir, você reserva a revisão por 15 minutos. Confira o telefone no WhatsApp e o cadastro no CRM antes de atender. Marcar como revisada só retira a entrada da fila.</p>
      {notice&&<p role="status">{notice}</p>}
      {error&&<button type="button" onClick={()=>setRefresh(n=>n+1)}>Falha ao atualizar. Tentar novamente</button>}
      {items.map(item=><article key={item.id} className="border-t py-3 [overflow-wrap:anywhere]">
        <strong>{item.contact}</strong> · {item.channel}
        <p className="text-xs">{new Date(item.time).toLocaleString("pt-BR")} · {item.reason==="missing"?"Cadastro ausente":item.reason==="ambiguous"?"Mais de um cadastro":"Vínculo divergente"}</p>
        <p className="my-2 whitespace-pre-wrap">{item.text}</p>
        {item.type!=="text"&&<p>Confira a mídia no WhatsApp de origem.</p>}
        {item.assignment==="team" ? <p>Em revisão por outra pessoa da equipe</p> :
          item.assignment==="available" ?
          <button type="button" disabled={busy} className="rounded-lg bg-neutral-900 px-3 py-2 text-white" onClick={()=>void review(item.id,"claim")}>Assumir revisão</button> :
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className="rounded-lg bg-neutral-900 px-3 py-2 text-white" onClick={()=>void review(item.id,"reviewed")}>Marcar como revisada</button>
            <button type="button" disabled={busy} className="rounded-lg border px-3 py-2" onClick={()=>void review(item.id,"release")}>Liberar para a equipe</button>
          </div>}
      </article>)}
    </dialog>
  </>;
}
