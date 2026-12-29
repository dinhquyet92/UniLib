-- Dữ liệu cá nhân: yêu cầu của chủ thể dữ liệu và đồng ý theo mục đích (docs/dac-ta/phap-ly-vn.md, mục 3.1 và 3.2).
-- Bảng chỉ thêm (request_event, consent_event) dùng platform.reject_change(): sửa hay xoá một dòng là lỗi.

CREATE SCHEMA privacy;

-- Một yêu cầu của bạn đọc: xem, xuất, sửa, xoá, hạn chế, phản đối, rút đồng ý. Hạn tính từ received_at (docs/dac-ta/phap-ly-vn.md, mục 3.1).
CREATE TABLE privacy.request (
  tenant_id        uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id               uuid NOT NULL DEFAULT uuidv7(),
  person_id        uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('access','export','rectify','erase','restrict','object','withdraw')),
  state            text NOT NULL DEFAULT 'received'
                   CHECK (state IN ('received','responded','processing','done','partial','refused','cancelled')),
  detail           text CHECK (length(detail) <= 2000),               -- lời người gửi
  received_at      timestamptz NOT NULL DEFAULT now(),
  ack_due_at       timestamptz NOT NULL,                              -- phải phản hồi chậm nhất lúc này (2 ngày làm việc)
  due_at           timestamptz NOT NULL,                              -- phải thực hiện xong chậm nhất lúc này
  extended_until   timestamptz,                                       -- gia hạn một lần
  extension_reason text CHECK (length(extension_reason) <= 1000),
  responded_at     timestamptz,
  closed_at        timestamptz,
  assignee_id      uuid,                                              -- người phụ trách đang nhận
  decided_by       uuid,
  outcome          text CHECK (length(outcome) <= 2000),              -- kết quả hay lý do từ chối, gửi lại cho người yêu cầu
  version          integer NOT NULL DEFAULT 1,
  erase_requested_by uuid,                                           -- xoá: người xin duyệt
  erase_approved_by  uuid,                                           -- và người thứ hai duyệt (khác người xin)
  erase_summary    jsonb,                                            -- số dòng đã xoá, ẩn danh, giữ theo từng nguồn
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, erase_requested_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, erase_approved_by) REFERENCES iam.person,
  CONSTRAINT two_people CHECK (erase_approved_by IS NULL OR erase_approved_by <> erase_requested_by),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person,
  CHECK (ack_due_at <= due_at),
  CHECK (extended_until IS NULL OR (extended_until > due_at AND extension_reason IS NOT NULL)),
  CHECK ((closed_at IS NOT NULL) = (state IN ('done','partial','refused','cancelled')))
);
CREATE INDEX ON privacy.request (tenant_id, person_id, received_at DESC);
CREATE INDEX request_open ON privacy.request (tenant_id, due_at) WHERE closed_at IS NULL;

-- Vết của từng yêu cầu: chỉ thêm.
CREATE TABLE privacy.request_event (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  request_id  uuid NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,                                                   -- NULL: hệ thống
  event       text NOT NULL CHECK (event IN ('received','assigned','responded','extended','processing','done','partial','refused','cancelled','exported')),
  detail      jsonb NOT NULL DEFAULT '{}',                            -- chỉ mã và số lượng, không có nội dung dữ liệu
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES privacy.request,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES iam.person
);
CREATE INDEX ON privacy.request_event (tenant_id, request_id, at);
CREATE TRIGGER request_event_append_only BEFORE UPDATE OR DELETE ON privacy.request_event
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Lời đồng ý theo mục đích: chỉ thêm, dòng mới nhất của mỗi (người, mục đích) là hiệu lực. Không có dòng là không đồng ý.
CREATE TABLE privacy.consent_event (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  person_id  uuid NOT NULL,
  purpose    text NOT NULL CHECK (purpose IN ('history','optional_mail','personalisation','ai')),
  granted    boolean NOT NULL,
  version    text NOT NULL CHECK (length(version) BETWEEN 1 AND 32),  -- phiên bản lời văn đã hiện ra; 'cu': chép từ cài đặt có trước
  channel    text NOT NULL CHECK (channel IN ('web','counter','import','legacy')),
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person
);
CREATE INDEX ON privacy.consent_event (tenant_id, person_id, purpose, at DESC);
CREATE TRIGGER consent_event_append_only BEFORE UPDATE OR DELETE ON privacy.consent_event
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Dấu nhận ra danh tính đã xoá, để đồng bộ, nhập lớp, đăng nhập không sinh lại hồ sơ (mục 3.3). Chỉ lưu HMAC-SHA256
-- (khoá ở SECRETS_DIR, không xoay) của mã hoặc idp_subject, không lưu bản rõ. Người quay lại học thì người phụ trách gỡ dấu.
CREATE TABLE privacy.erased_identity (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  code_hash  bytea NOT NULL CHECK (length(code_hash) = 32),
  request_id uuid,
  erased_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, code_hash),
  FOREIGN KEY (tenant_id, request_id) REFERENCES privacy.request
);

-- Sổ sự cố dữ liệu cá nhân: đồng hồ 72 giờ tính từ detected_at (docs/dac-ta/phap-ly-vn.md, mục 3.5). Chưa đánh giá thì coi như phải báo;
-- kết luận "không phải báo" cần lý do và người thứ hai duyệt. Hệ thống không tự báo cơ quan nhà nước: người phụ trách nộp rồi ghi số biên nhận.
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
