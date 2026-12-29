-- Phòng, chỗ ngồi.

CREATE SCHEMA space;

CREATE TABLE space.room (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  library_id  uuid NOT NULL,
  name        text NOT NULL,
  capacity    integer NOT NULL CHECK (capacity > 0),
  features    text[] NOT NULL DEFAULT '{}',
  open_from   time NOT NULL DEFAULT '07:00',   -- giờ mở, theo múi giờ của cơ sở
  open_to     time NOT NULL DEFAULT '21:00',
  max_minutes integer NOT NULL DEFAULT 120 CHECK (max_minutes BETWEEN 15 AND 720),
  active      boolean NOT NULL DEFAULT true,
  CHECK (open_from < open_to),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, library_id, name),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library
);
CREATE TABLE space.booking (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  room_id     uuid NOT NULL,
  person_id   uuid,                      -- NULL sau khi xoá dữ liệu cá nhân (chỉ khi không còn hiệu lực)
  slot        tstzrange NOT NULL CHECK (NOT isempty(slot)
                AND NOT lower_inf(slot) AND NOT upper_inf(slot)),
  state       text NOT NULL DEFAULT 'booked' CHECK (state IN
              ('booked','checked_in','no_show','cancelled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (person_id IS NOT NULL OR state <> 'booked'),
  CONSTRAINT no_double_booking
    EXCLUDE USING gist (tenant_id WITH =, room_id WITH =, slot WITH &&)
    WHERE (state IN ('booked','checked_in')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, room_id) REFERENCES space.room,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person
);
CREATE INDEX ON space.booking (tenant_id, person_id);
