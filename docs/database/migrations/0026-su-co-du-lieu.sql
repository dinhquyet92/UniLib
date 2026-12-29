-- Sổ sự cố dữ liệu cá nhân (docs/dac-ta/phap-ly-vn.md, mục 3.5). Chỉ thêm bảng mới.
CREATE TABLE privacy.incident (
  tenant_id        uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id               uuid NOT NULL DEFAULT uuidv7(),
  detected_at      timestamptz NOT NULL,
  description      text NOT NULL CHECK (length(description) BETWEEN 1 AND 4000),
  data_kinds       text[] NOT NULL DEFAULT '{}',
  affected_estimate integer CHECK (affected_estimate >= 0),
  sensitive        boolean NOT NULL DEFAULT false,            -- có dữ liệu vị trí, sinh trắc học: phải báo cả chủ thể trong 72 giờ
  state            text NOT NULL DEFAULT 'open' CHECK (state IN ('open','must_report','no_report_proposed','closed_no_report','reported')),
  assessed_by      uuid,
  assess_reason    text CHECK (length(assess_reason) <= 2000),
  no_report_approved_by uuid,
  reported_at      timestamptz,
  receipt_no       text CHECK (length(receipt_no) <= 200),
  subjects_notified_at timestamptz,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, assessed_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, no_report_approved_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person,
  CONSTRAINT incident_two_people CHECK (no_report_approved_by IS NULL OR no_report_approved_by <> assessed_by),
  CONSTRAINT incident_reported CHECK ((state = 'reported') = (reported_at IS NOT NULL AND receipt_no IS NOT NULL))
);
CREATE INDEX ON privacy.incident (tenant_id, detected_at DESC);

CREATE TABLE privacy.incident_event (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  incident_id uuid NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid NOT NULL,
  event       text NOT NULL CHECK (event IN ('created','assessed','no_report_approved','reported','subjects_notified')),
  detail      jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES privacy.incident,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES iam.person
);
CREATE INDEX ON privacy.incident_event (tenant_id, incident_id, at);
CREATE TRIGGER incident_event_append_only BEFORE UPDATE OR DELETE ON privacy.incident_event
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();
