LOCK TABLE fr_eng_material IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM fr_eng_material WHERE usage_areas IS NOT NULL) THEN
        RAISE EXCEPTION 'Material usage areas are already recorded; preserve the column when rolling back.';
    END IF;
END $$;

ALTER TABLE fr_eng_material DROP COLUMN usage_areas;
