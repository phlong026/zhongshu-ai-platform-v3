package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.framework.common.exception.ErrorCode;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;

import java.util.List;
import java.util.Map;

/** Structured details are exposed only by the engineering command controllers. */
public final class EngGateFailure extends ServiceException {
    private final List<Map<String, Object>> blockers;

    EngGateFailure(ErrorCode code, List<Map<String, Object>> blockers) {
        super(code);
        this.blockers = List.copyOf(blockers);
    }

    public CommonResult<Map<String, Object>> result() {
        CommonResult<Map<String, Object>> result = CommonResult.error(this);
        // Older mini-program builds read the nested data object as the whole error.
        result.setData(Map.of("code", result.getCode(), "msg", result.getMsg(), "blockers", blockers));
        return result;
    }
}
