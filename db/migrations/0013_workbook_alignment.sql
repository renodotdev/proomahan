-- Workbook alignment: stable unit codes, record provenance, fee funds, and per-unit fee exceptions.

ALTER TABLE app.units
 ADD COLUMN code text CHECK (code ~ '^[A-Z]{3}-[A-Za-z0-9]{2,6}$'),
 ADD COLUMN source text CHECK (length(source) <= 200),
 ADD COLUMN verified boolean NOT NULL DEFAULT true;
CREATE UNIQUE INDEX unit_code_per_tenant ON app.units(tenant_id, code) WHERE code IS NOT NULL;

-- Existing rows were entered by administrators and stay verified; imports set verified=false.
ALTER TABLE app.unit_ownerships
 ADD COLUMN source text CHECK (length(source) <= 200),
 ADD COLUMN verified boolean NOT NULL DEFAULT true;
ALTER TABLE app.unit_occupancies
 ADD COLUMN source text CHECK (length(source) <= 200),
 ADD COLUMN verified boolean NOT NULL DEFAULT true;

-- A fund is the purpose money is held for (Kas, IPL, Sampah); a cash account is where it is held.
CREATE TABLE app.funds (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES app.tenants(id),
 code text NOT NULL CHECK (code ~ '^[a-z][a-z0-9-]{0,29}$'),
 name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
 active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (tenant_id,id),
 UNIQUE (tenant_id,code)
);
ALTER TABLE app.fee_items ADD COLUMN fund_id uuid;
ALTER TABLE app.fee_items ADD FOREIGN KEY (tenant_id,fund_id) REFERENCES app.funds(tenant_id,id);

-- A fee that a unit does not owe for a period: paid to someone else, or not applicable (e.g. a public facility).
CREATE TABLE app.unit_fee_exceptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES app.tenants(id),
 unit_id uuid NOT NULL,
 fee_item_id uuid NOT NULL,
 reason text NOT NULL CHECK (reason IN ('paid_elsewhere','not_applicable')),
 note text CHECK (length(note) <= 500),
 start_date date NOT NULL,
 end_date date,
 recorded_by uuid NOT NULL REFERENCES app.user_profiles(user_id),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (tenant_id,id),
 FOREIGN KEY (tenant_id,unit_id) REFERENCES app.units(tenant_id,id),
 FOREIGN KEY (tenant_id,fee_item_id) REFERENCES app.fee_items(tenant_id,id),
 CHECK (end_date IS NULL OR end_date > start_date),
 UNIQUE (tenant_id,unit_id,fee_item_id,start_date)
);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['funds','unit_fee_exceptions'] LOOP
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY tenant_boundary ON app.%I USING (tenant_id=app.tenant_context()) WITH CHECK (tenant_id=app.tenant_context())', t);
  EXECUTE format('REVOKE ALL ON app.%I FROM PUBLIC', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON app.%I TO proomahan_app', t);
  EXECUTE format('ALTER TABLE app.%I ADD COLUMN row_version bigint NOT NULL DEFAULT 1 CHECK (row_version>0)', t);
  EXECUTE format('CREATE TRIGGER touch_record_version BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.touch_record_version()', t);
 END LOOP;
END $$;
