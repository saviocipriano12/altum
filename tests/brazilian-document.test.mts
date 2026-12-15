import assert from "node:assert/strict";
import test from "node:test";
import { formatBrazilianDocument, isValidBrazilianDocument, normalizeBrazilianDocument } from "../lib/brazilian-document.ts";

test("alphanumeric CNPJ preserves letters and follows the Receita Federal check-digit example", () => {
  assert.equal(normalizeBrazilianDocument("12.abc.345/01de-35"), "12ABC34501DE35");
  assert.equal(isValidBrazilianDocument("12.ABC.345/01DE-35"), true);
  assert.equal(isValidBrazilianDocument("12.ABC.345/01DE-34"), false);
  assert.equal(formatBrazilianDocument("12ABC34501DE35"), "12.ABC.345/01DE-35");
});

test("validation does not discard letters, invalid suffixes or excess length to turn another value into a valid document", () => {
  for (const value of ["CPF:529.982.247-25", "52998224725X", "529982247250000", "04.252.011/0001-10X", "12ABC34501DEAB"]) {
    assert.equal(isValidBrazilianDocument(value), false, value);
  }
});

test("normaliza e valida CPF", () => {
  assert.equal(normalizeBrazilianDocument("529.982.247-25"), "52998224725");
  assert.equal(isValidBrazilianDocument("529.982.247-25"), true);
  assert.equal(isValidBrazilianDocument("111.111.111-11"), false);
  assert.equal(formatBrazilianDocument("52998224725"), "529.982.247-25");
});

test("normaliza e valida CNPJ", () => {
  assert.equal(isValidBrazilianDocument("04.252.011/0001-10"), true);
  assert.equal(isValidBrazilianDocument("00.000.000/0000-00"), false);
  assert.equal(formatBrazilianDocument("04252011000110"), "04.252.011/0001-10");
});
