-- Enable Supabase Realtime for the operational tables consumed by SPEED ARROW.
-- Additive only: no rows, policies, or business data are changed.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'riders',
    'vehicles',
    'delivery_orders',
    'delivery_routes',
    'delivery_assignment_offers',
    'delivery_assignment_candidate_queue'
  ]
  loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end
$$;
