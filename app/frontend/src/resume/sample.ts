import type { ResumeDoc } from './parse'

/**
 * 模板画廊用的示例简历：一份结构完整、内容具体的中文后端工程师简历，
 * 长度约一页多一点，足以让不同字号/行高/间距的差异在缩略图里显示出来。
 *
 * 所有 id 都写死，保证每次渲染得到同一份文档，缩略图不会因为随机 id 抖动。
 */
export const SAMPLE_DOC: ResumeDoc = {
  name: '陈晓航',
  label: '后端工程师 · 6 年经验',
  phone: '138 0013 8000',
  email: 'chenxiaohang@163.com',
  sections: [
    {
      key: 'expect',
      label: '求职期望',
      kind: 'fields',
      fields: [
        { id: 'sample-field-role', label: '岗位', value: '后端工程师 / 服务端开发' },
        { id: 'sample-field-city', label: '城市', value: '杭州' },
        { id: 'sample-field-salary', label: '薪资', value: '25-35K · 14 薪' },
      ],
      entries: [],
      tags: [],
      text: '',
    },
    {
      key: 'work',
      label: '工作经历',
      kind: 'entries',
      fields: [],
      entries: [
        {
          id: 'sample-entry-work-1',
          title: '云账科技（杭州）有限公司',
          subtitle: '后端工程师 · 账务平台组',
          period: '2021.03 - 至今',
          bullets: [
            '重构账务清算链路：把分散在 4 个服务的结算逻辑收敛到统一账务中心，日终对账从 43 分钟降到 6 分钟，月度错账率由 0.08% 降到 0.01%。',
            '设计基于 Kafka 的异步出款流程，用补偿表加幂等键处理重复与失败回调；日均 120 万笔出款下 P99 稳定在 180ms 以内。',
            '推动 MySQL 按商户号分库分表（16 库 × 64 表），单表行数从 8 亿降到 5000 万，慢查询数量下降 92%。',
          ],
        },
        {
          id: 'sample-entry-work-2',
          title: '数联网络（上海）有限公司',
          subtitle: '后端开发 · 会员与营销',
          period: '2018.07 - 2021.02',
          bullets: [
            '把优惠叠加规则从硬编码改成可配置的规则表，运营上线一场新活动的平均耗时从 2 天缩短到 2 小时。',
            '用 Redis + Lua 实现秒杀库存扣减，在入口拦截 98% 的无效请求，峰值 3.2 万 QPS 未出现超卖。',
            '补齐 15 个核心接口的 SLO 监控与告警（Prometheus + Grafana），故障平均发现时间从 25 分钟降到 3 分钟。',
          ],
        },
      ],
      tags: [],
      text: '',
    },
    {
      key: 'project',
      label: '项目经历',
      kind: 'entries',
      fields: [],
      entries: [
        {
          id: 'sample-entry-project-1',
          title: '订单履约平台',
          subtitle: '核心开发 · 仓储 / 物流 / 客服',
          period: '2022.05 - 2023.01',
          bullets: [
            '用状态机统一 11 个履约状态，打通仓储、物流、客服三方接口，订单异常率从 1.3% 降到 0.4%。',
            '为跨境订单补上多币种与时区处理，结算金额按交易日汇率锁定，上线后汇损争议工单减少 70%。',
            '把超时补偿从定时全量扫描改成按状态延迟队列触发，补偿任务量下降 85%，大促期间没有再出现积压。',
          ],
        },
      ],
      tags: [],
      text: '',
    },
    {
      key: 'skills',
      label: '专业技能',
      kind: 'tags',
      fields: [],
      entries: [],
      tags: [
        'Go',
        'Java',
        'MySQL',
        'Redis',
        'Kafka',
        'Kubernetes',
        'gRPC',
        '分布式事务',
        '性能调优',
        'Prometheus',
      ],
      text: '',
    },
    {
      key: 'education',
      label: '教育经历',
      kind: 'entries',
      fields: [],
      entries: [
        {
          id: 'sample-entry-education-1',
          title: '南京理工大学',
          subtitle: '计算机科学与技术 · 本科',
          period: '2014.09 - 2018.06',
          bullets: [
            '主修数据结构、操作系统、数据库原理；毕业设计为基于 Raft 的分布式键值存储。',
            'GPA 3.7/4.0，两次获校级一等奖学金；ACM 校赛二等奖。',
          ],
        },
      ],
      tags: [],
      text: '',
    },
  ],
}
