-- Up Migration
CREATE TABLE events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id       uuid NOT NULL REFERENCES users (id),
  title              text NOT NULL,
  description        text NOT NULL DEFAULT '',
  venue              text NOT NULL,
  starts_at          timestamptz NOT NULL,
  sale_starts_at     timestamptz NOT NULL,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'cancelled')),
  max_seats_per_user integer NOT NULL DEFAULT 6 CHECK (max_seats_per_user BETWEEN 1 AND 20),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT events_sale_before_start CHECK (sale_starts_at < starts_at)
);
CREATE INDEX events_organizer_id_idx ON events (organizer_id);
CREATE INDEX events_published_idx ON events (starts_at) WHERE status = 'published';

-- Gate staff is a permission for one event, not a global role.
CREATE TABLE event_staff (
  event_id uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE price_tiers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  name        text NOT NULL,
  price_paise integer NOT NULL CHECK (price_paise >= 100),
  UNIQUE (event_id, name),
  UNIQUE (event_id, id) -- target for the seats foreign key below
);

CREATE TABLE seats (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id        uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  tier_id         uuid NOT NULL,
  section         text NOT NULL,
  row_label       text NOT NULL,
  seat_number     integer NOT NULL CHECK (seat_number > 0),
  x               integer NOT NULL,
  y               integer NOT NULL,
  state           text NOT NULL DEFAULT 'available',
  order_id        uuid, -- foreign key arrives with the orders table in milestone 3
  hold_expires_at timestamptz,
  UNIQUE (event_id, section, row_label, seat_number),
  UNIQUE (event_id, x, y),
  -- Both columns together: a seat cannot use another event's price tier.
  FOREIGN KEY (event_id, tier_id) REFERENCES price_tiers (event_id, id),
  -- IS TRUE, because a CHECK accepts NULL as a pass.
  CONSTRAINT seats_state_is_consistent CHECK ((
    (state = 'available' AND order_id IS NULL     AND hold_expires_at IS NULL) OR
    (state = 'held'      AND order_id IS NOT NULL AND hold_expires_at IS NOT NULL) OR
    (state = 'sold'      AND order_id IS NOT NULL AND hold_expires_at IS NULL)
  ) IS TRUE)
);

-- Down Migration
DROP TABLE seats;
DROP TABLE price_tiers;
DROP TABLE event_staff;
DROP TABLE events;
