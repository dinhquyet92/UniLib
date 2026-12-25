-- Cơ sở dữ liệu mua: hợp đồng và số liệu COUNTER (docs/dac-ta/eresource.md).

CREATE SCHEMA eresource;

CREATE TABLE eresource.resource (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  provider   text CHECK (length(provider) <= 200),
  url        text CHECK (url ~ '^https?://' AND length(url) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE eresource.subscription (
  tenant_id          uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                 uuid NOT NULL DEFAULT uuidv7(),
  resource_id        uuid NOT NULL,
  contract_no        text CHECK (length(contract_no) <= 100),
  starts_on          date NOT NULL,
  ends_on            date NOT NULL,
  cost               bigint NOT NULL CHECK (cost BETWEEN 0 AND 1000000000000),
  expiry_notified_at timestamptz,
  CHECK (ends_on >= starts_on),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE
);
CREATE INDEX ON eresource.subscription (tenant_id, resource_id, ends_on);

CREATE TABLE eresource.usage (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  resource_id uuid NOT NULL,
  report      text NOT NULL CHECK (report ~ '^[A-Z]{2}(_[A-Z0-9]+)?$'),
  month       date NOT NULL CHECK (extract(day FROM month) = 1),
  metric      text NOT NULL CHECK (metric ~ '^[A-Za-z_]{1,60}$'),
  count       bigint NOT NULL CHECK (count >= 0),
  PRIMARY KEY (tenant_id, resource_id, report, month, metric),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE
);
