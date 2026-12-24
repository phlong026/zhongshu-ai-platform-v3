"""R04: synthetic records for run.py's disposable database only. No connection or CLI."""
import hashlib
from pathlib import Path


class NewFinanceData(RuntimeError):
    """The pinned pre-payroll API cannot read this database safely."""


def require_legacy_compatible(query):
    # Rehearsal-only negative control for the pinned PREVIOUS_REV, not a general downgrade rule.
    incompatible = query("""
        SELECT EXISTS(SELECT 1 FROM fr_fin_purchase_allocation)
            OR EXISTS(SELECT 1 FROM fr_fin_purchase_check)
            OR EXISTS(SELECT 1 FROM fr_fin_payroll_record)
            OR EXISTS(SELECT 1 FROM fr_fin_payroll_review)
            OR EXISTS(SELECT 1 FROM fr_fin_payroll_rule)
            OR EXISTS(SELECT 1 FROM fr_fin_payable WHERE payroll_record_id IS NOT NULL);
    """)
    if incompatible == "t":
        raise NewFinanceData("Cannot start the pre-payroll API with new finance documents")
    if incompatible != "f":
        raise AssertionError("Missing compatibility result; keep the old API stopped")


def seed_legacy(query):
    query("""
        BEGIN;
        INSERT INTO fr_fin_receipt(id,company_id,source_type,source_ref,name,amount_cents,
                                   received_date,registrar_user_id,transaction_no)
        VALUES(981401,981400,'manual','r04-old','R04 legacy',12001,'2026-11-15',11,'R04-RECEIPT');
        INSERT INTO fr_fin_txn_no(id,company_id,txn_no,owner_type,owner_id)
        VALUES(981402,981400,'R04-RECEIPT','receipt',981401);
        COMMIT;
    """)


def verify_legacy(query):
    if query("""
        SELECT r.id,r.source_type,r.source_ref,r.amount_cents,r.status,r.received_date::text
        FROM fr_fin_receipt r JOIN fr_fin_txn_no t ON t.company_id=r.company_id AND t.owner_id=r.id
          AND t.owner_type='receipt' AND t.txn_no=r.transaction_no AND NOT t.closed
        WHERE r.company_id=981400 AND r.transaction_no='R04-RECEIPT' AND NOT r.deleted;
    """) != "981401|manual|r04-old|12001|已登记|2026-11-15":
        raise AssertionError("Legacy receipt or transaction identity changed")


def seed_new(query):
    query(Path(__file__).with_name("finance_records.sql").read_text(encoding="utf-8"))


def runtime_functions(query):
    # Compare exact overloads with the migrated source, including the pre-grant legacy schema.
    return query("""
        SELECT p.oid::regprocedure::text,
               has_function_privilege('public', p.oid, 'EXECUTE'),
               has_function_privilege('platform_app', p.oid, 'EXECUTE WITH GRANT OPTION')
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND has_function_privilege('platform_app', p.oid, 'EXECUTE')
        ORDER BY 1;
    """)


def verify_runtime_payment(app_query):
    # A readable ledger can still have broken settlement triggers after an ACL-free restore.
    result = app_query("""
        BEGIN;
        INSERT INTO fr_fin_payable(id,company_id,stage,total_cents,recipient,source_type,category)
        VALUES(990501,981400,'R04 check',5000,'R04 vendor','manual','材料');
        INSERT INTO fr_fin_payment(id,payable_id,company_id,amount_cents,pay_date,operator_user_id,account_name)
        VALUES(990502,990501,981400,5000,'2026-12-15',11,'R04');
        SELECT current_user,status FROM fr_fin_payable WHERE id=990501;
        UPDATE fr_fin_payment SET amount_cents=4900 WHERE id=990502;
        SELECT p.amount_cents,q.status FROM fr_fin_payment p JOIN fr_fin_payable q ON q.id=p.payable_id
        WHERE p.id=990502;
        ROLLBACK;
        SELECT EXISTS(SELECT 1 FROM fr_fin_payable WHERE id=990501)
            OR EXISTS(SELECT 1 FROM fr_fin_payment WHERE id=990502);
    """)
    if result.splitlines() != ["platform_app|已结清", "4900|进行中", "f"]:
        raise AssertionError("Restored application role could not settle, correct and roll back a payment")


