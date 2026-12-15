-- Synthetic R04 fixture only. No real recipients, bank activity, permissions or historical updates.
BEGIN;
INSERT INTO fr_eng_project(id,company_id,source_type,manager_user_id,name,author_user_id)
VALUES(981410,981400,'MANUAL',12,'R04 project',12);
INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name)
VALUES(981411,981400,981410,1,'R04 node');
INSERT INTO fr_eng_material(id,company_id,project_id,material_plan_id,node_id,name,unit,quantity)
VALUES(981412,981400,981410,981414,981411,'R04 A','件',1),
      (981413,981400,981410,981414,981411,'R04 B','件',2);
INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,quantity,supplier,unit_price_cents,basis,status,payable_id)
VALUES(981421,981400,981410,981412,1,'R04 vendor',10000,'sample','READY_FINANCE',981431),
      (981422,981400,981410,981413,2,'R04 vendor',10000,'sample','READY_FINANCE',981432);

INSERT INTO fr_fin_payroll_record(id,company_id,user_id,job_family,month,version,snapshot,note,author_user_id,author_post_id)
VALUES(981460,981400,15,'FINANCE','2026-12',1,
 '{"companyId":"981400","userId":"15","userName":"R04 staff","family":"FINANCE","month":"2026-12",
   "baseSalaryCents":"90000","commissionCents":"0","adjustmentCents":"0","commissions":[],
   "grossCents":"100000","totalCents":"100000","rule":null,"ruleStatus":"UNCONFIGURED",
   "calculationMode":"SCORECARD","cashFact":false,"incentive":{"awardCents":"10000","scoreHundredths":10000,
   "input":{"version":"2026-12-v1","role":"finance","targetCents":10000,"scores":[100,100,100,100],"withholdingCents":0}}}',
 'R04 sample',11,111);
INSERT INTO fr_fin_payroll_review(company_id,record_id,reviewer_id,post_id,approved,note)
VALUES(981400,981460,13,113,true,'R04 reviewed');

-- Two purchases share one bank identity. Payroll is a partial payout against the approved version.
INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient,source_type,source_ref,category,payroll_record_id)
VALUES(981431,981400,981410,'engineering',10000,'R04 vendor','engineering','engineering-payable:981410:981421','材料',NULL),
      (981432,981400,981410,'engineering',20000,'R04 vendor','engineering','engineering-payable:981410:981422','材料',NULL),
      (981433,981400,NULL,'2026-12 绩效薪酬',75000,'R04 staff','manual',NULL,'绩效薪酬',981460);
INSERT INTO fr_fin_payment(id,payable_id,company_id,project_id,amount_cents,pay_date,operator_user_id,account_name,transaction_no)
VALUES(981441,981431,981400,981410,10000,'2026-12-15',11,'R04','R04-PURCHASE'),
      (981442,981432,981400,981410,20000,'2026-12-15',11,'R04',NULL),
      (981443,981433,981400,NULL,75000,'2026-12-15',11,'R04','R04-PAYROLL');
INSERT INTO fr_fin_txn_no(id,company_id,txn_no,owner_type,owner_id)
VALUES(981451,981400,'R04-PURCHASE','payment',981441),(981452,981400,'R04-PAYROLL','payment',981443);
INSERT INTO fr_fin_purchase_allocation(company_id,batch_id,supply_id,payment_id,transaction_no,amount_cents,total_cents)
VALUES(981400,981450,981421,981441,'R04-PURCHASE',10000,30000),
      (981400,981450,981422,981442,'R04-PURCHASE',20000,30000);

INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,revision,command,org_id,actor_user_id,
                             actor_post_id,actor_role_code,payload,payload_hash,idempotency_key)
SELECT id,'franchise',kind,original,1,action,981400,11,111,'finance',payload,encode(sha256(convert_to(payload,'UTF8')),'hex'),key
FROM (VALUES
 (981471,'fin-purchase-transfer',981450,'purchase-allocate','{"batchId":981450,"totalCents":30000}','franchise:11:r04-purchase'),
 (981472,'fin-payroll-payment',981443,'fin-payroll-payment-register','{"payrollRecordId":981460,"amountCents":75000}','franchise:11:r04-payroll')
) AS sample(id,kind,original,action,payload,key);
COMMIT;
