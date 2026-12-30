-- Up Migration
ALTER TABLE orders
  ADD COLUMN payment_provider   text CHECK (payment_provider IN ('razorpay', 'fake')),
  ADD COLUMN provider_order_id  text,
  ADD COLUMN checkout_at        timestamptz,
  ADD COLUMN payment_checked_at timestamptz, -- last time we asked the provider about this order
  ADD CONSTRAINT orders_provider_order_unique UNIQUE (payment_provider, provider_order_id);

CREATE INDEX orders_checkout_at_idx ON orders (checkout_at) WHERE status IN ('payment_pending', 'expired', 'released');

-- One row per captured payment we were told about. The unique key makes duplicates harmless.
CREATE TABLE payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            uuid NOT NULL REFERENCES orders (id),
  provider            text NOT NULL,
  provider_payment_id text NOT NULL,
  amount_paise        integer NOT NULL CHECK (amount_paise > 0),
  currency            text NOT NULL,
  applied             boolean NOT NULL, -- true if it bought the seats, false if it must go back
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_payment_id)
);
-- An order can be paid for by one payment only.
CREATE UNIQUE INDEX payments_one_applied_per_order ON payments (order_id) WHERE applied;
CREATE INDEX payments_order_id_idx ON payments (order_id);

CREATE TABLE refunds (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id         uuid NOT NULL UNIQUE REFERENCES payments (id), -- a payment is refunded once, in full
  amount_paise       integer NOT NULL CHECK (amount_paise > 0),
  reason             text NOT NULL,
  -- requested: not sent yet. submitted: provider accepted it. processed and failed: final answers.
  status             text NOT NULL DEFAULT 'requested'
                     CHECK (status IN ('requested', 'submitted', 'processed', 'failed')),
  provider_refund_id text UNIQUE,
  try_number         integer NOT NULL DEFAULT 1, -- goes up only when a person retries a failed refund
  last_attempt_at    timestamptz,
  last_error         text,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refunds_open_idx ON refunds (created_at) WHERE status IN ('requested', 'submitted');

CREATE TABLE webhook_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider          text NOT NULL,
  provider_event_id text NOT NULL,
  type              text NOT NULL,
  payload           jsonb NOT NULL,
  received_at       timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz,
  attempts          integer NOT NULL DEFAULT 0,
  last_error        text,
  UNIQUE (provider, provider_event_id)
);
CREATE INDEX webhook_events_open_idx ON webhook_events (received_at) WHERE processed_at IS NULL;

-- Down Migration
DROP TABLE webhook_events;
DROP TABLE refunds;
DROP TABLE payments;
DROP INDEX orders_checkout_at_idx;
ALTER TABLE orders
  DROP CONSTRAINT orders_provider_order_unique,
  DROP COLUMN payment_checked_at,
  DROP COLUMN checkout_at,
  DROP COLUMN provider_order_id,
  DROP COLUMN payment_provider;
