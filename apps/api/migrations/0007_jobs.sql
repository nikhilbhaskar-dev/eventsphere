-- Up Migration
-- A small queue inside Postgres, for hosting without SQS. Unused on AWS.
CREATE TABLE jobs (
  id           bigint PRIMARY KEY, -- the outbox row it came from
  body         text NOT NULL,
  attempts     integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL -- not before this time. Taking a job moves it forward.
);
CREATE INDEX jobs_waiting_idx ON jobs (available_at) WHERE attempts < 5;

-- Down Migration
DROP TABLE jobs;
