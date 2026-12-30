-- Up Migration
-- Work that must happen after a change. Written in the same transaction as the
-- change, so either both exist or neither does.
CREATE TABLE outbox (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic         text NOT NULL,
  payload       jsonb NOT NULL,
  delay_seconds integer NOT NULL DEFAULT 0 CHECK (delay_seconds BETWEEN 0 AND 900), -- SQS allows 15 minutes
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz
);
CREATE INDEX outbox_unpublished_idx ON outbox (id) WHERE published_at IS NULL;

CREATE TABLE tickets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL,
  seat_id       integer NOT NULL,
  event_id      uuid NOT NULL REFERENCES events (id),
  status        text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'void')),
  checked_in_at timestamptz,
  checked_in_by uuid REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, seat_id), -- a repeated message cannot issue a second ticket
  FOREIGN KEY (order_id, seat_id) REFERENCES order_seats (order_id, seat_id),
  CHECK ((checked_in_at IS NULL) = (checked_in_by IS NULL))
);
-- Two people can never hold a valid ticket for one seat.
CREATE UNIQUE INDEX tickets_one_valid_per_seat ON tickets (seat_id) WHERE status = 'valid';

-- Remembers which emails were sent, so a repeated message does not send another.
CREATE TABLE email_log (
  dedupe_key text PRIMARY KEY,
  claimed_at timestamptz NOT NULL,
  sent_at    timestamptz
);
CREATE INDEX event_staff_user_id_idx ON event_staff (user_id);
CREATE INDEX idempotency_keys_created_at_idx ON idempotency_keys (created_at);

-- Down Migration
DROP INDEX idempotency_keys_created_at_idx;
DROP INDEX event_staff_user_id_idx;
DROP TABLE email_log;
DROP TABLE tickets;
DROP TABLE outbox;
