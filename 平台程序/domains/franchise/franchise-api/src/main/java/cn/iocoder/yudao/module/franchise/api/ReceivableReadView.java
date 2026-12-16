package cn.iocoder.yudao.module.franchise.api;

/** Opt-in read format; never a permission, command input or source of money. */
public final class ReceivableReadView {
    private ReceivableReadView() { }

    public static final String PARAMETER = "receivableView";
    public static final String VERIFIED_V1 = "verified-v1";

    public static boolean verified(String value) {
        return VERIFIED_V1.equals(value);
    }
}
