# 收款申报唯一性索引：迁移前冲突处理

迁移 `V20261211.1654` 为同一公司内的活动收款申报增加两项唯一约束：凭据文件 ID 唯一、非空交易参考号唯一。活动状态为 `PENDING`、`CONFIRMED`；`RETURNED`、`SUPERSEDED` 保留历史但不占用身份。

## 迁移行为

迁移先检查重复组，再创建索引。只要发现活动重复组就会抛出异常并回滚整次迁移。迁移**不会**删除申报、改写收款原单、清空凭据 ID、修改金额或改变已确认状态。

## 冲突盘点 SQL

按凭据检查：

```sql
SELECT company_id, voucher_file_id, COUNT(*) AS active_count,
       ARRAY_AGG(id ORDER BY id) AS declaration_ids
FROM fr_sale_collection_declaration
WHERE voucher_file_id IS NOT NULL
  AND status IN ('PENDING', 'CONFIRMED')
GROUP BY company_id, voucher_file_id
HAVING COUNT(*) > 1;
```

按交易参考号检查：

```sql
SELECT company_id, transaction_no, COUNT(*) AS active_count,
       ARRAY_AGG(id ORDER BY id) AS declaration_ids
FROM fr_sale_collection_declaration
WHERE transaction_no IS NOT NULL AND btrim(transaction_no) <> ''
  AND status IN ('PENDING', 'CONFIRMED')
GROUP BY company_id, transaction_no
HAVING COUNT(*) > 1;
```

核对每组原单及财务关联：

```sql
SELECT d.id, d.company_id, d.stage_id, d.status, d.amount_cents, d.method,
       d.transaction_no, d.received_date, d.applicant_user_id,
       d.voucher_file_id, d.receipt_id,
       r.status AS receipt_status, r.amount_cents AS receipt_amount_cents
FROM fr_sale_collection_declaration d
LEFT JOIN fr_fin_receipt r
  ON r.company_id = d.company_id AND r.id = d.receipt_id
WHERE d.status IN ('PENDING', 'CONFIRMED')
  AND (
    (d.company_id, d.voucher_file_id) IN (
      SELECT company_id, voucher_file_id FROM fr_sale_collection_declaration
      WHERE voucher_file_id IS NOT NULL AND status IN ('PENDING', 'CONFIRMED')
      GROUP BY company_id, voucher_file_id HAVING COUNT(*) > 1
    )
    OR (d.company_id, d.transaction_no) IN (
      SELECT company_id, transaction_no FROM fr_sale_collection_declaration
      WHERE transaction_no IS NOT NULL AND btrim(transaction_no) <> ''
        AND status IN ('PENDING', 'CONFIRMED')
      GROUP BY company_id, transaction_no HAVING COUNT(*) > 1
    )
  )
ORDER BY d.company_id, d.id;
```

## 处理规则

1. **任何 `CONFIRMED` 记录或带有 `receipt_id` 的记录：** 不得直接改状态、删除原单或解除关联。暂停发布，由财务核对真实到账、付款、退款和合同期次；需要纠错时使用现有原单退款、冲销或更正链路，并保留全部关联。
2. **全部为 `PENDING` 且没有财务收款原单：** 先核对项目、期次、金额、方式、日期、申请人和凭据。只有确认是同一笔业务的重复申报，才可在审批后保留一条原单、将重复申报标记为 `SUPERSEDED`。原记录不删除，凭据和申报内容不覆盖；在发布工单中记录操作人、时间、保留的原单 ID、被替代的原单 ID 和核对依据。
3. **同一身份对应不同期次、金额、日期、方式或申请人：** 不自动选择“最新”或“最早”记录；暂停发布，交由财务逐笔确认。
4. 处理完成后重新执行两条盘点 SQL，确认无活动重复组，再重试迁移。若仍有重复，迁移继续失败是预期的安全保护。

禁止通过删除历史申报、清空 `voucher_file_id`、改写 `receipt_id` 或放宽唯一约束来让迁移通过。
