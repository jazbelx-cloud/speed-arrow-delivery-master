update public.rider_compensation_rules set max_distance_km=10.99
where version_id='01d437da-76b1-4ba5-b6e7-cc3629f4cc4c' and rule_type='distance_base' and min_distance_km=10.00 and max_distance_km=11.00;
update public.rider_compensation_rules set min_distance_km=11.00,condition='{"min_exclusive":false}'::jsonb
where version_id='01d437da-76b1-4ba5-b6e7-cc3629f4cc4c' and rule_type='distance_base' and min_distance_km=11.00 and max_distance_km=12.00;
update public.rider_compensation_rules set max_distance_km=11.99
where version_id='01d437da-76b1-4ba5-b6e7-cc3629f4cc4c' and rule_type='distance_base' and min_distance_km=11.00 and max_distance_km=12.00;
update public.rider_compensation_rules set min_distance_km=12.00,condition='{"min_exclusive":false}'::jsonb
where version_id='01d437da-76b1-4ba5-b6e7-cc3629f4cc4c' and rule_type='distance_base' and min_distance_km=12.00 and max_distance_km=13.00;
update public.rider_compensation_rules set max_distance_km=12.99
where version_id='01d437da-76b1-4ba5-b6e7-cc3629f4cc4c' and rule_type='distance_base' and min_distance_km=12.00 and max_distance_km=13.00;
update public.rider_compensation_rules set min_distance_km=13.00,condition='{"min_exclusive":false}'::jsonb
where version_id='01d437da-76b1-4ba5-b6e7-cc3629f4cc4c' and rule_type='distance_base' and min_distance_km=13.00 and max_distance_km=14.00;
update public.rider_compensation_rules set max_distance_km=13.99
where version_id='01d437da-76b1-4ba5-b6e7-cc3629f4cc4c' and rule_type='distance_base' and min_distance_km=13.00 and max_distance_km=14.00;
update public.rider_compensation_rules set min_distance_km=14.00,condition='{"min_exclusive":false}'::jsonb
where version_id='01d437da-76b1-4ba5-b6e7-cc3629f4cc4c' and rule_type='distance_base' and min_distance_km=14.00 and max_distance_km=15.00;
