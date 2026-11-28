import assert from "node:assert/strict";
import { brl } from "../src/currency.ts";
const clean = (value) => value.replace(/\s+/g, " ");
assert.equal(clean(brl("1234.56", "DEBIT")), "-R$ 1.234,56");
assert.equal(clean(brl("-1234.56", "DEBIT")), "-R$ 1.234,56");
assert.equal(clean(brl("-1234.56", "CREDIT")), "R$ 1.234,56");
assert.equal(clean(brl("-0.00", "DEBIT")), "R$ 0,00");
assert.equal(clean(brl("-500.00")), "-R$ 500,00");
assert.equal(
  clean(brl("9999999999999999.99", "DEBIT")),
  "-R$ 9.999.999.999.999.999,99",
);
assert.equal(clean(brl("99.995", "DEBIT")), "-R$ 100,00");
console.log(
  "Sinais por natureza, idempotência, zero e precisão monetária aprovados.",
);
