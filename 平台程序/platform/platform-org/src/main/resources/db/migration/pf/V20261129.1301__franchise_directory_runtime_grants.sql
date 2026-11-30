-- Production revokes default PUBLIC execution. The account triggers call these
-- helpers as the application role when onboarding or updating a franchise.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_app') THEN
        GRANT EXECUTE ON FUNCTION
            public.pf_franchise_directory_project(public.pf_franchise_account, boolean),
            public.pf_store_project(public.pf_franchise_account),
            public.pf_map_matches_city(public.pf_map_region, text, text),
            public.pf_map_name(text)
        TO platform_app;
    END IF;
END $$;
