-- Ordinary application rollback leaves these audit tables in place.
-- This guarded schema undo is limited to a truly unused installation.
DO $f08$ BEGIN
    IF to_regclass('fr_fin_material_return_claim') IS NULL AND to_regclass('fr_fin_material_return_resolution') IS NULL THEN
        RETURN;
    END IF;
    IF to_regclass('fr_fin_material_return_claim') IS NULL OR to_regclass('fr_fin_material_return_resolution') IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='退料结算审计结构不完整，禁止撤销';
    END IF;
    PERFORM set_config('lock_timeout','5s',true);
    LOCK TABLE fr_fin_material_return_claim, fr_fin_material_return_resolution IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM fr_fin_material_return_claim) OR EXISTS (SELECT 1 FROM fr_fin_material_return_resolution) THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='已有退料确认或凭据认领记录，禁止移除；回退应用时保留审计';
    END IF;
    DROP TABLE fr_fin_material_return_claim, fr_fin_material_return_resolution;
END $f08$;
