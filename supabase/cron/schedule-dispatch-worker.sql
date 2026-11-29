-- Run once in the Supabase SQL Editor after enabling pg_cron, pg_net and Vault.
-- Replace the values before execution. Do not commit real secrets to Git.
select vault.create_secret('https://YOUR_PROJECT_REF.supabase.co', 'speed_arrow_project_url');
select vault.create_secret('YOUR_LONG_RANDOM_DISPATCH_WORKER_SECRET', 'speed_arrow_worker_secret');

select cron.schedule(
  'speed-arrow-dispatch-worker-every-minute',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name='speed_arrow_project_url')
      || '/functions/v1/delivery-dispatch-worker',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'x-dispatch-worker-secret',
      (select decrypted_secret from vault.decrypted_secrets where name='speed_arrow_worker_secret')
    ),
    body := jsonb_build_object('trigger','cron')
  ) as request_id;
  $$
);

-- Inspect recent executions:
-- select * from cron.job_run_details order by start_time desc limit 20;
--
-- Remove the job:
-- select cron.unschedule('speed-arrow-dispatch-worker-every-minute');
