package cn.iocoder.yudao.module.franchise.finance.enums;

import cn.iocoder.yudao.framework.common.exception.ErrorCode;

/**
 * 财务账簿错误码，段 1-102-000-xxx（加盟域自 1-100 起，模块依次排段）。
 * 消息面向财务，不含敏感凭据。
 */
public interface FranchiseFinErrorCodes {
    ErrorCode DESIGN_RECEIPT_EXCEED_PAYMENT = new ErrorCode(1_102_000_039,"设计核收金额超过原付款有效净额，请先核对退款和支出退回");
    ErrorCode PAYMENT_HAS_DESIGN_RECEIPT = new ErrorCode(1_102_000_040,"该付款仍有有效平台设计核收，请先更正关联核收");

    ErrorCode RECEIPT_NOT_FOUND = new ErrorCode(1_102_000_000, "收款记录不存在");
    ErrorCode RECEIPT_TXN_DUPLICATE = new ErrorCode(1_102_000_001, "该流水号已在本公司登记过，请核对原记录");
    ErrorCode RECEIPT_STATUS_CONFLICT = new ErrorCode(1_102_000_002, "收款状态已变化，请刷新后重试");
    ErrorCode RECEIPT_REVISION_STALE = new ErrorCode(1_102_000_003, "收款版本已变化，请刷新后重试");
    ErrorCode RECEIPT_NOT_VOIDABLE_SOURCE = new ErrorCode(1_102_000_004, "仅跨端预期应收可以撤销");
    ErrorCode REFUND_EXCEED_BALANCE = new ErrorCode(1_102_000_005, "退款金额超过该笔收款的剩余可退金额");
    ErrorCode REFUND_SOURCE_INVALID = new ErrorCode(1_102_000_006, "仅已登记的收款可以登记退款");
    ErrorCode REFUND_NOT_FOUND = new ErrorCode(1_102_000_007, "退款记录不存在");
    ErrorCode REFUND_ALREADY_REPLACED = new ErrorCode(1_102_000_008, "该退款已被更正，不能重复操作");
    ErrorCode REFUND_VOID_EXCEEDS_STAGE = new ErrorCode(1_102_000_054,
            "作废退款后该合同期次净收款将超过约定金额，请财务核对原单");
    ErrorCode TXN_NO_OCCUPIED = new ErrorCode(1_102_000_009, "该流水号已被其他记录占用");
    ErrorCode PAYMENT_EXCEED_PAYABLE = new ErrorCode(1_102_000_010, "累计付款超出应付金额");
    ErrorCode PAYMENT_PAYABLE_REQUIRED = new ErrorCode(1_102_000_011, "付款必须关联应付记录");
    ErrorCode PAYMENT_NOT_FOUND = new ErrorCode(1_102_000_012, "付款记录不存在");
    ErrorCode PURCHASE_BATCH_PAYMENT_NOT_VOIDABLE = new ErrorCode(1_102_000_053,
            "合并采购付款不能单笔作废，请核对原批次；仅在实际收到退款后登记支出退回");
    ErrorCode PAYMENT_NOT_FOUND_EXPENSE = new ErrorCode(1_102_000_030, "支出退回关联付款单不存在");
    ErrorCode EXPENSE_REFUND_EXCEED = new ErrorCode(1_102_000_031, "支出退回金额超过已付现金余额");
    ErrorCode EXPENSE_REFUND_SOURCE_INVALID = new ErrorCode(1_102_000_032, "仅已核实的付款可以登记支出退回");
    ErrorCode ABNORMAL_FUND_NOT_FOUND = new ErrorCode(1_102_000_033, "异常资金记录不存在");
    ErrorCode ABNORMAL_LINK_TARGET_INVALID = new ErrorCode(1_102_000_034, "关联目标单据不存在、已撤销或不属于当前组织");
    ErrorCode ABNORMAL_FUND_ALREADY_LINKED = new ErrorCode(1_102_000_035, "该异常资金已被关联，不能重复关联");
    ErrorCode ABNORMAL_DIRECTION_INVALID = new ErrorCode(1_102_000_036, "异常资金方向不合法");
    ErrorCode PAYMENT_HAS_ACTIVE_REFUND = new ErrorCode(1_102_000_037, "该付款存在有效支出退回，请先作废退回记录");
    ErrorCode RECONCILIATION_MONTH_INVALID = new ErrorCode(1_102_000_038, "对账月份格式不合法（须为 YYYY-MM）");
    ErrorCode PAYABLE_VOIDED = new ErrorCode(1_102_000_050, "应付已作废，付款未登记");
    ErrorCode REFUND_BEFORE_SOURCE = new ErrorCode(1_102_000_052, "退款或退回日期不能早于原收款或付款日期");
    ErrorCode DUPLICATE_EXPENSE_REVIEW = new ErrorCode(1_102_000_051, "有疑似重复的费用原单，请先核对");
    ErrorCode PAYABLE_NOT_FOUND = new ErrorCode(1_102_000_013, "应付记录不存在");
    ErrorCode BANK_FLOW_NOT_FOUND = new ErrorCode(1_102_000_014, "银行流水不存在");
    ErrorCode BANK_FLOW_TAKEN = new ErrorCode(1_102_000_015, "该银行流水已被确认入账");
    ErrorCode BANK_CONFIRM_AMOUNT_MISMATCH = new ErrorCode(1_102_000_016, "流水金额与应收金额不一致");
    ErrorCode BANK_RECEIPT_NOT_PENDING = new ErrorCode(1_102_000_017, "该应收不处于待登记状态，无法确认到账");
    ErrorCode ORG_MISMATCH = new ErrorCode(1_102_000_018, "不能操作其他组织的财务记录");
    ErrorCode COMMISSION_NOT_APPROVED = new ErrorCode(1_102_000_019, "该委托费用尚未批准，不能登记收款");
    ErrorCode COMMISSION_STAGE_INVALID = new ErrorCode(1_102_000_020, "期款与委托费用方案不符");
    ErrorCode DESIGN_SOURCE_INVALID = new ErrorCode(1_102_000_021, "设计收款来源信息不完整");
    ErrorCode FIN_SOURCE_FORBIDDEN = new ErrorCode(1_102_000_022, "该来源类型不允许手工登记");
    ErrorCode BUSINESS_RECEIPT_IMMUTABLE = new ErrorCode(1_102_000_023, "业务回款由交易流管理，不能直接修订");
    ErrorCode RECEIPT_ACCOUNT_UNAVAILABLE = new ErrorCode(1_102_000_055, "所选收款账户已不可用或与登记名称不一致，请重新选择");
    ErrorCode RECEIPT_ACCOUNT_INVALID_NAME = new ErrorCode(1_102_000_056, "请输入2至32字的账户别名，不要填写完整账号或密码，数字最多4位");
    ErrorCode RECEIPT_ACCOUNT_EXISTS = new ErrorCode(1_102_000_057, "此账户别名已使用，请使用现有账户或换一个名称");
    ErrorCode REFERENCE_INVALID_FIN = new ErrorCode(1_102_000_024, "业务回款来源不存在");
    ErrorCode VOUCHER_INVALID_FIN = new ErrorCode(1_102_000_025, "凭证文件不存在、未完成或不属于当前组织");
    // M08-T05 / R04：业务发生日期与录入时间分别保存——正常归单归月日期必填拒空，未来日期拒绝（计划另记）
    ErrorCode BUSINESS_DATE_REQUIRED = new ErrorCode(1_102_000_026, "业务发生日期必填，不能用创建时间代填");
    ErrorCode BUSINESS_DATE_FUTURE = new ErrorCode(1_102_000_027, "业务发生日期不能是未来日期");

}
