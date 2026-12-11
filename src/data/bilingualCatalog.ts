/**
 * 双语数据映射字典（用于预设组合、8 维宏观因子、关系边及免责声明的英文映射）
 * 股票名称、市场、行业与阵营统一从 config/market_universe.json 读取，避免重复维护。
 */

import type { Lang } from '@/i18n';

export const PRESET_I18N: Record<
  string,
  { name: { zh: string; en: string }; tag: { zh: string; en: string }; description: { zh: string; en: string } }
> = {
  ai_cross_market_trap: {
    name: { zh: '跨市场 AI 伪分散组', en: 'Cross-Market AI Trap' },
    tag: { zh: '高危示例', en: 'High Risk' },
    description: {
      zh: '横跨美/A/日三国、表面覆盖芯片/电力/工业三个行业，但底层都在押注同一件事：AI 算力资本开支。',
      en: 'Spans US, China A, and Japan across Chips, Utilities, and Industrials — yet all 5 names bet on the exact same driver: AI compute capex.',
    },
  },
  us_jp_fx_resonance: {
    name: { zh: '美日隐形汇率共振组', en: 'US–Japan FX Resonance' },
    tag: { zh: '汇率陷阱', en: 'FX Trap' },
    description: {
      zh: '美股科技 + 日股出口制造看似跨国分散，实则全在押注“强美元/弱日元”，一旦日元升值容易同步承压。',
      en: 'US tech plus Japanese exporters look geographically diversified, but all implicitly bet on a strong USD / weak JPY.',
    },
  },
  balanced_hedged_demo: {
    name: { zh: '攻守兼备真分散组', en: 'Truly Hedged All-Weather' },
    tag: { zh: '对冲示范', en: 'Well Hedged' },
    description: {
      zh: '结合 AI 成长、日本加息受益银行、低周期医药以及黄金/长债，具备真正的跨因子对冲。',
      en: 'Pairs AI growth with Japanese rate-hike banks, low-cycle healthcare, gold, and long Treasuries for genuine cross-factor hedging.',
    },
  },
};

export const FACTOR_I18N: Record<
  string,
  { name: { zh: string; en: string }; shock_label: { zh: string; en: string }; description: { zh: string; en: string } }
> = {
  ai_capex: {
    name: { zh: 'AI资本开支↑', en: 'AI Capex ↑' },
    shock_label: { zh: 'AI 资本开支大跌（逆向测试）', en: 'AI Capex Slump (Reverse)' },
    description: {
      zh: '全球科技巨头扩建或削减 AI 算力与数据中心投资',
      en: 'Global tech giants expanding or cutting AI compute & data center investments',
    },
  },
  us_consumption: {
    name: { zh: '美国消费↑', en: 'US Consumption ↑' },
    shock_label: { zh: '美国消费走强', en: 'US Consumer Strength' },
    description: {
      zh: '美国居民消费与广告支出景气度',
      en: 'Strength in US household spending and digital ad budgets',
    },
  },
  cn_demand: {
    name: { zh: '中国内需/政策↑', en: 'China Demand / Policy ↑' },
    shock_label: { zh: '中国内需复苏与政策发力', en: 'China Demand & Policy Stimulus' },
    description: {
      zh: '中国消费复苏、新能源及稳增长政策发力',
      en: 'Chinese consumer recovery, clean-tech demand, and growth stimulus',
    },
  },
  us_rates: {
    name: { zh: '美债利率↑', en: 'US Treasury Yields ↑' },
    shock_label: { zh: '美债利率飙升 / 维持高利率', en: 'Treasury Yields Spike / Higher for Longer' },
    description: {
      zh: '全球无风险利率及美日利差上行',
      en: 'Rising global risk-free yields and wider US–Japan rate spreads',
    },
  },
  usd_strength: {
    name: { zh: '美元走强/日元贬值↑', en: 'USD Strong / JPY Weak ↑' },
    shock_label: { zh: '日元暴力升值 / 美元走弱（逆向测试）', en: 'Sharp JPY Rally / Weak USD (Reverse)' },
    description: {
      zh: '汇率变动对美元资产及日股出口企业的隐形共振',
      en: 'Hidden FX resonance across USD assets and Japanese exporters',
    },
  },
  oil_price: {
    name: { zh: '油价↑', en: 'Crude Oil ↑' },
    shock_label: { zh: '国际油价暴涨 40%', en: 'Crude Oil Surges 40%' },
    description: {
      zh: '原油价格大幅上涨对油气、新能源及消费成本的冲击',
      en: 'Impact of surging crude prices on energy producers, EVs, and consumer costs',
    },
  },
  recession: {
    name: { zh: '全球经济衰退', en: 'Global Recession' },
    shock_label: { zh: '全球经济陷入衰退', en: 'Global Economic Recession' },
    description: {
      zh: '全球需求全面萎缩、避险资产走强',
      en: 'Broad global demand contraction and flight-to-safety rally',
    },
  },
  geopolitics: {
    name: { zh: '地缘冲突↑', en: 'Geopolitical Risk ↑' },
    shock_label: { zh: '地缘冲突与出口管制升级', en: 'Geopolitics & Export Controls Escalate' },
    description: {
      zh: '地区冲突升级或芯片/贸易管制收紧',
      en: 'Escalating regional tensions or tighter chip & trade restrictions',
    },
  },
};

