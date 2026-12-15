-- 更正应付结算投影，不改写原始凭证、金额或已确认的月账。
-- 已结清仅指公司不再欠付；员工应归还的负余额仍按有效净额在往来中列示。
CREATE OR REPLACE FUNCTION fr_fin_refresh_payable(p_org bigint, p_id bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    bill fr_fin_payable%ROWTYPE;
    due numeric;
    net numeric;
    new_status text;
BEGIN
    SELECT * INTO bill FROM fr_fin_payable WHERE company_id=p_org AND id=p_id AND NOT deleted FOR UPDATE;
    IF NOT FOUND OR bill.status='已作废' THEN RETURN; END IF;
    due := bill.total_cents;
    SELECT COALESCE(sum(m.amount_cents - greatest(COALESCE(m.pending_link_cents,0),
               COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f
                         WHERE f.company_id=p_org AND f.payment_id=m.id AND f.refund_direction='expense'
                           AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL),0))),0)
      INTO net FROM fr_fin_payment m
      WHERE m.company_id=p_org AND m.payable_id=p_id AND m.status='已核实' AND NOT m.deleted;
    IF bill.source_type='reimbursement' THEN
        SELECT m.amount_cents - COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f
                 WHERE f.company_id=p_org AND f.payment_id=m.id AND f.funding_type='EMPLOYEE'
                   AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL),0)
          INTO due FROM fr_fin_payment m WHERE m.company_id=p_org AND m.id::text=bill.source_ref
                              AND m.status='已核实' AND NOT m.deleted AND m.funding_type='EMPLOYEE';
        IF NOT FOUND THEN RETURN; END IF;
        SELECT net-COALESCE(sum(r.amount_cents-COALESCE((
            SELECT sum(f.amount_cents) FROM fr_fin_refund f
            WHERE f.company_id=r.company_id AND f.receipt_id=r.id AND f.refund_direction='client'
              AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
          ),0)),0) INTO net FROM fr_fin_receipt r
          WHERE r.company_id=p_org AND r.source_type='manual' AND r.source_ref='employee-recovery:'||p_id
            AND r.status='已登记' AND NOT r.deleted;
    END IF;
    new_status := CASE WHEN net>=due THEN '已结清' ELSE '进行中' END;
    IF bill.status IS DISTINCT FROM new_status THEN
        UPDATE fr_fin_payable SET status=new_status,update_time=now() WHERE id=p_id AND company_id=p_org;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION fr_fin_payable_fact_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    before_row jsonb;
    after_row jsonb;
    fact record;
    bill_id bigint;
BEGIN
    IF TG_OP<>'INSERT' THEN before_row:=to_jsonb(OLD); END IF;
    IF TG_OP<>'DELETE' THEN after_row:=to_jsonb(NEW); END IF;
    IF TG_TABLE_NAME='fr_fin_payment' THEN
        FOR fact IN SELECT DISTINCT (r->>'company_id')::bigint org,(r->>'id')::bigint payment,(r->>'payable_id')::bigint bill
                    FROM (VALUES(before_row),(after_row)) v(r) WHERE r IS NOT NULL ORDER BY org,bill
        LOOP
            PERFORM fr_fin_refresh_payment_bills(fact.org,fact.payment,fact.bill);
        END LOOP;
    ELSIF TG_TABLE_NAME='fr_fin_refund' THEN
        FOR fact IN SELECT DISTINCT (r->>'company_id')::bigint org,(r->>'payment_id')::bigint payment
                    FROM (VALUES(before_row),(after_row)) v(r) WHERE r->>'payment_id' IS NOT NULL ORDER BY org,payment
        LOOP
            SELECT payable_id INTO bill_id FROM fr_fin_payment WHERE company_id=fact.org AND id=fact.payment;
            PERFORM fr_fin_refresh_payment_bills(fact.org,fact.payment,bill_id);
        END LOOP;
        -- 历史员工归还退款关联的是收款而不是付款。更正关联时旧、新两张报销单都须刷新。
        FOR fact IN
            SELECT DISTINCT q.company_id org,q.id bill
            FROM (VALUES(before_row),(after_row)) v(x)
            JOIN fr_fin_receipt r ON r.company_id=(x->>'company_id')::bigint AND r.id=(x->>'receipt_id')::bigint
            JOIN fr_fin_payable q ON q.company_id=r.company_id AND q.source_type='reimbursement'
              AND r.source_ref='employee-recovery:'||q.id
            WHERE r.source_type='manual' AND r.source_ref LIKE 'employee-recovery:%'
            ORDER BY org,bill
        LOOP
            PERFORM fr_fin_refresh_payable(fact.org,fact.bill);
        END LOOP;
    ELSIF TG_TABLE_NAME='fr_fin_receipt' THEN
        FOR fact IN SELECT DISTINCT (r->>'company_id')::bigint org,r->>'source_ref' ref
                    FROM (VALUES(before_row),(after_row)) v(r) WHERE r->>'source_ref' LIKE 'employee-recovery:%'
        LOOP
            SELECT id INTO bill_id FROM fr_fin_payable WHERE company_id=fact.org AND source_type='reimbursement'
                AND 'employee-recovery:'||id=fact.ref;
            IF FOUND THEN PERFORM fr_fin_refresh_payable(fact.org,bill_id); END IF;
        END LOOP;
    ELSE
        PERFORM fr_fin_refresh_payable(NEW.company_id,NEW.id);
    END IF;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS fr_expense_refund_settlement ON fr_fin_refund;
CREATE TRIGGER fr_expense_refund_settlement AFTER INSERT OR DELETE OR UPDATE OF
    payment_id,receipt_id,company_id,amount_cents,status,refund_direction,funding_type,deleted,replaced_by_id ON fr_fin_refund
    FOR EACH ROW EXECUTE FUNCTION fr_fin_payable_fact_changed();

-- 新触发器不重放旧事件。仅对同公司且存在有效退款的员工归还单重算报销状态；
-- 锁序与原结算一致；状态未变则不写入。历史收付凭证、金额及已确认快照不动。
DO $$
DECLARE bill record;
BEGIN
    FOR bill IN
        SELECT DISTINCT q.company_id, q.id
        FROM fr_fin_refund f
        JOIN fr_fin_receipt r ON r.company_id=f.company_id AND r.id=f.receipt_id
        JOIN fr_fin_payable q ON q.company_id=r.company_id AND r.source_ref='employee-recovery:'||q.id
        JOIN fr_fin_payment m ON m.company_id=q.company_id AND m.id::text=q.source_ref
        WHERE f.refund_direction='client' AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
          AND r.source_type='manual' AND r.source_ref LIKE 'employee-recovery:%' AND r.status='已登记' AND NOT r.deleted
          AND q.source_type='reimbursement' AND q.status<>'已作废' AND NOT q.deleted
          AND m.funding_type='EMPLOYEE' AND m.status='已核实' AND NOT m.deleted
        ORDER BY q.company_id, q.id
    LOOP
        PERFORM fr_fin_refresh_payable(bill.company_id, bill.id);
    END LOOP;
END $$;
