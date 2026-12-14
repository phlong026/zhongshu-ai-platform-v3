package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import java.util.List;
import java.util.Map;

/** 门店月奖模板。变更模板时同步升版，已核算版本使用各自的指标快照。 */
public final class PayrollIncentives {
    private PayrollIncentives() {}
    public static final String VERSION="2026-12-v1";
    public record Metric(String label,int weight) {}
    public record Scheme(String role,String family,String name,List<Metric> metrics) {}
    public record Input(String version,String role,Long targetCents,List<Integer> scores,Long withholdingCents) {}
    public static final List<Scheme> SCHEMES=List.of(
        new Scheme("sales","BUSINESS","业务员",List.of(
            new Metric("净回款达成",40),new Metric("有效签约",25),new Metric("有效接待",20),new Metric("移交完整",15))),
        new Scheme("sales-lead","BUSINESS","业务负责人",List.of(
            new Metric("团队净回款",40),new Metric("团队有效签约",25),new Metric("按期跟进",20),new Metric("移交完整",15))),
        new Scheme("engineer","ENGINEERING","施工员",List.of(
            new Metric("整改按期通过",35),new Metric("签收记录",25),new Metric("现场记录",20),new Metric("按期巡检",20))),
        new Scheme("project-manager","ENGINEERING","项目经理",List.of(
            new Metric("节点达成",35),new Metric("整改按期验收",25),new Metric("一次验收合格",25),new Metric("交付资料",15))),
        new Scheme("finance","FINANCE","财务经办",List.of(
            new Metric("及时入账",30),new Metric("原单匹配",30),new Metric("凭据完整",20),new Metric("往来核对",20))),
        new Scheme("finance-lead","FINANCE","财务负责人",List.of(
            new Metric("月末对账",30),new Metric("及时复核",25),new Metric("薪酬复核",25),new Metric("差错处理",20)))
    );
    static Map<String,Object> calculate(String family,Input input) {
        if(input==null||!VERSION.equals(input.version())) throw new ServiceException(409,"请重新载入月奖方案");
        Scheme scheme=SCHEMES.stream().filter(s->s.family().equals(family)&&s.role().equals(input.role())).findFirst()
                .orElseThrow(()->new ServiceException(400,"考核岗位不匹配"));
        if(input.scores()==null||input.scores().size()!=scheme.metrics().size()||input.targetCents()==null
            ||input.targetCents()<0||input.targetCents()>10000000000L||input.withholdingCents()==null
            ||input.withholdingCents()<0||input.withholdingCents()>1000000000000L)
            throw new ServiceException(400,"请核对目标奖金、代扣项及考核指标");
        int weights=0,points=0;
        for(int i=0;i<scheme.metrics().size();i++) {
            Integer score=input.scores().get(i);
            if(score==null) continue; // 无样本，按有效权重重算
            if(score<0||score>100)throw new ServiceException(400,"指标必须为0至100的整数");
            int weight=scheme.metrics().get(i).weight();
            weights+=weight;points+=weight*score;
        }
        if(weights==0)throw new ServiceException(400,"没有有效指标，请先核对考核依据");
        long denominator=100L*weights;
        long award=(input.targetCents()*points+denominator/2)/denominator;
        return Map.of("scheme",scheme,"input",input,"awardCents",Long.toString(award),
                "scoreHundredths",(100*points+weights/2)/weights);
    }
}