def verify_current(query, expected=None):
    verify_legacy(query)
    # Compare each leg, not just the sum: a swapped supplier/order must not balance out.
    if query("""
        SELECT a.supply_id,q.id,p.id,a.amount_cents,a.total_cents,coalesce(p.transaction_no,'')
        FROM fr_fin_purchase_allocation a
        JOIN fr_eng_supply s ON s.company_id=a.company_id AND s.id=a.supply_id
        JOIN fr_fin_payable q ON q.company_id=s.company_id AND q.id=s.payable_id AND q.project_id=s.project_id
          AND q.source_ref='engineering-payable:'||s.project_id||':'||s.id AND q.recipient=s.supplier
        JOIN fr_fin_payment p ON p.company_id=q.company_id AND p.id=a.payment_id AND p.payable_id=q.id
        JOIN fr_fin_txn_no t ON t.company_id=a.company_id AND t.txn_no=a.transaction_no
          AND t.owner_type='payment' AND t.owner_id=981441 AND NOT t.closed
        WHERE a.company_id=981400 AND a.batch_id=981450 AND a.transaction_no='R04-PURCHASE'
          AND q.stage='engineering' AND q.total_cents=p.amount_cents AND q.status='已结清' AND NOT q.deleted
          AND p.amount_cents=a.amount_cents AND p.status='已核实' AND NOT p.deleted AND p.pending_link_cents=0
        ORDER BY a.supply_id;
    """) != "981421|981431|981441|10000|30000|R04-PURCHASE\n981422|981432|981442|20000|30000|":
        raise AssertionError("Purchase split, payable or bank transaction changed")
    if query("""
        SELECT r.id,r.user_id,r.month,r.version,r.snapshot->>'totalCents',q.id,p.id,p.amount_cents
        FROM fr_fin_payroll_record r
        JOIN fr_fin_payroll_review v ON v.company_id=r.company_id AND v.record_id=r.id
          AND v.approved AND v.reviewer_id<>r.author_user_id
        JOIN fr_fin_payable q ON q.company_id=r.company_id AND q.payroll_record_id=r.id
          AND q.source_type='manual' AND q.category='绩效薪酬' AND q.status='已结清' AND NOT q.deleted
        JOIN fr_fin_payment p ON p.company_id=q.company_id AND p.payable_id=q.id AND p.amount_cents=q.total_cents
        JOIN fr_fin_txn_no t ON t.company_id=p.company_id AND t.txn_no=p.transaction_no
          AND t.owner_type='payment' AND t.owner_id=p.id AND NOT t.closed
        WHERE r.company_id=981400 AND p.transaction_no='R04-PAYROLL' AND p.status='已核实'
          AND NOT p.deleted AND p.pending_link_cents=0;
    """) != "981460|15|2026-12|1|100000|981433|981443|75000":
        raise AssertionError("Payroll approval, version or original payment changed")

    # A second registration with new row IDs must still collide on the persisted command/bank keys.
    query("""
        DO $$ BEGIN
          IF (SELECT count(*) FROM pf_command_event WHERE org_id=981400 AND
             (command,aggregate_id,idempotency_key) IN (
              ('purchase-allocate',981450,'franchise:11:r04-purchase'),
              ('fin-payroll-payment-register',981443,'franchise:11:r04-payroll'))) <> 2 THEN
            RAISE EXCEPTION 'Lost finance command receipts';
          END IF;
          INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,revision,command,org_id,
                                       actor_user_id,payload_hash,idempotency_key)
          SELECT id+100,domain,aggregate_type,aggregate_id+100,1,command,org_id,actor_user_id,payload_hash,idempotency_key
          FROM pf_command_event WHERE org_id=981400
          ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
          IF FOUND THEN RAISE EXCEPTION 'Repeated command accepted'; END IF;
          INSERT INTO fr_fin_txn_no(id,company_id,txn_no,owner_type,owner_id)
          SELECT id+100,company_id,txn_no,owner_type,owner_id+100 FROM fr_fin_txn_no WHERE company_id=981400
          ON CONFLICT (company_id,txn_no) DO NOTHING;
          IF FOUND THEN RAISE EXCEPTION 'Repeated bank identity accepted'; END IF;
        END $$;
    """)
    # Include complete scoped rows, including the source snapshot, audit fields and ownership.
    tables = ("fr_fin_receipt", "fr_fin_txn_no", "fr_fin_payable", "fr_fin_payment",
              "fr_fin_purchase_allocation", "fr_fin_payroll_record", "fr_fin_payroll_review",
              "fr_eng_project", "fr_eng_plan_node", "fr_eng_material", "fr_eng_supply", "pf_command_event")
    parts = []
    for table in tables:
        scope = "org_id" if table == "pf_command_event" else "company_id"
        parts.append(f"SELECT '{table}' AS source, to_jsonb(t)::text AS row_data FROM {table} t WHERE {scope}=981400")
    rows = query(" UNION ALL ".join(parts) + " ORDER BY source,row_data;")
    digest = hashlib.sha256(rows.encode()).hexdigest()
    # 1 old receipt + 3 bank keys + 6 payables/payments + 2 splits + 2 payroll +
    # 6 project/material/supply rows + 2 command receipts. Reject extra or missing facts.
    if len(rows.splitlines()) != 22 or (expected is not None and digest != expected):
        raise AssertionError("Post-write finance rows differ from the frozen source")
    return digest
