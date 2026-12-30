-- Roof replacement configurator schema. Idempotent: safe to run on every start.
create extension if not exists pgcrypto;

-- Published price books are immutable; the single draft is what the admin screens edit.
create table if not exists price_books (
  version       integer primary key,
  document      jsonb not null,
  note          text not null,
  published_by  text not null,
  published_at  timestamptz not null default now()
);

create table if not exists price_book_draft (
  id            integer primary key default 1 check (id = 1),
  base_version  integer not null references price_books(version),
  document      jsonb not null,
  updated_at    timestamptz not null default now()
);

create table if not exists price_book_edits (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor      text not null,
  op         text not null,
  path       text not null,
  old_value  jsonb,
  new_value  jsonb
);

create table if not exists leads (
  id            uuid primary key default gen_random_uuid(),
  first_name    text not null,
  last_name     text not null,
  email         text not null,
  phone         text not null,
  street        text not null,
  city          text not null,
  state         text not null,
  zip           text not null,
  lat           double precision,
  lng           double precision,
  market_code   text,
  property      jsonb not null default '{}',
  utm           jsonb not null default '{}',
  consent_at    timestamptz,
  answers       jsonb,
  created_at    timestamptz not null default now()
);

create table if not exists measurements (
  id                 bigserial primary key,
  lead_id            uuid not null references leads(id),
  kind               text not null check (kind in ('instant', 'verified', 'estimate')),
  status             text not null check (status in ('pending', 'ready', 'no_result', 'failed')),
  provider_order_id  text unique,
  contract_id        uuid,
  result             jsonb,
  requested_at       timestamptz not null default now(),
  received_at        timestamptz
);
create index if not exists measurements_lead on measurements (lead_id, kind);

create table if not exists quotes (
  id                  uuid primary key default gen_random_uuid(),
  lead_id             uuid not null references leads(id),
  price_book_version  integer not null references price_books(version),
  measurement_id      bigint references measurements(id),
  measurement         jsonb not null,
  answers             jsonb not null,
  selections          jsonb not null,
  body                jsonb not null,
  hash                text not null,
  total_cents         bigint not null,
  created_at          timestamptz not null default now()
);
create index if not exists quotes_lead on quotes (lead_id, created_at);

create table if not exists configurations (
  id            uuid primary key default gen_random_uuid(),
  lead_id       uuid not null references leads(id),
  name          text not null,
  resume_token  text not null unique,
  quote_id      uuid not null references quotes(id),
  held_until    timestamptz not null,
  status        text not null default 'saved' check (status in ('saved', 'checkout')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists contracts (
  id                 uuid primary key default gen_random_uuid(),
  configuration_id   uuid not null unique references configurations(id),
  quote_id           uuid not null references quotes(id),
  quote_hash         text not null,
  total_cents        bigint not null,
  deposit_cents      bigint not null,
  status             text not null check (status in
                       ('sent', 'declined', 'signed', 'deposited', 'change_order', 'verified')),
  envelope_id        text unique,
  pdf                bytea not null,
  report_order_id    text,
  production_job_id  text,
  created_at         timestamptz not null default now(),
  signed_at          timestamptz,
  deposited_at       timestamptz,
  verified_at        timestamptz
);

create table if not exists payments (
  id            uuid primary key default gen_random_uuid(),
  contract_id   uuid not null references contracts(id),
  intent_id     text not null unique,
  checkout_url  text not null,
  amount_cents  bigint not null,
  status        text not null check (status in ('pending', 'succeeded', 'failed', 'amount_mismatch')),
  method        text,
  created_at    timestamptz not null default now(),
  paid_at       timestamptz
);
create unique index if not exists payments_one_open on payments (contract_id) where status in ('pending', 'succeeded');

create table if not exists change_orders (
  id                    uuid primary key default gen_random_uuid(),
  contract_id           uuid not null references contracts(id),
  quote_id              uuid not null references quotes(id),
  previous_total_cents  bigint not null,
  new_total_cents       bigint not null,
  envelope_id           text unique,
  pdf                   bytea not null,
  status                text not null check (status in ('pending', 'sent', 'signed', 'declined')),
  created_at            timestamptz not null default now(),
  signed_at             timestamptz
);

create table if not exists financing_applications (
  id                uuid primary key default gen_random_uuid(),
  configuration_id  uuid not null references configurations(id),
  provider_ref      text not null unique,
  amount_cents      bigint not null,
  status            text not null check (status in ('started', 'approved', 'declined')),
  terms             jsonb,
  created_at        timestamptz not null default now(),
  decided_at        timestamptz
);

-- One row per provider event. The insert and the change it causes commit together.
create table if not exists webhook_inbox (
  provider     text not null,
  event_id     text not null,
  event_type   text not null,
  payload      jsonb not null,
  received_at  timestamptz not null default now(),
  primary key (provider, event_id)
);

-- Calls to vendors that must not block a homeowner: written in the same transaction, drained by the worker.
create table if not exists outbox (
  id               bigserial primary key,
  topic            text not null,
  payload          jsonb not null,
  status           text not null default 'pending' check (status in ('pending', 'done', 'dead')),
  attempts         integer not null default 0,
  next_attempt_at  timestamptz not null default now(),
  last_error       text,
  created_at       timestamptz not null default now(),
  done_at          timestamptz
);
create index if not exists outbox_due on outbox (next_attempt_at) where status = 'pending';

create table if not exists renders (
  id            uuid primary key default gen_random_uuid(),
  lead_id       uuid references leads(id),
  sample_home   text,
  photo_sha256  text not null,
  color_hex     text not null,
  polygons      jsonb not null,
  created_at    timestamptz not null default now()
);
