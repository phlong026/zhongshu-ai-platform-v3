ALTER TABLE fr_eng_plan_node
    ADD COLUMN baseline_start_date DATE,
    ADD COLUMN actual_started_at DATE,
    ADD CONSTRAINT ck_fr_eng_node_actual_start CHECK (completed_at IS NULL OR actual_started_at IS NULL OR completed_at >= actual_started_at);

-- Only recover a baseline from the earliest preserved dated plan snapshot.
WITH first_plan AS (
    SELECT DISTINCT ON (v.company_id, v.project_id, n.value->>'nodeIndex')
        v.company_id, v.project_id, (n.value->>'nodeIndex')::integer AS node_index,
        (n.value->>'startDate')::date AS start_date
    FROM fr_eng_plan_version v
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.nodes)='array' THEN v.nodes ELSE '[]'::jsonb END) AS n(value)
    WHERE n.value->>'nodeIndex' IS NOT NULL AND n.value->>'startDate' IS NOT NULL
    ORDER BY v.company_id, v.project_id, n.value->>'nodeIndex', v.version
)
UPDATE fr_eng_plan_node n SET baseline_start_date=f.start_date
FROM first_plan f
WHERE n.company_id=f.company_id AND n.project_id=f.project_id AND n.node_index=f.node_index;

-- The official START milestone already has an actual project fact. Ordinary legacy nodes stay unknown.
UPDATE fr_eng_plan_node n SET actual_started_at=p.actual_start_at
FROM fr_eng_project p
WHERE p.company_id=n.company_id AND p.id=n.project_id AND n.milestone='START'
    AND p.actual_start_at IS NOT NULL AND n.completed_at=p.actual_start_at;
