-- Up Migration
-- An order is created when seats are held, so a hold and an order are one record.
CREATE TABLE orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users (id),
  event_id        uuid NOT NULL REFERENCES events (id),
  status          text NOT NULL DEFAULT 'held' CHECK (status IN (
    'held', 'payment_pending', 'confirmed', 'expired', 'released',
    'refund_pending', 'refunded', 'refund_failed'
  )),
  total_paise     integer NOT NULL CHECK (total_paise > 0),
  hold_expires_at timestamptz NOT NULL,
  closed_reason   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, event_id) -- target for the seats foreign key below
);
CREATE INDEX orders_user_event_idx ON orders (user_id, event_id);
CREATE INDEX orders_open_idx ON orders (event_id) WHERE status IN ('held', 'payment_pending');

CREATE TABLE order_seats (
  order_id    uuid NOT NULL REFERENCES orders (id),
  seat_id     integer NOT NULL REFERENCES seats (id),
  price_paise integer NOT NULL CHECK (price_paise > 0), -- copied, so later price changes do not matter
  sold_at     timestamptz,
  released_at timestamptz, -- set when a sold seat is cancelled
  PRIMARY KEY (order_id, seat_id),
  CONSTRAINT order_seats_released_after_sale CHECK (released_at IS NULL OR sold_at IS NOT NULL)
);

-- EVERY SEAT SOLD ONCE. A second active sale of a seat fails here, whatever the code does.
CREATE UNIQUE INDEX order_seats_one_active_sale
  ON order_seats (seat_id) WHERE sold_at IS NOT NULL AND released_at IS NULL;

-- Both columns together: a seat cannot belong to an order for another event.
ALTER TABLE seats ADD CONSTRAINT seats_order_fkey
  FOREIGN KEY (order_id, event_id) REFERENCES orders (id, event_id);
CREATE INDEX seats_order_id_idx ON seats (order_id) WHERE order_id IS NOT NULL;

CREATE TABLE idempotency_keys (
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key          text NOT NULL,
  request_hash bytea NOT NULL,
  status_code  integer,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- Down Migration
DROP TABLE idempotency_keys;
ALTER TABLE seats DROP CONSTRAINT seats_order_fkey;
DROP INDEX seats_order_id_idx;
DROP TABLE order_seats;
DROP TABLE orders;
