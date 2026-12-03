# ADJ-FIN-SDK-01 — delta separado autorizado

Achado adicional fora dos 60 IDs originais. Autorização explícita em 2026-11-02, preservada em `DECISOES_PROPRIETARIO_20261102.json` e MISSAO-D059.

As Rules anteriores aceitavam atualização financeira de qualquer membro ativo, incluindo viewer recusado pela API. O teste de baseline teve 49 casos, 20 PASS/29 FAIL. A contagem inclui controles de contrato proposto e consequências da escrita anterior; não representa 29 defeitos independentes.

O delta aplica a responsabilidade C1 à leitura e edição por SDK, inclusive atribuição canônica e lead atual; exige capability para editar e impede edição de vínculo órfão/contraditório. Gestores conservam leitura de legado; a exceção administrativa global existente permanece.

No SDK tenant-bound são suportadas alterações de descrição/categoria, timestamp do servidor e identificação do próprio editor. Valor, estado de pagamento, vínculos, recibos e exclusão não podem contornar os serviços autenticados existentes. Não foi identificado consumidor tenant SDK ativo que crie ou apague lançamentos: o painel do cliente usa a API; a página administrativa de financeiro conserva listener antigo dentro de comentário; a ficha administrativa do cliente usa query SDK `clientId`, coberta como controle positivo de administrador global. O fluxo administrativo de serviço não foi substituído.

Campos extras legados permanecem intactos, sem migração ou exclusão. As novas Rules não certificam atomicidade com revogação em Auth: os testes SDK usam identidades fictícias de Rules e verificam perfil/membership persistidos. O teste L07 separado usa Auth real emulado para o serviço manual.

Execução usa somente `demo-altum-qa-lab`, Firestore Emulator em loopback, sem fornecedores externos. Cada resultado tem estados antes/depois em `lab/finance-sdk.jsonl`. Novos ensaios de revogação e vínculo estrangeiro ampliam a versão inicial de 49 para 51 casos; tentativas anteriores permanecem preservadas. Nenhuma publicação de Rules autorizada.

Controle adicional de campos de canal pessoal sem lead: a atribuição financeira prevalece. Versão final ampliada para 52 casos; as 51 aprovações anteriores não são apresentadas como execução deste novo caso.