export const EDGE_I18N: Record<
  string,
  { relation_type: { zh: string; en: string }; explanation: { zh: string; en: string } }
> = {
  'NVDA|VST': {
    relation_type: { zh: '隐形互补', en: 'Hidden Complement' },
    explanation: {
      zh: '表面跨科技与公用事业，实则AI数据中心暴增的耗电量直接拉动电力需求，同赌AI资本开支。',
      en: 'Spans Tech and Utilities on paper, yet surging AI data-center power demand ties Vistra directly to AI capex.',
    },
  },
  'NVDA|VRT': {
    relation_type: { zh: '隐形互补', en: 'Hidden Complement' },
    explanation: {
      zh: '表面一个是芯片、一个是工业设备，但液冷和电源是AI机柜的刚需配套，一荣俱荣。',
      en: 'One makes GPUs and the other industrial gear, but liquid cooling and power racks scale one-for-one with AI servers.',
    },
  },
  'NVDA|300308.SZ': {
    relation_type: { zh: '跨市场强互补', en: 'Cross-Market Complement' },
    explanation: {
      zh: '横跨美股和A股，但中际旭创的高速光模块核心大客户就是北美AI算力链，属于典型的跨国伪分散。',
      en: 'Spans US and China A-shares, yet Zhongji Innolight supplies high-speed optical transceivers straight into North American AI clusters.',
    },
  },
  'NVDA|6857.T': {
    relation_type: { zh: '跨市场强互补', en: 'Cross-Market Complement' },
    explanation: {
      zh: '日股爱德万在AI GPU测试机领域近乎垄断，买美股芯片+日股测试设备等于双倍押注同一条产线。',
      en: 'Advantest holds near-monopoly share in AI GPU testers — owning both doubles down on the exact same chip pipeline.',
    },
  },
  'TSM|8035.T': {
    relation_type: { zh: '跨市场强互补', en: 'Cross-Market Complement' },
    explanation: {
      zh: '台积电先进制程扩产直接拉动日本光刻/刻蚀设备订单，跨市场但共享同一半导体资本周期。',
      en: 'TSMC leading-edge fab expansion directly drives Tokyo Electron lithography & etch tool orders.',
    },
  },
  'ANT|AMZN': {
    relation_type: { zh: '强互补', en: 'Strong Complement' },
    explanation: {
      zh: 'Anthropic背负巨额云算力采购协议，与AWS等云巨头在AI算力扩张上深度绑定。',
      en: 'Anthropic carries massive multi-year cloud compute commitments, tightly linking its scale-up to AWS.',
    },
  },
  'ANT|GOOGL': {
    relation_type: { zh: '竞争与互补并存', en: 'Co-opetition' },
    explanation: {
      zh: '应用层Claude与Gemini互为替代竞品，但底层Anthropic又重度依赖谷歌云算力，关系高度耦合。',
      en: 'Claude and Gemini compete at the model layer while Anthropic relies heavily on Google Cloud TPU infrastructure.',
    },
  },
  'SPCX|LMT': {
    relation_type: { zh: '商业替代', en: 'Commercial Substitute' },
    explanation: {
      zh: '在航天发射与政府太空预算上，SpaceX的可回收火箭对传统军工航天巨头形成降维替代。',
      en: 'Reusable rockets let SpaceX displace legacy defense contractors for commercial and government launch budgets.',
    },
  },
  'TSLA|002594.SZ': {
    relation_type: { zh: '跨市场商业替代', en: 'Cross-Market Rivals' },
    explanation: {
      zh: '全球电动车双雄，在终端销量与价格战上互为直接替代品；但同时受全球宏观衰退拖累。',
      en: 'Global EV leaders competing head-to-head on volume and pricing, while sharing macro sensitivity.',
    },
  },
  '002594.SZ|7203.T': {
    relation_type: { zh: '跨市场商业替代', en: 'Cross-Market Rivals' },
    explanation: {
      zh: '中国新能源车出海与日本燃油/混动车龙头争夺东南亚、欧洲等全球份额，长期存在技术路线替代。',
      en: 'BYD overseas EV expansion competes directly against Toyota hybrids across Southeast Asia and Europe.',
    },
  },
  '002594.SZ|300750.SZ': {
    relation_type: { zh: '产业链竞争/同周期', en: 'Supply-Chain Co-opetition' },
    explanation: {
      zh: '比亚迪自产电池，与宁德时代在电池外供上竞争，但两者都高度绑定中国新能源车内需，同涨同跌。',
      en: 'BYD makes its own batteries and competes with CATL, yet both move together with China EV demand.',
    },
  },
  'LLY|KO': {
    relation_type: { zh: '跨界商业替代', en: 'Cross-Sector Substitute' },
    explanation: {
      zh: 'GLP-1减肥药普及抑制食欲，市场将其视为对高糖饮料与零食消费的长期结构性替代。',
      en: 'GLP-1 adoption suppresses appetite, creating a structural headwind for sugary beverages and snacks.',
    },
  },
  'TSLA|XOM': {
    relation_type: { zh: '能源替代', en: 'Energy Transition Hedge' },
    explanation: {
      zh: '油价暴涨时传统油气巨头直接受益，同时高油价会加速消费者转向电动车，形成天然对冲。',
      en: 'Oil spikes lift Exxon Mobil directly while accelerating consumer adoption of EVs.',
    },
  },
  '7203.T|NVDA': {
    relation_type: { zh: '隐形汇率共振', en: 'Hidden FX Resonance' },
    explanation: {
      zh: '行业毫无交集，但丰田极度依赖日元贬值，美股本身是美元资产；一旦日元暴力升值，两者可能同时承压。',
      en: 'Unrelated industries, yet Toyota relies heavily on a weak yen while US tech is USD-denominated — a sharp yen rally pressures both.',
    },
  },
  '8306.T|TLT': {
    relation_type: { zh: '宏观对冲', en: 'Macro Hedge' },
    explanation: {
      zh: '利率上升利好银行净息差、重创长期国债价格，两者在利率周期上呈现极强的反向对冲效果。',
      en: 'Rising yields expand bank net interest margins while hurting long-duration Treasuries — a classic rate hedge.',
    },
  },
  '8306.T|ANT': {
    relation_type: { zh: '宏观对冲', en: 'Macro Hedge' },
    explanation: {
      zh: '高利率利好日本大银行盈利，但会严重压制尚未盈利的高估值长久期AI科技股估值。',
      en: 'Higher rates boost Japanese bank earnings while compressing valuations of long-duration, cash-burning AI stocks.',
    },
  },
  '8058.T|FCX': {
    relation_type: { zh: '跨市场强互补', en: 'Cross-Market Complement' },
    explanation: {
      zh: '日本综合商社手握大量海外油气与金属矿山，表面买的是日股工业，底层和美股铜矿同押全球大宗商品周期。',
      en: 'Japanese trading houses hold vast upstream metal & energy stakes, sharing the same global commodity cycle as Freeport.',
    },
  },
  '0883.HK|XOM': {
    relation_type: { zh: '跨市场镜像互补', en: 'Cross-Market Mirror' },
    explanation: {
      zh: '横跨港股和美股，但本质都是高纯度上游油气开采商，同押国际油价走势。',
      en: 'Listed in Hong Kong and New York, yet both are pure-play upstream oil producers driven by crude prices.',
    },
  },
  '601899.SH|FCX': {
    relation_type: { zh: '跨市场镜像互补', en: 'Cross-Market Mirror' },
    explanation: {
      zh: '分别是A股和美股的铜金矿业龙头，底层均由全球铜价与金价驱动，买在一起并未实现行业分散。',
      en: 'Leading copper & gold miners in China A and the US — both driven by global copper and gold prices.',
    },
  },
  '688981.SH|TSM': {
    relation_type: { zh: '地缘替代', en: 'Geopolitical Substitute' },
    explanation: {
      zh: '当半导体出口管制或地缘紧张升级时，台积电受压制，而A股国产替代逻辑反而可能强化。',
      en: 'Tighter chip export controls pressure TSMC while reinforcing domestic substitution demand for SMIC.',
    },
  },
  '0700.HK|9988.HK': {
    relation_type: { zh: '强互补(同周期)', en: 'Same-Cycle Peers' },
    explanation: {
      zh: '虽然部分业务竞争，但两者共同受中国内需消费、互联网监管与外资流动性支配，危机时高度同跌。',
      en: 'Despite business rivalry, both move in lockstep on Chinese consumer demand, regulation, and foreign capital flows.',
    },
  },
  '9983.T|600519.SH': {
    relation_type: { zh: '跨市场隐形互补', en: 'Hidden Cross-Market Link' },
    explanation: {
      zh: '优衣库大中华区利润占比高，买日股零售+A股白酒，实际上都在隐性押注中国居民消费复苏。',
      en: 'Uniqlo derives substantial profits from Greater China, tying both Japanese retail and Chinese liquor to domestic consumption.',
    },
  },
  'LMT|TSM': {
    relation_type: { zh: '宏观对冲', en: 'Geopolitical Hedge' },
    explanation: {
      zh: '地缘冲突升级时军工订单预期大增，而高度依赖东亚供应链的芯片制造承压，具备强地缘对冲属性。',
      en: 'Geopolitical flare-ups lift defense budgets while pressuring East Asian semiconductor supply chains.',
    },
  },
  'GLD|NVDA': {
    relation_type: { zh: '宏观对冲', en: 'Macro Hedge' },
    explanation: {
      zh: '当发生经济滞胀、地缘危机或美元信用动摇时，黄金的避险属性可有效缓冲高估值科技股回撤。',
      en: 'Gold provides safe-haven ballast against stagflation or geopolitical shocks that trigger high-multiple tech drawdowns.',
    },
  },
};

export const DISCLAIMER_TEXT: Record<Lang, string> = {
  zh: '本工具仅用于跨市场投资组合关联分析与教育演示，不构成任何证券买卖或投资建议。',
  en: 'This tool is for cross-market portfolio correlation analysis and educational demonstration only, and does not constitute investment advice.',
};

export function getEdgeI18n(source: string, target: string, lang: Lang) {
  const key = `${source}|${target}`;
  const rev = `${target}|${source}`;
  const entry = EDGE_I18N[key] ?? EDGE_I18N[rev];
  if (!entry) return null;
  return {
    relation_type: entry.relation_type[lang],
    explanation: entry.explanation[lang],
  };
}
