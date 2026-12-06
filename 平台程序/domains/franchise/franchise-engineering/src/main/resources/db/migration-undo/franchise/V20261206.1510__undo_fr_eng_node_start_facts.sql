DO $$
BEGIN
    LOCK TABLE fr_eng_plan_node IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM fr_eng_plan_node WHERE actual_started_at IS NOT NULL AND milestone IS DISTINCT FROM 'START')
       OR EXISTS (SELECT 1 FROM pf_command_event WHERE aggregate_type='fr-eng-project' AND command='eng-node-start') THEN
        RAISE EXCEPTION 'Retain recorded node starts when rolling back the application';
    END IF;
    ALTER TABLE fr_eng_plan_node
        DROP CONSTRAINT IF EXISTS ck_fr_eng_node_actual_start,
        DROP COLUMN IF EXISTS actual_started_at,
        DROP COLUMN IF EXISTS baseline_start_date;
END $$;
