-- Dữ liệu cá nhân: yêu cầu của chủ thể dữ liệu và đồng ý theo mục đích (docs/dac-ta/phap-ly-vn.md, mục 3.1 và 3.2). Chỉ thêm bảng mới.

CREATE SCHEMA privacy;

CREATE TABLE privacy.request (
  tenant_id        uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id               uuid NOT NULL DEFAULT uuidv7(),
  person_id        uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('access','export','rectify','erase','restrict','object','withdraw')),
  state            text NOT NULL DEFAULT 'received'
                   CHECK (state IN ('received','responded','processing','done','partial','refused','cancelled')),
  detail           text CHECK (length(detail) <= 2000),
  received_at      timestamptz NOT NULL DEFAULT now(),
  ack_due_at       timestamptz NOT NULL,
  due_at           timestamptz NOT NULL,
  extended_until   timestamptz,
  extension_reason text CHECK (length(extension_reason) <= 1000),
  responded_at     timestamptz,
  closed_at        timestamptz,
  assignee_id      uuid,
  decided_by       uuid,
  outcome          text CHECK (length(outcome) <= 2000),
  version          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person,
  CHECK (ack_due_at <= due_at),
  CHECK (extended_until IS NULL OR (extended_until > due_at AND extension_reason IS NOT NULL)),
  CHECK ((closed_at IS NOT NULL) = (state IN ('done','partial','refused','cancelled')))
);
CREATE INDEX ON privacy.request (tenant_id, person_id, received_at DESC);
CREATE INDEX request_open ON privacy.request (tenant_id, due_at) WHERE closed_at IS NULL;

CREATE TABLE privacy.request_event (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  request_id  uuid NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,
  event       text NOT NULL CHECK (event IN ('received','assigned','responded','extended','processing','done','partial','refused','cancelled','exported')),
  detail      jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES privacy.request,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES iam.person
);
CREATE INDEX ON privacy.request_event (tenant_id, request_id, at);
CREATE TRIGGER request_event_append_only BEFORE UPDATE OR DELETE ON privacy.request_event
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

CREATE TABLE privacy.consent_event (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  person_id  uuid NOT NULL,
  purpose    text NOT NULL CHECK (purpose IN ('history','optional_mail','personalisation','ai')),
  granted    boolean NOT NULL,
  version    text NOT NULL CHECK (length(version) BETWEEN 1 AND 32),
  channel    text NOT NULL CHECK (channel IN ('web','counter','import','legacy')),
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person
);
CREATE INDEX ON privacy.consent_event (tenant_id, person_id, purpose, at DESC);
CREATE TRIGGER consent_event_append_only BEFORE UPDATE OR DELETE ON privacy.consent_event
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();
