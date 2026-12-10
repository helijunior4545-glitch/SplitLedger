import assert from "node:assert/strict";
import { test } from "node:test";
import { createInvoice, formatAda, parseAda } from "./invoice.js";

test("an invoice preserves exact lovelace across both payouts", () => {
  const invoice = createInvoice({ reference: "  Web work ", agencyAmount: "14.123456", collaboratorAmount: "5.876545" });
  assert.equal(invoice.reference, "Web work");
  assert.equal(invoice.total, 20_000_001n);
  assert.equal(formatAda(invoice.total), "20.000001");
  assert.equal(formatAda(invoice.agencyAmount), "14.123456");
  assert.equal(formatAda(parseAda("0.000001")), "0.000001");
});

test("unsupported amounts fail before calculating a split", () => {
  for (const amount of ["0", "-1", "1e2", "1.0000001", "45000000001"]) {
    assert.throws(() => parseAda(amount));
  }
});

test("the invoice rejects empty references and totals above the supply bound", () => {
  assert.throws(() => createInvoice({ reference: " ", agencyAmount: "1", collaboratorAmount: "1" }), /reference/);
  assert.throws(() => createInvoice({ reference: "Test", agencyAmount: "45000000000", collaboratorAmount: "1" }), /total/);
});
