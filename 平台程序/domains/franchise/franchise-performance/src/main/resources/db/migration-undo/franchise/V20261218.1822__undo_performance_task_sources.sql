DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM fr_perf_task WHERE type IN (
    'auto:customerRegistrations',
    'auto:confirmedInvitations',
    'auto:actualVisits',
    'auto:signedContracts',
    'auto:verifiedVideoPublications',
    'auto:baselineCompletedNodes'
  )) THEN RAISE EXCEPTION 'Bound performance tasks exist; preserve their original source and period before rollback'; END IF;
END $$;
ALTER TABLE fr_perf_task DROP CONSTRAINT ck_fr_perf_task_type;
ALTER TABLE fr_perf_task ADD CONSTRAINT ck_fr_perf_task_type CHECK (type IN (
    'manual',
    'auto:collectionsAmount',
    'auto:contract',
    'auto:completedNodes',
    'auto:onTimeNodes',
    'auto:publications',
    'auto:effectiveLeads',
    'auto:qualifiedDeliveries',
    'auto:approvedDeliverables',
    'auto:financeRegistrations'
));
