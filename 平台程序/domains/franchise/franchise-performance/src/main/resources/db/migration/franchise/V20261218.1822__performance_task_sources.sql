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
    'auto:financeRegistrations',
    'auto:customerRegistrations',
    'auto:confirmedInvitations',
    'auto:actualVisits',
    'auto:signedContracts',
    'auto:verifiedVideoPublications',
    'auto:baselineCompletedNodes'
));
