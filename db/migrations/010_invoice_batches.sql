BEGIN;
CREATE TABLE sl_invoice_batches (
 tenant_id uuid NOT NULL REFERENCES sl_tenants(id),
 id uuid NOT NULL,
 label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
 subject text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,id),
 FOREIGN KEY (tenant_id,subject) REFERENCES sl_memberships(tenant_id,subject)
);
CREATE TABLE sl_invoice_batch_items (
 tenant_id uuid NOT NULL,
 batch_id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 PRIMARY KEY (tenant_id,batch_id,invoice_id),
 FOREIGN KEY (tenant_id,batch_id) REFERENCES sl_invoice_batches(tenant_id,id),
 FOREIGN KEY (tenant_id,invoice_id) REFERENCES sl_invoices(tenant_id,id)
);
ALTER TABLE sl_invoice_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_invoice_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE sl_invoice_batch_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_invoice_batch_items FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_invoice_batch_scope ON sl_invoice_batches
 USING (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
CREATE POLICY sl_invoice_batch_item_scope ON sl_invoice_batch_items
 USING (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
REVOKE ALL ON sl_invoice_batches,sl_invoice_batch_items FROM PUBLIC;
COMMIT;
