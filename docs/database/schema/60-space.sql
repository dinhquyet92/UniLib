-- Phòng, chỗ ngồi.

CREATE SCHEMA space;

CREATE TABLE space.room (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  library_id  uuid NOT NULL,
  name        text NOT NULL,
  capacity    integer NOT NULL CHECK (capacity > 0),
  features    text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library
);
CREATE TABLE space.booking (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  room_id     uuid NOT NULL,
  person_id   uuid NOT NULL,
  slot        tstzrange NOT NULL CHECK (NOT isempty(slot)
                AND NOT lower_inf(slot) AND NOT upper_inf(slot)),
  state       text NOT NULL DEFAULT 'booked' CHECK (state IN
              ('booked','checked_in','no_show','cancelled')),
  CONSTRAINT no_double_booking
    EXCLUDE USING gist (tenant_id WITH =, room_id WITH =, slot WITH &&)
    WHERE (state IN ('booked','checked_in')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, room_id) REFERENCES space.room,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person
);
