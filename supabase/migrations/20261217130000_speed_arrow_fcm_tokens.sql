-- Native Android FCM registrations for SPEED ARROW RIDER.
-- Tokens are writable only by trusted Edge Functions using the service role.
create table if not exists public.delivery_fcm_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token text not null unique,
  platform text not null default 'android' check (platform = 'android'),
  app_id text not null default 'com.jazbelx.speedarrow.rider',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint delivery_fcm_tokens_app_id_check check (app_id = 'com.jazbelx.speedarrow.rider'),
  constraint delivery_fcm_tokens_token_length_check check (length(token) between 80 and 4096)
);

create index if not exists delivery_fcm_tokens_user_active_idx
  on public.delivery_fcm_tokens (user_id, active);

alter table public.delivery_fcm_tokens enable row level security;
revoke all on table public.delivery_fcm_tokens from anon, authenticated;
grant all on table public.delivery_fcm_tokens to service_role;
