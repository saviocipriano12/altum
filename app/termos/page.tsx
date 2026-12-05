import type { Metadata } from "next";
import Link from "next/link";
import { SiteShell } from "@/components/public/site-shell";

export const metadata: Metadata = {
  title: "Termos de Uso",
  description: "Termos de uso da plataforma Cyprian.",
};

export default function TermosPage() {
  return (
    <SiteShell>
      <div className="bg-slate-50 px-5 py-14 text-slate-900">
        <article className="mx-auto max-w-3xl rounded-3xl border border-slate-200 bg-white p-7 shadow-sm sm:p-10">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
            Cyprian
          </p>
          <h1 className="mt-3 text-3xl font-semibold">Termos de Uso</h1>
          <p className="mt-2 text-sm text-slate-500">
            Ultima atualizacao: 17 de setembro de 2026
          </p>
          <div className="mt-8 space-y-7 text-sm leading-7 text-slate-700">
            <section>
              <h2 className="text-lg font-semibold text-slate-950">
                1. Uso da plataforma
              </h2>
              <p>
                A Cyprian oferece recursos de operacao comercial, atendimento,
                CRM, automacao e inteligencia artificial. A conta deve ser usada
                de forma licita, por pessoas autorizadas pela empresa
                cadastrada.
              </p>
            </section>
            <section>
              <h2 className="text-lg font-semibold text-slate-950">
                2. Conta e seguranca
              </h2>
              <p>
                O titular e responsavel por manter seus meios de acesso
                protegidos, usar dados corretos e comunicar imediatamente
                qualquer suspeita de acesso indevido. Contas e credenciais nao
                devem ser compartilhadas.
              </p>
            </section>
            <section>
              <h2 className="text-lg font-semibold text-slate-950">
                3. Teste e assinatura
              </h2>
              <p>
                Novas contas self-service recebem sete dias de teste gratuito.
                Ao final, o acesso aos recursos operacionais depende da
                contratacao de um plano ativo. Valores, limites e recursos
                aparecem antes da confirmacao do checkout.
              </p>
            </section>
            <section>
              <h2 className="text-lg font-semibold text-slate-950">
                Cobranca e cancelamento
              </h2>
              <p>
                A assinatura mensal e renovada automaticamente no cartao de
                credito pelo Asaas, pelo valor apresentado na contratacao. Taxas
                de implantacao, quando aplicaveis, sao informadas e formalizadas
                separadamente. O responsavel pode solicitar cancelamento pela
                central de assinatura da Cyprian, sem precisar apresentar motivo.
                O cancelamento interrompe a recorrencia e remove cobrancas ainda
                nao pagas vinculadas a essa assinatura; o acesso ao periodo ja
                pago e preservado quando aplicavel.
              </p>
              <p>
                Oferecemos garantia comercial de reembolso da primeira
                mensalidade em ate sete dias do primeiro pagamento, sem prejuizo
                dos direitos legais aplicaveis. O processamento do estorno
                depende do meio de pagamento e da confirmacao do Asaas. Atrasos
                possuem tres dias corridos de tolerancia antes do bloqueio
                operacional. O login e a central de assinatura permanecem
                disponiveis para regularizacao. Para atualizacao do cartao,
                mudanca para um plano inferior, documentos fiscais ou
                solicitacoes sobre exportacao e retencao dos dados, contate a
                Cyprian.
              </p>
            </section>
            <section>
              <h2 className="text-lg font-semibold text-slate-950">
                4. Dados e integracoes
              </h2>
              <p>
                O cliente declara possuir base legal para os dados e mensagens
                processados em sua operacao. Integracoes externas tambem seguem
                os termos de seus respectivos provedores.
              </p>
            </section>
            <section>
              <h2 className="text-lg font-semibold text-slate-950">
                5. Disponibilidade e uso aceitavel
              </h2>
              <p>
                Podemos aplicar limites, suspender abuso, uso fraudulento ou
                risco de seguranca e realizar manutencoes necessarias.
                Incidentes relevantes serao tratados conforme os canais
                operacionais da Cyprian.
              </p>
            </section>
            <section>
              <h2 className="text-lg font-semibold text-slate-950">
                6. Contato
              </h2>
              <p>
                Duvidas contratuais, de privacidade ou seguranca podem ser
                enviadas pela{" "}
                <Link href="/contato" className="font-bold text-blue-700">
                  pagina de contato
                </Link>
                .
              </p>
            </section>
          </div>
        </article>
      </div>
    </SiteShell>
  );
}
