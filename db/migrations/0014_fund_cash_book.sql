-- Cash book by fund, monthly publication, and the public cash report.

ALTER TABLE app.cash_entries
 ADD COLUMN fund_id uuid,
 ADD COLUMN public_description text CHECK (length(btrim(public_description)) BETWEEN 1 AND 200),
 ADD COLUMN under_review boolean NOT NULL DEFAULT false,
 ADD COLUMN import_ref text CHECK (length(import_ref) <= 100);
ALTER TABLE app.cash_entries ADD FOREIGN KEY (tenant_id,fund_id) REFERENCES app.funds(tenant_id,id);
CREATE UNIQUE INDEX cash_entry_import_ref ON app.cash_entries(tenant_id,import_ref) WHERE import_ref IS NOT NULL;

-- A published month is frozen: corrections go into a later month.
CREATE TABLE app.cash_report_months (
 tenant_id uuid NOT NULL REFERENCES app.tenants(id),
 period date NOT NULL CHECK (period=date_trunc('month',period)::date),
 published_by uuid NOT NULL REFERENCES app.user_profiles(user_id),
 published_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,period)
);
ALTER TABLE app.cash_report_months ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_boundary ON app.cash_report_months USING (tenant_id=app.tenant_context()) WITH CHECK (tenant_id=app.tenant_context());
REVOKE ALL ON app.cash_report_months FROM PUBLIC;
GRANT SELECT, INSERT ON app.cash_report_months TO proomahan_app;

CREATE FUNCTION app.guard_published_cash() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE dates date[];
BEGIN
 IF TG_TABLE_NAME='cash_entries' THEN
  dates := ARRAY[NEW.transaction_date] || CASE WHEN TG_OP='UPDATE' THEN ARRAY[OLD.transaction_date] ELSE '{}'::date[] END;
 ELSIF NEW.origin='admin' THEN
  dates := ARRAY[NEW.claimed_paid_at];
 ELSE
  RETURN NEW; -- resident payments are dated when verified, which is always an open month
 END IF;
 IF EXISTS (SELECT 1 FROM app.cash_report_months m WHERE m.tenant_id=NEW.tenant_id
   AND m.period IN (SELECT date_trunc('month',d)::date FROM unnest(dates) d)) THEN
  RAISE EXCEPTION 'Cash month is published';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_published_cash BEFORE INSERT OR UPDATE ON app.cash_entries FOR EACH ROW EXECUTE FUNCTION app.guard_published_cash();
CREATE TRIGGER guard_published_cash BEFORE INSERT OR UPDATE ON app.payments FOR EACH ROW EXECUTE FUNCTION app.guard_published_cash();

-- Every movement of money by fund. Payments split by the fund of each paid line.
-- Staff-recorded payments are dated when paid; resident payments when verified.
CREATE VIEW app.fund_ledger WITH (security_invoker=true) AS
 SELECT e.tenant_id,e.id AS source_id,'manual'::text AS source,e.fund_id,e.transaction_date AS entry_date,e.direction,e.amount,
   e.category,e.public_description,e.under_review
 FROM app.cash_entries e WHERE e.voided_at IS NULL
 UNION ALL
 SELECT p.tenant_id,p.id,'payment',f.fund_id,
   CASE WHEN p.origin='admin' THEN p.claimed_paid_at ELSE (p.verified_at AT TIME ZONE t.timezone)::date END,
   'income',sum(a.amount),'Iuran warga',NULL,false
 FROM app.payments p JOIN app.tenants t ON t.id=p.tenant_id
 JOIN app.payment_allocations a ON (a.tenant_id,a.payment_id)=(p.tenant_id,p.id) AND a.stage='verified'
 JOIN app.invoice_items it ON (it.tenant_id,it.id)=(a.tenant_id,a.invoice_item_id)
 LEFT JOIN app.fee_items f ON (f.tenant_id,f.id)=(it.tenant_id,it.fee_item_id)
 WHERE p.status='verified'
 GROUP BY p.tenant_id,p.id,f.fund_id,t.timezone
 UNION ALL
 SELECT r.tenant_id,r.id,'reversal',f.fund_id,(r.reversed_at AT TIME ZONE t.timezone)::date,'expense',sum(a.amount),
   'Pembatalan pembayaran',NULL,false
 FROM app.payment_reversals r JOIN app.tenants t ON t.id=r.tenant_id
 JOIN app.payment_allocations a ON (a.tenant_id,a.payment_id)=(r.tenant_id,r.payment_id) AND a.stage='verified'
 JOIN app.invoice_items it ON (it.tenant_id,it.id)=(a.tenant_id,a.invoice_item_id)
 LEFT JOIN app.fee_items f ON (f.tenant_id,f.id)=(it.tenant_id,it.fee_item_id)
 GROUP BY r.tenant_id,r.id,f.fund_id,t.timezone;
REVOKE ALL ON app.fund_ledger FROM PUBLIC;
GRANT SELECT ON app.fund_ledger TO proomahan_app;

-- The only data the public cash page reads: published months, per-fund totals, category totals,
-- and each expense's date, fund, category, amount and public description. No people, units, payees or notes.
CREATE FUNCTION app.public_cash_report(tenant_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog AS $$
 WITH tenant AS (SELECT id FROM app.tenants WHERE slug=tenant_slug AND status='active'),
 months AS (SELECT m.period FROM app.cash_report_months m JOIN tenant ON m.tenant_id=tenant.id ORDER BY m.period DESC LIMIT 24),
 ledger AS (
  SELECT date_trunc('month',l.entry_date)::date AS period,l.entry_date,coalesce(f.name,'Lainnya') AS fund,l.direction,l.amount,
    l.category,l.public_description
  FROM app.fund_ledger l JOIN tenant ON l.tenant_id=tenant.id
  LEFT JOIN app.funds f ON (f.tenant_id,f.id)=(l.tenant_id,l.fund_id)
  WHERE NOT l.under_review AND l.entry_date < (SELECT max(period) + interval '1 month' FROM months)
 ),
 signed AS (SELECT *,CASE direction WHEN 'income' THEN amount ELSE -amount END AS delta FROM ledger)
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'period',to_char(m.period,'YYYY-MM'),
  'funds',(SELECT coalesce(jsonb_agg(jsonb_build_object(
     'fund',x.fund,'opening',x.opening::text,'income',x.income::text,'expense',x.expense::text,
     'closing',(x.opening+x.income-x.expense)::text) ORDER BY x.fund),'[]')
   FROM (SELECT fund,
     coalesce(sum(delta) FILTER (WHERE period<m.period),0) AS opening,
     coalesce(sum(amount) FILTER (WHERE period=m.period AND direction='income'),0) AS income,
     coalesce(sum(amount) FILTER (WHERE period=m.period AND direction='expense'),0) AS expense
     FROM signed WHERE period<=m.period GROUP BY fund) x),
  'categories',(SELECT coalesce(jsonb_agg(jsonb_build_object('direction',direction,'category',category,'total',total::text)
     ORDER BY direction DESC,total DESC),'[]')
   FROM (SELECT direction,category,sum(amount) AS total FROM ledger WHERE period=m.period GROUP BY 1,2) c),
  'expenses',(SELECT coalesce(jsonb_agg(jsonb_build_object('date',entry_date::text,'fund',fund,'category',category,
     'amount',amount::text,'description',public_description) ORDER BY entry_date,category,amount),'[]')
   FROM ledger WHERE period=m.period AND direction='expense')
 ) ORDER BY m.period DESC),'[]') FROM months m;
$$;
REVOKE ALL ON FUNCTION app.public_cash_report(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.public_cash_report(text) FROM proomahan_app;
