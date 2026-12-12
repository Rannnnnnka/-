/**
 * 双语数据映射字典（用于预设组合、8 维宏观驱动因子及免责声明的双语映射）
 * 所有文案保持客观中立，移除未经校准的“真分散 / 天然抗跌 / 对冲解药”承诺。
 */

import type { Lang } from '@/i18n/core';

export const PRESET_I18N: Record<
  string,
  { name: { zh: string; en: string }; tag: { zh: string; en: string }; description: { zh: string; en: string } }
> = {
  ai_cross_market_trap: {
    name: { zh: '跨市场 AI 产业链示例', en: 'Cross-Market AI Chain Sample' },
    tag: { zh: '共同需求示例', en: 'Shared Demand' },
    description: {
      zh: '横跨美/A/日三个市场，表面分布于芯片、光模块、测试设备、供电散热与电力五个环节，用于检验云厂商数据中心扩建放缓或转向自研芯片时的传导差异。',
      en: 'Spans US, China A, and Japan across chips, optics, test gear, thermal/power equipment, and generation — illustrating how shared cloud capex transmits across sectors.',
    },
  },
  us_jp_fx_resonance: {
    name: { zh: '美日科技与出口制造示例', en: 'US–Japan Tech & Exporters Sample' },
    tag: { zh: '跨币种示例', en: 'FX & Cycle' },
    description: {
      zh: '包含美股科技与日股汽车、商社、半导体设备，用于区分本位币汇率换算损益与企业经营对汇率的敏感方向。',
      en: 'Combines US tech with Japanese automakers, trading houses, and chip equipment to separate base-currency FX translation from operating FX sensitivity.',
    },
  },
  balanced_hedged_demo: {
    name: { zh: '多驱动跨资产对照示例', en: 'Multi-Driver Cross-Asset Sample' },
    tag: { zh: '多资产对照', en: 'Multi-Asset' },
    description: {
      zh: '涵盖 AI 算力、日本商业银行、低周期医药以及黄金与长债 ETF，用于观察不同冲击情景下的风险分化、底层穿透与潜在缓冲条件。',
      en: 'Combines AI compute, Japanese banking, low-cycle healthcare, physical gold ETF, and long Treasury ETF to inspect scenario divergence and ETF look-through.',
    },
  },
};

export const FACTOR_I18N: Record<
  string,
  { name: { zh: string; en: string }; shock_label: { zh: string; en: string }; description: { zh: string; en: string } }
> = {
  ai_capex: {
    name: { zh: 'AI 资本开支敏感度', en: 'AI Capex Sensitivity' },
    shock_label: { zh: '云厂商削减 AI 扩建预算', en: 'AI Data Center Capex Slowdown' },
    description: {
      zh: '核心业务订单、机柜设备交付或远期电力扩容对云厂商 AI 资本开支的通常敏感方向',
      en: 'Normal directional sensitivity of orders, infrastructure delivery, or power demand to hyperscale AI capex',
    },
  },
  us_consumption: {
    name: { zh: '美国消费与广告景气', en: 'US Consumer & Ad Spend' },
    shock_label: { zh: '美国居民消费与广告走弱', en: 'US Consumer & Ad Pullback' },
    description: {
      zh: '收入端对北美居民零售支出及企业数字广告预算的通常敏感方向',
      en: 'Normal revenue sensitivity to North American household spending and digital advertising budgets',
    },
  },
  cn_demand: {
    name: { zh: '大中华区内需景气', en: 'Greater China Domestic Demand' },
    shock_label: { zh: '大中华区内需与消费放缓', en: 'China Domestic Demand Slowdown' },
    description: {
      zh: '收入端对中国居民消费、新能源车销量及本土企业支出的通常敏感方向',
      en: 'Normal revenue sensitivity to Chinese household consumption, EV demand, and domestic enterprise activity',
    },
  },
  us_rates: {
    name: { zh: '无风险利率上行敏感度', en: 'Interest Rate Rise Sensitivity' },
    shock_label: { zh: '长端利率上行 / 维持高位', en: 'Long-End Yields Spike / Higher for Longer' },
    description: {
      zh: '净息差收益、债券久期价格或长久期成长股估值折现对利率上行的通常反应方向',
      en: 'Normal sensitivity of bank net interest margins, bond duration, or growth equity discount rates to rising yields',
    },
  },
  usd_strength: {
    name: { zh: '强美元/弱日元经营敏感度', en: 'Strong USD / Weak JPY Operating Tilt' },
    shock_label: { zh: '日元急升 / 美元走弱冲击', en: 'Sharp JPY Appreciation / USD Weakening' },
    description: {
      zh: '企业海外收入折算或出口价格竞争力对“美元走强、日元偏弱”环境的经营敏感方向（与持仓本位币换算分开统计）',
      en: 'Corporate operating revenue/margin sensitivity to a strong USD / weak JPY environment (tracked separately from investor base-currency translation)',
    },
  },
  oil_price: {
    name: { zh: '国际油价上行敏感度', en: 'Crude Oil Price Rise Sensitivity' },
    shock_label: { zh: '国际原油价格大幅上涨', en: 'Global Crude Oil Price Spike' },
    description: {
      zh: '上游油气开采利润、原材料运输成本或替代能源需求对油价上涨的通常反应方向',
      en: 'Normal sensitivity of upstream oil realizations, transport/input costs, or alternative energy demand to higher crude prices',
    },
  },
  recession: {
    name: { zh: '宏观衰退环境敏感度', en: 'Global Macro Recession Sensitivity' },
    shock_label: { zh: '全球宏观总需求衰退', en: 'Global Macro Demand Recession' },
    description: {
      zh: '当全球总需求收缩与避险情绪升温时，企业订单周期或避险资产的通常反应方向',
      en: 'Normal directional response when broad global aggregate demand contracts and flight-to-safety flows rise',
    },
  },
  geopolitics: {
    name: { zh: '地缘摩擦与管制敏感度', en: 'Geopolitics & Export Control Sensitivity' },
    shock_label: { zh: '地缘摩擦与供应链出口管制升级', en: 'Geopolitical Friction & Export Controls Escalate' },
    description: {
      zh: '跨境半导体供应链限制、关税壁垒或国防采购预算变化下的通常敏感方向',
      en: 'Normal directional response to tighter cross-border tech export controls, tariffs, or defense budget shifts',
    },
  },
};

export const DISCLAIMER_TEXT: Record<Lang, string> = {
  zh: '本工具用于展示投资组合的资金集中度、业务传导假设与历史行情检验，所有情景等级不代表预计涨跌幅，亦不构成任何证券投资建议。',
  en: 'This tool illustrates portfolio concentration, business transmission hypotheses, and historical price checks. Scenario classifications are not return forecasts and do not constitute investment advice.',
};
