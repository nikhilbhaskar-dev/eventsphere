-- Up Migration
ALTER TABLE events
  ADD COLUMN waiting_room_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN is_demo              boolean NOT NULL DEFAULT false;

-- Buyers of the rush simulator. They can never sign in.
ALTER TABLE users ADD COLUMN is_simulated boolean NOT NULL DEFAULT false;

ALTER TABLE orders
  DROP CONSTRAINT orders_payment_provider_check,
  ADD CONSTRAINT orders_payment_provider_check CHECK (payment_provider IN ('razorpay', 'fake', 'simulated'));

CREATE TABLE demo_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid REFERENCES events (id) ON DELETE SET NULL,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'finished', 'failed')),
  counters    jsonb NOT NULL DEFAULT '{}',
  result      jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(), -- moves while the run is alive
  finished_at timestamptz
);
-- At most one run at a time, across all API processes.
CREATE UNIQUE INDEX demo_runs_one_running ON demo_runs (status) WHERE status = 'running';

-- Down Migration
DROP TABLE demo_runs;
ALTER TABLE orders
  DROP CONSTRAINT orders_payment_provider_check,
  ADD CONSTRAINT orders_payment_provider_check CHECK (payment_provider IN ('razorpay', 'fake'));
ALTER TABLE users DROP COLUMN is_simulated;
ALTER TABLE events DROP COLUMN is_demo, DROP COLUMN waiting_room_enabled;
