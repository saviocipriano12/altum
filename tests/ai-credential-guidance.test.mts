import assert from "node:assert/strict";
import test from "node:test";
import { composeAiResponse } from "../lib/server/ai/response-composer.ts";

test("account access questions preserve useful guidance without a payment warning", () => {
  for (const [inboundText, draftText] of [
    ["Os vendedores precisam compartilhar a minha senha?", "Não, cada vendedor tem seu próprio acesso e não precisa compartilhar senha."],
    ["Como troco a minha senha?", "Use a opção de alterar senha da sua conta. Não precisa me enviar sua senha."],
    ["Esqueci minha senha", "Use a recuperação de acesso. Nunca compartilhe sua senha."],
    ["Posso dividir o acesso?", "Sua senha é pessoal. Não compartilhe sua senha com outras pessoas."],
    ["Você consegue recuperar minha senha?", "Não posso enviar sua senha. Use a recuperação de acesso."],
    ["O histórico fica visível para qualquer vendedor?", "O histórico respeita as permissões de cada vendedor."],
  ]) {
    const result = composeAiResponse({ inboundText, draftText });
    assert.equal(result.text, draftText);
    assert.deepEqual(result.receipt.blockedReasons, []);
  }
});

test("the assistant cannot request, echo or accept access credentials", () => {
  for (const [inboundText, draftText] of [
    ["Preciso de ajuda", "Qual é a sua senha?"], ["Como entro?", "Me envie sua senha para conferir."],
    ["Como entro?", "Não compartilhe dados, mas me informe sua senha."], ["Como entro?", "Não, pode me enviar sua senha."],
    ["Preciso de ajuda", "Me diga sua senha."], ["Preciso de ajuda", "Cole o código de verificação aqui."],
    ["Minha senha é ExemploFicticio123!", "Vou verificar o acesso."], ["Posso te enviar minha senha?", "Pode mandar."],
    ["Preciso de ajuda", "Sua senha é ExemploFicticio123!"], ["Meu código de acesso: 123456", "Obrigado."],
    ["Minha senha é pessoal", "Sua senha é pessoal."], ["Preciso de ajuda", "Senha temporária: ExemploFicticio123!"],
  ]) {
    const result = composeAiResponse({ inboundText, draftText, verifiedExecution: true });
    assert.ok(result.receipt.blockedReasons.includes("sensitive_access_data"), JSON.stringify({ inboundText, draftText }));
    assert.doesNotMatch(result.text, /cartão|financeir|ExemploFicticio|123456|pode mandar/i);
    assert.match(result.text, /Não compartilhe sua senha/);
  }
});

test("payment secrets still receive the existing protection", () => {
  const result = composeAiResponse({ inboundText: "Posso mandar o cartão completo e a senha?", draftText: "Pode mandar os dados." });
  assert.ok(result.receipt.blockedReasons.includes("sensitive_payment_data"));
  assert.match(result.text, /Não envie número completo do cartão/);
});
