/**
 * Builds and validates `config/economic_knowledge.json` from audited disclosures,
 * migrating legacy `src/data/portfolio_data_v3.json` while enforcing strict schema invariants:
 * - Every segment has an explicit accounting basis (`revenue` vs `profit`), period, currency,
 *   and evidence status (`disclosed_fact` | `analyst_inference` | `demo_assumption` | `pending_verification`).
 * - Profit-basis segments (`XOM`, `8058.T`, `601899.SH`) are flagged so they never mix into revenue sums.
 * - Unverified demand shares remain `null` (unknown) — never auto-filled to 0 or 1.
 * - Multiple typed relationships can co-exist between any pair of companies (legacy `mixed` split into concrete relations).
 * - Validates zero orphan tickers, zero duplicate IDs, and segment share bounds.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const PORTFOLIO_V3_PATH = path.join(ROOT_DIR, 'src', 'data', 'portfolio_data_v3.json');
const UNIVERSE_PATH = path.join(ROOT_DIR, 'config', 'market_universe.json');
const OUTPUT_PATH = path.join(ROOT_DIR, 'config', 'economic_knowledge.json');

interface BiText {
  zh: string;
  en: string;
}

type EvidenceType = 'disclosed_fact' | 'analyst_inference' | 'demo_assumption' | 'pending_verification';
type AccountingBasis = 'revenue' | 'profit';
type FirstChannel = 'orders' | 'revenue' | 'cost' | 'valuation';

interface DemandAttribution {
  demand_id: string;
  /** Verifiable share [0..1] within this segment; null if exact sub-share is unverified */
  attributable_share: number | null;
  evidence_type: EvidenceType;
  note: BiText;
}

interface AuditedSegment {
  id: string;
  name: BiText;
  share: number;
  accounting_basis: AccountingBasis;
  period: string;
  currency: string;
  driver_label: BiText;
  evidence_type: EvidenceType;
  first_channel: FirstChannel;
  source_note: BiText;
  source_url: string | null;
  demand_attributions: DemandAttribution[];
}

interface EconomicRelation {
  id: string;
  type:
    | 'substitutes'
    | 'complements'
    | 'supply_chain'
    | 'shared_demand'
    | 'shared_cost'
    | 'macro_exposure';
  subtype?: 'bundled_co_purchase' | 'cross_price_elasticity' | 'long_term_ppa' | 'foundry_equipment';
  source: string;
  target: string;
  directed: boolean;
  businesses: BiText;
  driver_id: string;
  region: BiText;
  horizon: BiText;
  conditions: BiText;
  invalidation: BiText;
  first_channel: FirstChannel;
  evidence_type: EvidenceType;
  evidence_strength: 'high' | 'medium' | 'low';
  economic_magnitude: 'high' | 'medium' | 'low';
  source_url: string | null;
  report_period: string;
  updated_at: string;
  summary: BiText;
  counterexample: BiText;
}

interface ScenarioPathOverride {
  ticker: string;
  direction: 'pressured' | 'benefited' | 'limited' | 'unknown';
  magnitude: 'high' | 'medium' | 'low';
  first_channel: FirstChannel;
  lag: BiText;
  evidence_type: EvidenceType;
  rationale: BiText;
  opposing_rationale?: BiText;
}

interface ScenarioDefinition {
  id: string;
  category: 'industry_mechanism' | 'macro_shock';
  name: BiText;
  short_name: BiText;
  ceteris_paribus: BiText;
  shock_direction: BiText;
  horizon: BiText;
  primary_channels: BiText;
  description: BiText;
  /** Target demand ID used for verifiable revenue-exposure rollup (if applicable) */
  target_demand_id: string | null;
  /** Explicit per-ticker economic path evaluations */
  overrides: ScenarioPathOverride[];
  /** Fallback mapping from legacy 8 macro factor key (normal polarity * shockMultiplier) */
  legacy_factor_fallback?: {
    factor_id: string;
    /** +1 means positive factor score benefits under shock; -1 means positive factor score is pressured under shock */
    shock_Sign: 1 | -1;
    /** Tickers where factor==0 has affirmative evidence of limited impact (all other 0s become unknown!) */
    affirmative_limited_tickers: string[];
  };
}

const rawV3 = JSON.parse(fs.readFileSync(PORTFOLIO_V3_PATH, 'utf8'));
const rawUniverse = JSON.parse(fs.readFileSync(UNIVERSE_PATH, 'utf8'));

function inferReportingCurrency(ticker: string): string {
  if (ticker.endsWith('.T')) return 'JPY';
  if (ticker.endsWith('.HK')) return ticker === '0005.HK' ? 'USD' : 'CNY';
  if (ticker.endsWith('.SZ') || ticker.endsWith('.SH') || ticker.endsWith('.SS')) return 'CNY';
  return 'USD';
}

// Flagship verified segment overrides for AI data center chain & key benchmark holdings
const VERIFIED_SEGMENT_OVERRIDES: Record<string, AuditedSegment[]> = {
  NVDA: [
    {
      id: 'NVDA__seg_0',
      name: { zh: '数据中心（加速计算 GPU / 网络）', en: 'Data Center (Compute GPUs & Networking)' },
      share: 0.9,
      accounting_basis: 'revenue',
      period: 'FY2026 (ended Jan 2026)',
      currency: 'USD',
      driver_label: { zh: '云厂商与企业 AI 资本开支', en: 'Hyperscale & Enterprise AI Capex' },
      evidence_type: 'disclosed_fact',
      first_channel: 'orders',
      source_note: {
        zh: 'FY2026 10-K 披露数据中心营收 1,937 亿美元 / 总营收 2,159 亿美元（约 89.7%）；大型云服务商贡献数据中心收入约一半。',
        en: 'FY2026 10-K: Data Center revenue $193.7B of $215.9B total (~89.7%); large cloud service providers represent roughly half of Data Center revenue.',
      },
      source_url: 'https://investor.nvidia.com/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: 1.0,
          evidence_type: 'disclosed_fact',
          note: {
            zh: '数据中心分部整体直接服务于数据中心计算与网络建设；其中云巨头与自研芯片替代比例需分情景讨论。',
            en: 'Entire Data Center segment directly serves data center compute & networking buildouts.',
          },
        },
      ],
    },
    {
      id: 'NVDA__seg_1',
      name: { zh: '游戏显卡与 PC', en: 'Gaming' },
      share: 0.07,
      accounting_basis: 'revenue',
      period: 'FY2026 (ended Jan 2026)',
      currency: 'USD',
      driver_label: { zh: '全球个人消费电子', en: 'Global Consumer PC/Gaming' },
      evidence_type: 'disclosed_fact',
      first_channel: 'revenue',
      source_note: {
        zh: 'FY2026 10-K 披露游戏营收约 160 亿美元（约 7.4%）。',
        en: 'FY2026 10-K Gaming revenue ~$16.0B (~7.4%).',
      },
      source_url: 'https://investor.nvidia.com/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: 0,
          evidence_type: 'disclosed_fact',
          note: { zh: '面向终端消费者显卡，不计入云数据中心资本开支。', en: 'Consumer GPU demand, independent of cloud data center capex.' },
        },
      ],
    },
    {
      id: 'NVDA__seg_2',
      name: { zh: '专业可视化 / 汽车及其他', en: 'Professional Visualization, Auto & Other' },
      share: 0.03,
      accounting_basis: 'revenue',
      period: 'FY2026 (ended Jan 2026)',
      currency: 'USD',
      driver_label: { zh: '工业设计与智能驾驶', en: 'Enterprise Design & Automotive' },
      evidence_type: 'disclosed_fact',
      first_channel: 'orders',
      source_note: {
        zh: 'FY2026 10-K 披露合计约占 2.9%。',
        en: 'FY2026 10-K combined ~2.9% of total revenue.',
      },
      source_url: 'https://investor.nvidia.com/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: 0,
          evidence_type: 'disclosed_fact',
          note: { zh: '非云数据中心扩建直接敞口。', en: 'Not direct cloud data-center expansion capex.' },
        },
      ],
    },
  ],
  VRT: [
    {
      id: 'VRT__seg_0',
      name: { zh: '关键基础设施产品（电源 / 热管理液冷 / 机柜）', en: 'Critical Infrastructure Products (Power & Thermal)' },
      share: 0.8,
      accounting_basis: 'revenue',
      period: 'FY2025 10-K',
      currency: 'USD',
      driver_label: { zh: '数据中心机柜功率密度与新建交付', en: 'Data Center Rack Buildout & Thermal Density' },
      evidence_type: 'disclosed_fact',
      first_channel: 'orders',
      source_note: {
        zh: 'Form 10-K 产品收入约占 80%；公司披露终端市场中数据中心整体约占总营收 85%（其余为通信网络约 10%、工商业约 5%）。',
        en: 'Form 10-K: Products represent ~80% of revenue; Vertiv discloses ~85% of total company revenue comes from the Data Center end-market.',
      },
      source_url: 'https://investors.vertiv.com/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: 0.85,
          evidence_type: 'disclosed_fact',
          note: {
            zh: '按公司披露的数据中心终端市场占比（约 85%）估算，包含云/超大规模与托管机房；传统机房与 AI 机柜细分占比未单独拆分。',
            en: 'Based on disclosed ~85% Data Center end-market share across hyperscale, colocation, and enterprise.',
          },
        },
      ],
    },
    {
      id: 'VRT__seg_1',
      name: { zh: '全生命周期服务与备件', en: 'Services & Spares' },
      share: 0.2,
      accounting_basis: 'revenue',
      period: 'FY2025 10-K',
      currency: 'USD',
      driver_label: { zh: '存量机房维保与安装交付', en: 'Installed Base Maintenance & Commissioning' },
      evidence_type: 'disclosed_fact',
      first_channel: 'revenue',
      source_note: {
        zh: 'Form 10-K 服务及备件约占 20%，受存量合同支撑，对短期新订单波动有滞后缓冲。',
        en: 'Form 10-K: Services & Spares ~20% of revenue; recurring maintenance lags new equipment orders.',
      },
      source_url: 'https://investors.vertiv.com/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: 0.85,
          evidence_type: 'analyst_inference',
          note: {
            zh: '沿用全公司数据中心终端占比 85% 近似；其中存量维保在扩建放缓初期仍具韧性。',
            en: 'Approximated using company-wide 85% Data Center end-market mix; recurring maintenance is less volatile than new builds.',
          },
        },
      ],
    },
  ],
  VST: [
    {
      id: 'VST__seg_0',
      name: { zh: '发电与综合零售电力（ERCOT / PJM 等）', en: 'Power Generation & Retail Electricity (ERCOT / PJM)' },
      share: 1.0,
      accounting_basis: 'revenue',
      period: 'FY2025 10-K & 2026-01 PPA',
      currency: 'USD',
      driver_label: { zh: '区域批发基准电价、套保比例与长期购电协议', en: 'Regional Wholesale Power Prices, Hedging & Nuclear PPAs' },
      evidence_type: 'disclosed_fact',
      first_channel: 'valuation',
      source_note: {
        zh: '主营发电与零售供电。2026-01-09 宣布与 Meta 签署 PJM 核电 20 年购电协议（2,176 MW 存量核电 + 433 MW 扩容 = 2,609 MW），但当前财年来自 AI 数据中心客户的精确营收占比未单独披露。',
        en: 'Generation & retail power. Announced 20-year >2,600 MW PJM nuclear PPA with Meta on 2026-01-09 (2,176 MW operating + 433 MW uprates), while current-year AI revenue share is undisclosed.',
      },
      source_url:
        'https://investor.vistracorp.com/2026-01-09-Vistra-and-Meta-Announce-Agreements-to-Support-Nuclear-Plants-in-PJM-and-Add-New-Nuclear-Generation-to-the-Grid',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: null,
          evidence_type: 'pending_verification',
          note: {
            zh: '资料缺口：不能将全部发电收入算作 AI 敞口。存量电网零售、已锁价套保电量与新增数据中心 PPA 需区分，故可核实当期 AI 营收占比保留为未知。',
            en: 'Data gap: Total utility revenue cannot be equated to AI revenue. Current direct AI revenue share is undisclosed and kept as unknown.',
          },
        },
      ],
    },
  ],
  '300308.SZ': [
    {
      id: '300308.SZ__seg_0',
      name: { zh: '光通信收发模块（800G / 1.6T / 400G 等）', en: 'Optical Communication Transceivers (800G / 1.6T / 400G)' },
      share: 0.98,
      accounting_basis: 'revenue',
      period: '2025 Annual Report',
      currency: 'CNY',
      driver_label: { zh: '海外云厂商 AI 集群光互连资本开支', en: 'Hyperscale Cloud & AI Optical Interconnect Capex' },
      evidence_type: 'disclosed_fact',
      first_channel: 'orders',
      source_note: {
        zh: '2025 年报披露光通信收发模块营收 374.57 亿元 / 总营收 382.40 亿元（占比 97.95%，2026H1 约 98.99%）；其中 AI 算力与传统电信/数通的精确切分比例未在分部表单独列示。',
        en: '2025 Annual Report: Optical transceivers RMB 37.46B of RMB 38.24B total (97.95%; ~98.99% in 2026H1). Exact AI vs non-AI sub-split is not separately tabulated.',
      },
      source_url: 'http://www.innolight.com/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: null,
          evidence_type: 'analyst_inference',
          note: {
            zh: '光模块占总营收 98% 已核实，海外云客户为主力增量，但 AI 专用光模块与传统数通模块的精确百分比未经审计拆分，保留为资料缺口。',
            en: '98% transceiver share is audited, largely driven by overseas cloud giants, but exact AI-only percentage is unsplit in filings and kept as unknown.',
          },
        },
      ],
    },
    {
      id: '300308.SZ__seg_1',
      name: { zh: '汽车光电子及其他组件', en: 'Automotive Optoelectronics & Other' },
      share: 0.02,
      accounting_basis: 'revenue',
      period: '2025 Annual Report',
      currency: 'CNY',
      driver_label: { zh: '智能汽车激光雷达与车载光通信', en: 'Automotive LiDAR & Optical Components' },
      evidence_type: 'disclosed_fact',
      first_channel: 'revenue',
      source_note: {
        zh: '2025 年报其余业务合计约占 2.05%。',
        en: '2025 Annual Report remaining businesses ~2.05%.',
      },
      source_url: 'http://www.innolight.com/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: 0,
          evidence_type: 'disclosed_fact',
          note: { zh: '车载及其他业务，非数据中心资本开支。', en: 'Automotive/other, not data center capex.' },
        },
      ],
    },
  ],
  '6857.T': [
    {
      id: '6857.T__seg_0',
      name: { zh: '半导体与元器件测试系统（SoC / HBM 存储测试机）', en: 'Semiconductor & Component Test Systems (SoC & Memory)' },
      share: 0.77,
      accounting_basis: 'revenue',
      period: 'FY2025 (ended Mar 2026)',
      currency: 'JPY',
      driver_label: { zh: 'AI GPU / 定制 ASIC / HBM 测试产能扩张', en: 'AI Accelerator, Custom ASIC & HBM Test Capacity' },
      evidence_type: 'disclosed_fact',
      first_channel: 'orders',
      source_note: {
        zh: '财报披露测试系统营收 5,981 亿 / 总营收 7,797 亿日元（76.7%），海外收入占 99.4%；高性能计算与 HBM 为核心驱动，但纯 AI 芯片占比未单独审计披露。',
        en: 'Filings: Test Systems JPY 598.1B of JPY 779.7B (76.7%), 99.4% overseas; driven by HPC/AI SoC and HBM testers, though pure-AI share is undisclosed.',
      },
      source_url: 'https://www.advantest.com/investors/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: null,
          evidence_type: 'analyst_inference',
          note: {
            zh: '测试系统占比 77% 已核实，但其中 AI 数据中心芯片与手机/车规芯片测试机的精确营收占比未拆分，保留为未知。',
            en: '77% test-system share is disclosed, while exact AI vs mobile/auto tester sub-share is undisclosed.',
          },
        },
      ],
    },
    {
      id: '6857.T__seg_1',
      name: { zh: '机电一体化系统与服务支持', en: 'Mechatronics, Services & Support' },
      share: 0.23,
      accounting_basis: 'revenue',
      period: 'FY2025 (ended Mar 2026)',
      currency: 'JPY',
      driver_label: { zh: '测试分选机、耗材与装机维保', en: 'Device Interfaces, Handlers & Field Services' },
      evidence_type: 'disclosed_fact',
      first_channel: 'revenue',
      source_note: {
        zh: '财报披露机电与服务支持合计约占 23.3%。',
        en: 'Filings: Mechatronics, services & other ~23.3%.',
      },
      source_url: 'https://www.advantest.com/investors/',
      demand_attributions: [],
    },
  ],
  META: [
    {
      id: 'META__seg_0',
      name: { zh: '应用家族广告收入（Facebook / Instagram / WhatsApp）', en: 'Family of Apps Advertising & Other' },
      share: 0.99,
      accounting_basis: 'revenue',
      period: 'FY2025 10-K',
      currency: 'USD',
      driver_label: { zh: '全球数字广告景气度（利润端承担巨额 AI 算力与购电资本开支）', en: 'Global Digital Ad Spend (Funds Heavy AI & Power Capex)' },
      evidence_type: 'disclosed_fact',
      first_channel: 'cost',
      source_note: {
        zh: 'FY2025 10-K 披露广告及应用家族占总营收约 98.7%；Meta 是 AI 算力与核电长协（如 2026-01 Vistra 2,609 MW 协议）的采购买单方，而非算力硬件出售方。',
        en: 'FY2025 10-K: Family of Apps ~98.7% of revenue. Meta is a major AI capex & nuclear PPA buyer (e.g. Jan 2026 Vistra >2,600 MW deal), not an AI hardware seller.',
      },
      source_url: 'https://investor.atmeta.com/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: 0,
          evidence_type: 'disclosed_fact',
          note: {
            zh: '收入来自广告主预算而非出售 AI 算力设备；AI 扩建放缓对其属于资本开支削减（自由现金流缓冲）或广告景气连带问题，与卖铲人方向不同。',
            en: 'Revenue comes from advertisers, not selling AI hardware; cutting AI capex reduces Meta cash outflow rather than directly cutting its revenue.',
          },
        },
      ],
    },
    {
      id: 'META__seg_1',
      name: { zh: 'Reality Labs（VR / AR 智能眼镜硬件与生态）', en: 'Reality Labs (AR/VR Hardware & Software)' },
      share: 0.01,
      accounting_basis: 'revenue',
      period: 'FY2025 10-K',
      currency: 'USD',
      driver_label: { zh: '消费硬件与前沿研发投入', en: 'Consumer Wearables & R&D' },
      evidence_type: 'disclosed_fact',
      first_channel: 'cost',
      source_note: {
        zh: '营收占比约 1.3%，处于持续研发亏损阶段。',
        en: '~1.3% of revenue; ongoing R&D operating losses.',
      },
      source_url: 'https://investor.atmeta.com/',
      demand_attributions: [
        {
          demand_id: 'ai_datacenter_capex',
          attributable_share: 0,
          evidence_type: 'disclosed_fact',
          note: { zh: '终端可穿戴业务。', en: 'Consumer AR/VR hardware.' },
        },
      ],
    },
  ],
};

// Explicit English translations for all legacy segments, drivers, and notes (zero CJK in English mode)
const LEGACY_SEGMENT_NAME_EN: Record<string, string> = {
  '高性能计算(HPC/AI芯片)': 'High-Performance Computing (HPC & AI Chips)',
  '智能手机': 'Smartphones',
  '物联网/汽车/其他': 'IoT, Automotive & Other',
  '半导体解决方案(定制AI芯片/网络)': 'Semiconductor Solutions (Custom AI XPUs & Networking)',
  '基础设施软件(VMware等)': 'Infrastructure Software (VMware)',
  '数据中心(EPYC/Instinct MI450)': 'Data Center (EPYC & Instinct GPUs)',
  '客户端+游戏': 'Client & Gaming',
  '嵌入式': 'Embedded',
  '企业API与云平台分发(Claude)': 'Enterprise API & Cloud Distribution (Claude)',
  '个人订阅与生态合作': 'Consumer Subscriptions & Ecosystem',
  '智能云(Azure等)': 'Intelligent Cloud (Azure)',
  '生产力与业务流程(Office/LinkedIn)': 'Productivity & Business Processes (Office / LinkedIn)',
  '个人计算(Windows/Xbox/搜索)': 'More Personal Computing (Windows / Xbox / Search)',
  '搜索广告': 'Google Search & Other Ads',
  '谷歌云(GCP/TPU)': 'Google Cloud (GCP & TPU)',
  '订阅/平台/设备': 'Subscriptions, Platforms & Devices',
  'YouTube广告': 'YouTube Ads',
  '网络广告及其他': 'Google Network & Other Bets',
  '电商零售与订阅(不含广告)': 'Online/Physical Stores, 3P Seller & Subscriptions (ex-Ads)',
  'AWS云': 'Amazon Web Services (AWS)',
  '广告服务': 'Advertising Services',
  'iPhone': 'iPhone',
  '服务(App Store/iCloud等)': 'Services (App Store, iCloud & Licensing)',
  'Mac': 'Mac',
  '可穿戴/家居/配件': 'Wearables, Home & Accessories',
  'iPad': 'iPad',
  '云基础设施(OCI/AI算力)': 'Oracle Cloud Infrastructure (OCI)',
  '云应用(Fusion/NetSuite)': 'Cloud Applications (Fusion / NetSuite)',
  '传统软件许可与支持': 'Software License & On-Premise Support',
  '硬件与服务': 'Hardware & Services',
  '汽车': 'Automotive',
  '服务及其他': 'Services & Other',
  '能源发电与储能': 'Energy Generation & Storage',
  '超级智能(Super Intelligence/xAI/Cursor)': 'Super Intelligence (xAI / AI Software)',
  '卫星互联(Connectivity/Starlink)': 'Satellite Connectivity (Starlink)',
  '航天发射(Space/Falcon/Starship)': 'Space Launch (Falcon / Starship)',
  '发电(核电为主)': 'Power Generation (Primarily Nuclear)',
  '电气-美洲': 'Electrical Americas',
  '电气-全球': 'Electrical Global',
  '航空航天': 'Aerospace',
  '车辆与电动出行': 'Vehicle & eMobility',
  '铜': 'Copper',
  '黄金': 'Gold',
  '钼及其他': 'Molybdenum & Other',
  '沃尔玛美国': 'Walmart U.S.',
  '沃尔玛国际': 'Walmart International',
  '山姆会员店': "Sam's Club",
  '商品销售': 'Merchandise Net Sales',
  '会员费': 'Membership Fees',
  '浓缩液业务': 'Concentrate Operations',
  '成品饮料/装瓶': 'Finished Product & Bottling',
  '加盟收入': 'Franchised Restaurants',
  '直营餐厅': 'Company-Operated Sales',
  '国内支付相关(服务/处理)': 'Domestic Payment Services & Data Processing',
  '跨境交易': 'International Cross-Border Volume',
  '消费与社区银行': 'Consumer & Community Banking (CCB)',
  '商业与投资银行': 'Commercial & Investment Bank (CIB)',
  '资产与财富管理': 'Asset & Wealth Management (AWM)',
  '公司及其他': 'Corporate & Other',
  '上游(油气开采)': 'Upstream Oil & Gas (Earnings Share)',
  '能源产品(炼化)': 'Energy Products / Refining (Earnings Share)',
  '化工与特种产品': 'Chemical & Specialty Products (Earnings Share)',
  '建筑工业': 'Construction Industries',
  '资源工业(矿山)': 'Resource Industries (Mining)',
  '能源与交通(含数据中心发电)': 'Energy & Transportation (incl. Backup Gensets)',
  'GLP-1(Mounjaro/Zepbound)': 'Incretin / GLP-1 (Mounjaro & Zepbound)',
  '其他药品(肿瘤/免疫/神经)': 'Other Pharmaceuticals (Oncology, Immunology & Neuro)',
  'UnitedHealthcare医保': 'UnitedHealthcare Insurance',
  'Optum(外部收入)': 'Optum Health & Rx (External Revenue)',
  '航空(F-35等)': 'Aeronautics (F-35 & Fighters)',
  '导弹与火控': 'Missiles and Fire Control (MFC)',
  '旋翼与任务系统': 'Rotary and Mission Systems (RMS)',
  '太空': 'Space Systems',
  '动力电池系统': 'EV Traction Battery Systems',
  '储能电池系统': 'Energy Storage Battery Systems',
  '电池材料回收及其他': 'Battery Materials, Recycling & Other',
  '汽车及相关产品': 'Automobiles & Related Products',
  '手机部件及组装': 'Mobile Handset Components & Assembly',
  '茅台酒': 'Moutai Liquor (Flagship Baijiu)',
  '系列酒及其他': 'Series Liquors & Other',
  '大型水力发电': 'Large-Scale Hydropower Generation',
  '配售电及海外业务': 'Power Distribution & International Operations',
  '公司及个人净利息业务': 'Corporate & Retail Net Interest Income',
  '非息手续费及佣金': 'Fee & Commission Non-Interest Income',
  '矿产铜与冶炼': 'Mined & Smelted Copper (Gross Profit Mix)',
  '矿产金与冶炼': 'Mined & Refined Gold (Gross Profit Mix)',
  '锌/锂及其他金属': 'Zinc, Lithium & Other Metals',
  '晶圆代工(消费/工业/算力)': 'Wafer Foundry (Consumer, Industrial & Compute)',
  '光掩模及测试等其他': 'Photomasks, Testing & Ancillary Services',
  '半导体制造设备(SPE)': 'Semiconductor Production Equipment (SPE)',
  '平板显示设备(FPD)及其他': 'Flat Panel Display (FPD) & Other',
  '汽车制造与销售(含混动)': 'Automotive Manufacturing & Sales (incl. Hybrids)',
  '汽车金融服务': 'Automotive Financial Services',
  '天然能源与金属矿产资源': 'Natural Gas & Mineral Resources (Net Income Share)',
  '食品/零售/城市开发': 'Food, Consumer Industry & Urban Development',
  '汽车/机械/电力基建': 'Automotive, Mobility, Power & Machinery',
  '日本国内商业银行与信托': 'Domestic Retail, Commercial & Trust Banking',
  '全球商业银行与海外投行(含大摩股权)': 'Global CIB & Overseas Affiliates (incl. Morgan Stanley Stake)',
  '游戏与网络服务(G&NS/PlayStation)': 'Game & Network Services (PlayStation)',
  '音乐与影视娱乐IP(Music+Pictures)': 'Music & Pictures Entertainment IP',
  '娱乐技术与服务(ET&S电子)': 'Entertainment, Technology & Services (ET&S)',
  '图像传感器(I&SS半导体)': 'Imaging & Sensing Solutions (CMOS Sensors)',
  '游戏主机与第一方软件IP': 'Dedicated Video Game Platform & First-Party IP',
  '手游/主题公园与IP授权': 'Mobile, Theme Parks & IP Licensing',
  '海外优衣库(含大中华/欧美)': 'UNIQLO International (Greater China, N. America & Europe)',
  '日本本土优衣库': 'UNIQLO Japan',
  'GU及其他品牌': 'GU & Global Brands',
  '增值服务(游戏与社交)': 'Value-Added Services (Gaming & Social Networks)',
  '金融科技与企业服务(微信支付/云)': 'FinTech & Business Services (WeChat Pay & Cloud)',
  '营销服务(视频号/朋友圈广告)': 'Marketing Services (Video Accounts & Moments Ads)',
  '淘天集团(中国电商)': 'Taobao and Tmall Group (China E-Commerce)',
  '国际数字商业与菜鸟物流': 'Alibaba International Digital Commerce & Cainiao',
  '云智能集团(阿里云/通义)': 'Cloud Intelligence Group (Alibaba Cloud & Qwen)',
  '本地生活/大文娱及其他': 'Local Services, Digital Media & Other',
  'IoT与生活消费产品': 'IoT and Lifestyle Products',
  '智能电动汽车及AI等创新业务': 'Smart EV, AI & New Initiatives',
  '互联网服务及其他': 'Internet Services & Other',
  '个人与家庭通信服务': 'Consumer & Home Mobile/Broadband Telecom',
  '政企与算力云业务': 'Enterprise DICT & Mobile Cloud',
  '海上油气勘探与生产': 'Offshore Oil & Gas Exploration and Production',
  '贸易及其他': 'Marketing, Trading & Other',
  '财富管理及个人银行(亚洲为主)': 'Wealth and Personal Banking (Asia Core)',
  '工商金融与环球银行及市场': 'Commercial Banking & Global Banking and Markets',
  '20年以上美国国债': '20+ Year U.S. Treasury Bonds',
  '实物黄金': 'Physical Gold Bullion',
  '1年内美国国债': 'Short-Term U.S. Treasury Bills (<= 1 Year)',
};

const LEGACY_DRIVER_EN: Record<string, string> = {
  'AI资本开支': 'AI Data Center Capex',
  '全球消费': 'Global Consumer Demand',
  '工业与消费': 'Industrial & Consumer Cycle',
  '企业IT支出': 'Enterprise IT Budgets',
  '美国消费': 'US Consumer Spending',
  '工业景气': 'Global Industrial Cycle',
  'AI资本开支/企业AI': 'AI Capex & Enterprise AI Adoption',
  'AI应用需求': 'AI Application Subscriptions',
  '广告/消费景气': 'Digital Ad Budgets & Consumer Spending',
  '中美消费': 'US & China Consumer Electronics',
  '中美消费/利率': 'US/China Auto Demand & Financing Rates',
  '消费景气': 'Consumer Discretionary Spending',
  '电力/AI基建': 'Grid Storage & AI Power Infrastructure',
  '全球通信/政府需求': 'Global Broadband & Government Satcom',
  '国防/航天预算': 'Defense & Space Launch Budgets',
  'AI资本开支/电价': 'AI Baseload Demand & Wholesale Power Prices',
  '电网/AI基建': 'Grid Modernization & Data Center Electricals',
  '国防/航空': 'Defense & Commercial Aerospace',
  '铜价/全球景气': 'Global Copper Prices & Macro Growth',
  '金价': 'Global Gold Prices',
  '美国消费(逆周期)': 'US Staples Spending (Counter-Cyclical)',
  '消费(刚需)': 'Global Staples Demand',
  '旅游/地缘': 'Cross-Border Travel & Commerce',
  '利率/消费信贷': 'Interest Rates & Consumer Credit',
  '经济景气/资本市场': 'Capital Markets & Corporate Activity',
  '资本市场': 'Global Asset Prices & Flows',
  '利率': 'Interest Rate Cycle',
  '油价': 'Global Crude Oil Prices',
  '炼油价差': 'Refining Crack Spreads',
  '基建/地产': 'Construction & Infrastructure Capex',
  '大宗商品': 'Global Commodity Cycle',
  '油气/AI基建': 'Oil/Gas & Data Center Backup Power',
  '医药(低周期)': 'Healthcare / GLP-1 Adoption (Low Cyclicality)',
  '医疗成本/政策': 'Medical Cost Utilization & US Healthcare Policy',
  '医疗服务': 'Healthcare Services & PBM Volume',
  '国防预算': 'US & Allied Defense Budgets',
  '国防预算/地缘': 'Defense Procurement & Geopolitics',
  '中国内需/新能源车': 'China EV Demand & Global OEM Exports',
  '电力/新能源基建': 'Utility & Data Center Energy Storage',
  '大宗/工业': 'Battery Metals & Industrial Cycle',
  '中国内需/出海': 'China Domestic EV Demand & Exports',
  '消费电子': 'Global Consumer Electronics',
  '中国内需/政策': 'China Premium Consumption & Macro Policy',
  '中国内需': 'China Domestic Consumption',
  '利率/红利防御': 'CNY Bond Yields & Defensive Dividend Demand',
  '公用事业': 'Regulated Utility Operations',
  '中国宏观/息差': 'China Macro Credit & Net Interest Margin',
  '金价/避险': 'Gold Prices & Safe-Haven Demand',
  '工业/新能源': 'Industrial & Clean-Tech Metals',
  '中国政策/国产替代': 'Domestic Semiconductor Substitution & Policy',
  '半导体周期': 'Semiconductor Foundry Cycle',
  'AI资本开支/晶圆扩产': 'Wafer Fab Equipment & AI Capex',
  '汇率(弱日元)/全球消费': 'Weak JPY FX & Global Auto Demand',
  '油价/大宗商品': 'Crude Oil, LNG & Mineral Prices',
  '日本与亚洲消费': 'Japan & Asian Consumer Retail',
  '全球工业与汇率': 'Global Industrial Demand & JPY FX',
  '日本加息/利率': 'BOJ Rate Normalization & Domestic Yields',
  '美债利率/全球金融': 'US Rates & Global Banking Cycle',
  '全球消费/文娱': 'Global Gaming & Entertainment Spending',
  '全球文娱IP': 'Global Music & Film IP Monetization',
  '消费电子(苹果链)': 'Smartphone Camera Sensors (Mobile Supply Chain)',
  'IP周期/弱日元': 'Console IP Cycle & Overseas FX Translation',
  '文娱IP': 'Entertainment IP Licensing',
  '中国内需/全球消费': 'Greater China & Global Apparel Demand',
  '日本内需/入境游': 'Japan Domestic Retail & Inbound Tourism',
  '日本内需': 'Japan Value Apparel Consumption',
  '中国内需/文娱': 'China Gaming & Social Entertainment',
  '中国消费/AI云': 'China Offline Payments & Enterprise Cloud',
  '中国广告/AI推荐': 'China Digital Ad Spend & AI Targeting',
  '中国内需/消费': 'China Domestic E-Commerce Consumption',
  '跨境电商': 'Cross-Border E-Commerce & Logistics',
  '全球/中国消费电子': 'Global & China Smartphone Demand',
  '中国消费/出海': 'China Smart Home & Overseas Retail',
  '中国新能源车': 'China Smart EV Penetration',
  '消费生态': 'Mobile Internet Ecosystem',
  '红利/防御': 'Defensive Telecom Cash Flow & Dividend Yield',
  '中国数字基建': 'China Enterprise Cloud & Digital Infrastructure',
  '油价/高股息': 'Global Crude Oil Prices & Dividend Yield',
  '能源贸易': 'Energy Trading Volume',
  '利率/香港及亚洲经济': 'HIBOR/USD Rates & Asian Wealth Flows',
  '全球贸易/利率': 'Cross-Border Trade Finance & Global Rates',
  '利率/衰退': 'Long-End US Treasury Yields & Recession Flight',
  '避险/通胀/美元': 'Real Yields, Central Bank Buying & USD Tail Risk',
  '短端利率': 'Fed Funds Short-Term Yield',
};

function translateLegacyNoteToEn(zhNote: string, isProfit: boolean, isVerified: boolean, isPending: boolean): string {
  if (zhNote === '待核实') {
    return 'Approximate segment share pending latest annual filing audit.';
  }
  if (zhNote === '简化口径，待核实') {
    return 'Simplified revenue grouping; pending latest filing breakdown verification.';
  }
  if (zhNote === '对冲资产') {
    return 'Macro defensive / portfolio ballast instrument.';
  }
  if (zhNote === '近似现金') {
    return 'Cash-equivalent short-duration Treasury instrument.';
  }
  if (isProfit) {
    return 'Disclosed on an earnings / net-profit contribution basis rather than gross revenue; excluded from portfolio revenue-exposure rollups.';
  }
  const SPECIFIC_NOTE_EN: Record<string, string> = {
    '已核实：Q3总营收467.2亿美元(+41% YoY)，HPC占比升至68%': 'Verified Q3 report: Total revenue $46.72B (+41% YoY), with HPC rising to 68% of revenue.',
    '已核实：Q3占比21%，较2025年显著下降': 'Verified Q3 report: 21% of revenue, down meaningfully as HPC outgrew mobile.',
    '已核实：IoT 4%、汽车4%、DCE及其他3%': 'Verified Q3 report: IoT 4%, Automotive 4%, DCE & Other 3%.',
    '已核实：208.4亿/总295.9亿美元；其中AI半导体达167亿(占总营收56%)': 'Verified Q3 FY26: $20.84B of $29.59B total; AI semiconductors reached $16.7B (56% of total revenue).',
    '已核实：87.5亿美元，占比由42%降至30%': 'Verified Q3 FY26: $8.75B revenue (30% share as AI semi revenue expanded).',
    '已核实：85亿/总133亿美元(+97% YoY)，占比从48%跃升至64%': 'Verified Q3 2026: $8.5B of $13.3B total (+97% YoY), rising from 48% to 64% share.',
    '已核实：37亿美元(-8% YoY)，其中游戏7.7亿美元': 'Verified Q3 2026: $3.7B (-8% YoY), including $0.77B Gaming.',
    '已核实：11亿美元(+29% YoY)': 'Verified Q3 2026: $1.1B (+29% YoY).',
    '2026年11月19日纳斯达克上市(ANT)；前9月营收330亿美元，亏损1040亿美元': 'Listed Nov 19, 2026 (S-1): 9M 2026 revenue $33.0B, net loss $104.0B (short public trading history).',
    '含Claude Pro/Max订阅；背负约5180亿美元长期云算力承诺': 'Includes Claude Pro/Max subscriptions; carries ~$518B in multi-year cloud compute commitments.',
    '智能云1378亿；其中Azure约1065亿美元': 'FY2026 Intelligent Cloud ~$137.8B, including ~$106.5B Azure.',
    '由季度数推算': 'Derived from FY2026 quarterly segment disclosures.',
    '总营收3318亿减前两项推算': 'Derived remainder from $331.8B FY2026 total revenue.',
    '已核实：633.5亿/总1275.8亿美元': 'Verified Q3 2026: $63.35B of $127.58B total revenue.',
    '已核实：307.1亿美元(+103% YoY)，占比从15%飙升至24%': 'Verified Q3 2026: $30.71B (+103% YoY), share expanded from 15% to 24%.',
    '已核实：142.9亿美元': 'Verified Q3 2026: $14.29B.',
    '已核实：112.1亿美元': 'Verified Q3 2026: $11.21B.',
    '已核实：网络广告74.6亿美元(含Other Bets及对冲微调)': 'Verified Q3 2026: Network ads $7.46B plus Other Bets & hedging adjustments.',
    '已核实：北美1129亿+国际431亿扣除广告后约1363亿/总2019亿美元': 'Verified Q3 2026: ~$136.3B ex-ads across North America & International out of $201.9B total.',
    '已核实：460亿美元(+39% YoY)，年化1840亿，占比升至23%': 'Verified Q3 2026: $46.0B (+39% YoY, $184B annualized run-rate), 23% of total revenue.',
    '已核实：196.4亿美元(+11% YoY)': 'Verified Q3 2026: $19.64B (+11% YoY).',
    '已核实10-K：2541亿/总4788.3亿美元(+21% YoY)，大中华区+28%': 'Verified FY26 10-K: $254.1B of $478.83B total (+21% YoY); Greater China +28%.',
    '已核实10-K：1233亿美元': 'Verified FY26 10-K: $123.3B Services revenue.',
    '已核实10-K增速(+13%)，与iPad/可穿戴合计占21%': 'Verified FY26 10-K (+13% YoY); Mac, iPad & Wearables total 21%.',
    'FY2026基本持平，按Products余额3555亿-2541亿推算': 'Derived from FY26 Products balance ($355.5B less $254.1B iPhone).',
    'FY2026基本持平，按Products余额推算': 'Derived from FY26 Products disclosure.',
    '已核实10-K：181亿/总673.6亿美元(+77%)；Q1 FY27云总占比已达60%': 'Verified FY26 10-K: $18.1B of $67.36B total (+77% YoY).',
    '已核实10-K：159亿美元(+11%)，与OCI合计云营收占51%': 'Verified FY26 10-K: $15.9B (+11% YoY); combined Cloud represents 51% of FY26 revenue.',
    '已核实10-K新口径：245.4亿美元': 'Verified FY26 10-K reclassified basis: $24.54B.',
    '已核实10-K新口径：88.3亿美元': 'Verified FY26 10-K reclassified basis: $8.83B.',
    '已核实：205.6亿/总280.5亿美元(-3% YoY)': 'Verified Q3 2026: $20.56B of $28.05B total (-3% YoY).',
    '已核实：约46.1亿美元，占比提升': 'Verified Q3 2026: ~$4.61B Services & Other.',
    '已核实：28.8亿美元(-16% YoY，单价承压)': 'Verified Q3 2026: $2.88B (-16% YoY amid storage pricing pressure).',
    '已核实8-K：Q3总营收145.8亿美元(+161% YoY)，SI跃居第一大板块并实现单季扭亏': 'Verified Q3 8-K: Total revenue $14.58B (+161% YoY), led by Super Intelligence segment.',
    '已核实8-K：用户达1360万，收入同比+69%，盈利稳健': 'Verified Q3 8-K: 13.6M subscribers, revenue +69% YoY.',
    '已核实8-K：17.7亿美元，首飞Starship V3星链任务成功': 'Verified Q3 8-K: $1.77B launch revenue.',
    '单一业务；与科技巨头签长期购电协议': 'Pure-play nuclear-led power generation with multi-year hyperscale PPAs.',
    '金价上涨使占比上升，待核实': 'Higher realized gold prices lifted gold revenue share; exact FY mix pending audit.',
    '利润主要来自会员费': 'Low-margin retail sales volume; operating profit is primarily driven by membership fees.',
    '海外营收占比高，受强美元压制': 'High international revenue mix creates USD translation headwinds when USD strengthens.',
    '已核实：Mounjaro 107.2亿+Zepbound 53.5亿=160.8亿/总244亿美元': 'Verified Q3 2026: Mounjaro $10.72B + Zepbound $5.35B = $16.08B of $24.4B total.',
    '已核实：83.2亿美元，全年营收指引上调至910-920亿美元': 'Verified Q3 2026: $8.32B non-incretin pharma revenue; FY guidance $91–92B.',
    '全球动力电池龙头': 'Global #1 EV traction battery supplier across domestic and overseas OEMs.',
    '受益于电网与数据中心储能': 'Driven by utility-scale grid storage and data center battery backup demand.',
    '新能源车全球销量龙头，与TSLA/丰田竞争': 'Global EV/PHEV volume leader competing directly with Tesla and Toyota.',
    '高端消费与商务宴请风向标': 'Bellwether for Chinese high-end liquor & business hospitality demand.',
    '类债高股息资产，受来水量与利率影响': 'Bond-like regulated hydro dividend play driven by reservoir inflow and domestic bond yields (not US AI power).',
    'A股高股息防御核心': 'Core A-share defensive bank yield anchor; sensitive to domestic NIM.',
    '黄金属性提供部分地缘对冲': 'Gold mining exposure provides partial safe-haven buffer against geopolitical stress.',
    '中国大陆晶圆代工龙头，受益国产替代': 'Mainland China leading foundry benefiting from localized chip substitution.',
    '已核实：总营收2.44万亿日元，中国区占比34.1%': 'Verified FY2026: Total revenue ¥2.44T, with China accounting for 34.1%.',
    '占比极小': 'Minor non-core display equipment revenue.',
    '已核实：总营收50.68万亿日元，美国关税冲击利润约1.4万亿日元': 'Verified FY2026: Total revenue ¥50.68T; exposed to US tariffs and USD/JPY swings.',
    '随全球销量稳健增长': 'Steady auto financing portfolio scaling with global vehicle installed base.',
    '含罗森便利店等': 'Includes Lawson convenience retail and consumer distribution.',
    '日本利率正常化最大受益者之一': 'Major beneficiary of BOJ rate hikes expanding domestic JPY loan-deposit spreads.',
    '持有摩根士丹利约20%+股权': 'Includes ~20%+ equity-method stake in Morgan Stanley and overseas lending.',
    '已核实：4.69万亿日元(金融业务已分拆剥离)': 'Verified FY2026: ¥4.69T revenue (post-spinoff of financial services).',
    '已核实：音乐2.12万亿+影视1.50万亿日元': 'Verified FY2026: Music ¥2.12T + Pictures ¥1.50T.',
    '已核实：2.26万亿日元(不含已分拆的SFGI金融)': 'Verified FY2026: ¥2.26T consumer electronics & imaging gear.',
    '已核实：2.15万亿日元': 'Verified FY2026: ¥2.15T mobile CMOS image sensors.',
    '海外营收超75%，受宏观周期影响相对独立': 'Over 75% overseas revenue; driven primarily by first-party console/game release cycle.',
    '已核实：营收2.41万亿日元(+26.2%创新高)，大中华及欧美全面增长': 'Verified FY2026: Record ¥2.41T (+26.2% YoY) across Greater China, N. America & Europe.',
    '受益访日游客与稳健内需': 'Supported by domestic staple apparel demand and tax-free inbound tourism.',
    '平价快时尚副牌': 'Mass-market fast-fashion sister brand.',
    '现金牛基本盘': 'High-margin domestic & international gaming and social cash-cow.',
    '受国内线下消费与AI投入影响': 'Tied to domestic offline commercial payment volume and enterprise cloud.',
    'AI算法提升广告转化率': 'AI ad-ranking upgrades supporting Video Accounts & Moments ad monetization.',
    '已剥离高鑫零售与银泰；集团总营收10236.7亿元': 'Post-divestiture of Sun Art & Intime; FY2026 group revenue RMB 1,023.67B.',
    '跨境业务持续扩张，减亏推进': 'Cross-border e-commerce (AliExpress/Trendyol) & Cainiao logistics.',
    '已核实：1581.3亿元(占15.4%)，末季外部商业化收入同比+40%': 'Verified FY2026: RMB 158.13B (15.4% share), with Q4 external cloud revenue +40% YoY.',
    '剥离传统线下零售后占比收窄': 'Smaller revenue share following offline retail divestitures.',
    '已核实：456亿/总1072亿元人民币': 'Verified Q3 2026: RMB 45.6B of RMB 107.2B total revenue.',
    '已核实：272亿元，毛利率提升至21.7%': 'Verified Q3 2026: RMB 27.2B revenue, gross margin improved to 21.7%.',
    '已核实：超239亿元，占比从18%快速升至22%': 'Verified Q3 2026: >RMB 23.9B revenue, rising from 18% to 22% of company total.',
    '已核实：约105亿元': 'Verified Q3 2026: ~RMB 10.5B internet services revenue.',
    '现金流极稳，高股息核心标的': 'Highly predictable telecom cash flow anchor with high dividend payout.',
    '稳健增长': 'Steady enterprise cloud and industrial 5G expansion.',
    '桶油成本极低，纯度极高的油价与红利标的': 'Low all-in lifting cost offshore oil producer with direct crude price sensitivity.',
    '高股息+回购，受益于高利率环境': 'High dividend + buybacks; net interest income benefits from elevated USD/HKD rates.',
    '受中美贸易与地缘摩擦影响': 'Exposed to Asia-Pacific cross-border trade volume and geopolitical friction.',
  };
  if (SPECIFIC_NOTE_EN[zhNote]) return SPECIFIC_NOTE_EN[zhNote];
  if (isVerified) return 'Verified against company financial disclosure.';
  if (isPending) return 'Approximate segment estimate pending filing audit.';
  return 'Directional segment model assumption.';
}

function translatePeriodToEn(period: string): string {
  return period
    .replace('（约）', ' (approx.)')
    .replace('(约)', ' (approx.)')
    .replace('（至', ' (ended ')
    .replace('前9月(S-1)', ' 9M (Form S-1)')
    .replace('前9月(估算)', ' 9M (est.)')
    .replace('，约）', ', approx.)')
    .replace('）', ')');
}

// Build segments_by_ticker for all 54 assets
const segmentsByTicker: Record<string, AuditedSegment[]> = {};

for (const asset of rawV3.assets) {
  if (VERIFIED_SEGMENT_OVERRIDES[asset.ticker]) {
    segmentsByTicker[asset.ticker] = VERIFIED_SEGMENT_OVERRIDES[asset.ticker];
    continue;
  }

  const ccy = inferReportingCurrency(asset.ticker);
  segmentsByTicker[asset.ticker] = asset.segments.map(
    (
      s: { name: string; share: number; driver: string; period: string; note: string },
      idx: number,
    ): AuditedSegment => {
      const isProfit =
        s.note.includes('盈利口径') ||
        s.note.includes('净利润贡献口径') ||
        s.note.includes('毛利');
      const isVerified = s.note.includes('已核实') || s.note.includes('官方');
      const isPending =
        s.note.includes('待核实') || (!isVerified && s.period.includes('约'));

      const enName = LEGACY_SEGMENT_NAME_EN[s.name];
      const enDriver = LEGACY_DRIVER_EN[s.driver];
      if (!enName) {
        throw new Error(`Missing English segment name for ${asset.ticker}: "${s.name}"`);
      }
      if (!enDriver) {
        throw new Error(`Missing English driver label for ${asset.ticker}: "${s.driver}"`);
      }

      return {
        id: `${asset.ticker}__seg_${idx}`,
        name: { zh: s.name, en: enName },
        share: s.share,
        accounting_basis: isProfit ? 'profit' : 'revenue',
        period: translatePeriodToEn(s.period),
        currency: ccy,
        driver_label: { zh: s.driver, en: enDriver },
        evidence_type: isVerified
          ? 'disclosed_fact'
          : isPending
            ? 'pending_verification'
            : 'demo_assumption',
        first_channel: 'revenue',
        source_note: {
          zh: s.note,
          en: translateLegacyNoteToEn(s.note, isProfit, isVerified, isPending),
        },
        source_url: null,
        demand_attributions: [],
      };
    },
  );
}

// Structured multi-relation economic knowledge graph (multiple relations per pair allowed!)
const economicRelations: EconomicRelation[] = [
  // 1) Vistra (VST) & Meta (META): 3 distinct co-existing relations!
  {
    id: 'rel_vst_meta_ppa_operating',
    type: 'supply_chain',
    subtype: 'long_term_ppa',
    source: 'VST',
    target: 'META',
    directed: true,
    businesses: {
      zh: 'Vistra 俄亥俄州 Perry 与 Davis-Besse 存量核电站 (2,176 MW) → Meta PJM 数据中心用电',
      en: 'Vistra Perry & Davis-Besse Operating Nuclear Plants (2,176 MW, OH) → Meta PJM Data Centers',
    },
    driver_id: 'pjm_nuclear_ppa_operating',
    region: { zh: '美国 PJM 电网（俄亥俄州）', en: 'US PJM Grid (Ohio)' },
    horizon: { zh: '20 年长期购电协议（长期现金流锁定期）', en: '20-Year Long-Term PPA' },
    conditions: {
      zh: '核电机组正常运营并完成执照延期，按约定向电网交付基荷电力',
      en: 'Continued plant operation and license renewal delivering firm baseload power into PJM',
    },
    invalidation: {
      zh: '机组非计划停堆或监管审批受阻；注意长协锁价意味着存量电量不会随短期现货电价暴涨而无限提价',
      en: 'Unplanned nuclear outage or regulatory block; locked PPA pricing also caps upside from short-term spot spikes',
    },
    first_channel: 'revenue',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'medium',
    source_url:
      'https://investor.vistracorp.com/2026-01-09-Vistra-and-Meta-Announce-Agreements-to-Support-Nuclear-Plants-in-PJM-and-Add-New-Nuclear-Generation-to-the-Grid',
    report_period: '2026-01-09 Press Release',
    updated_at: '2026-12-12',
    summary: {
      zh: '已披露事实：2026-01-09 双方签署 20 年核电购电协议，Meta 包销 2,176 MW 存量运行核电产能，为 Vistra 锁定长期确定性收入并支持核电延寿。',
      en: 'Disclosed fact (2026-01-09): Meta signed a 20-year PPA offtaking 2,176 MW of existing operating nuclear capacity from Vistra in PJM, locking in long-term contracted cash flows.',
    },
    counterexample: {
      zh: '不能凭一份购电合同断定双方股价同步：Meta 股价核心由全球广告景气与 AI 投入回报率驱动；若区域电价飙升或广告走弱，卖电方与买电方可能走出相反行情。',
      en: 'A PPA does not make their stock prices move together: Meta trades on global ad revenue and AI ROI, and rising wholesale power prices benefit unhedged generators while raising buyer power costs.',
    },
  },
  {
    id: 'rel_vst_meta_ppa_uprates',
    type: 'supply_chain',
    subtype: 'long_term_ppa',
    source: 'VST',
    target: 'META',
    directed: true,
    businesses: {
      zh: 'Vistra 三座核电站扩容工程 (Perry / Davis-Besse / Beaver Valley 共 433 MW) → Meta 远期算力电力增量',
      en: 'Vistra 433 MW Nuclear Uprates (Perry, Davis-Besse, Beaver Valley) → Meta Future Baseload Expansion',
    },
    driver_id: 'ai_datacenter_capex',
    region: { zh: '美国 PJM 电网（俄亥俄州 / 宾夕法尼亚州）', en: 'US PJM Grid (OH & PA)' },
    horizon: { zh: '中长期扩容建设与分批交付期（数年周期）', en: 'Multi-year nuclear uprate & grid delivery horizon' },
    conditions: {
      zh: 'NRC 核管会扩容审批、设备改造资本开支及电网并网按计划推进',
      en: 'NRC uprate approval, engineering capex execution, and timely PJM grid interconnection',
    },
    invalidation: {
      zh: '工程延期、改造成本超支或并网排期滞后（影响增量交付时间，但不取消已运行存量机组）',
      en: 'Engineering cost overruns or PJM interconnection delays postponing incremental MW delivery',
    },
    first_channel: 'orders',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'medium',
    source_url:
      'https://investor.vistracorp.com/2026-01-09-Vistra-and-Meta-Announce-Agreements-to-Support-Nuclear-Plants-in-PJM-and-Add-New-Nuclear-Generation-to-the-Grid',
    report_period: '2026-01-09 Press Release',
    updated_at: '2026-12-12',
    summary: {
      zh: '已披露事实：协议另包含 433 MW 核电扩容（美国最大企业支持核电扩容项目），属于远期增量产能，受工程进度与并网周期约束。',
      en: 'Disclosed fact: Agreement includes 433 MW of new nuclear uprates across three PJM plants — incremental capacity subject to multi-year engineering and permitting timelines.',
    },
    counterexample: {
      zh: '扩容产能分多年逐步投产，对当期季度营收贡献有限，主要通过远期预期影响估值。',
      en: 'Uprate MWs ramp over multiple years, affecting near-term valuation expectations rather than immediate quarterly revenue.',
    },
  },
  {
    id: 'rel_vst_meta_power_cost',
    type: 'shared_cost',
    source: 'VST',
    target: 'META',
    directed: false,
    businesses: {
      zh: 'Vistra 未锁价现货/近期续约电量 vs Meta 未锁价数据中心运营电费',
      en: 'Vistra Unhedged Merchant Generation vs Meta Unhedged Data Center Power Opex',
    },
    driver_id: 'regional_power_price',
    region: { zh: '北美热点电网（PJM / ERCOT）', en: 'North American Data Center Grids (PJM / ERCOT)' },
    horizon: { zh: '1–24 个月电价重定价窗口', en: '1–24 month merchant power repricing window' },
    conditions: {
      zh: '区域电力供需趋紧推升批发市场远期电价（参考 IEA 报告：美国数据中心用电高度集中于局部电网）',
      en: 'Regional grid tightness lifting wholesale forward curves (per IEA: US data center load is heavily concentrated in select regional grids)',
    },
    invalidation: {
      zh: '若发电方当期电量已 100% 套保锁价，或用电方已全部通过固定价 PPA 锁定，则短期现货电价波动传导受限',
      en: 'Muted if generator output is already 100% hedged or buyer load is fully covered by fixed-price PPAs',
    },
    first_channel: 'cost',
    evidence_type: 'analyst_inference',
    evidence_strength: 'medium',
    economic_magnitude: 'medium',
    source_url: 'https://www.iea.org/reports/energy-and-ai/executive-summary',
    report_period: 'IEA Energy and AI (2025/2026)',
    updated_at: '2026-12-12',
    summary: {
      zh: '分析推断：在区域电价上涨情景下，未锁价独立发电方（Vistra）毛利扩张，而大型数据中心用电方（Meta）新增机房购电成本上升，利益方向相反。',
      en: 'Analyst inference: Rising regional wholesale power prices expand unhedged merchant generator margins (Vistra) while increasing marginal power costs for hyperscale data center operators (Meta).',
    },
    counterexample: {
      zh: 'IEA 指出区域电网用电增量、全行业基建投资与单家发电企业营收是三种不同口径，切忌将局部电价上涨等同于所有电力股业绩同步暴增。',
      en: 'IEA highlights that regional grid load growth, industry capex, and single-utility revenue are distinct metrics.',
    },
  },

  // 2) Core AI Data Center Chain (NVDA, VRT, VST, 300308.SZ, 6857.T, TSM, 8035.T) - Multiple co-existing links!
  {
    id: 'rel_nvda_vrt_bundled',
    type: 'complements',
    subtype: 'bundled_co_purchase',
    source: 'NVDA',
    target: 'VRT',
    directed: false,
    businesses: {
      zh: '高功耗 AI 服务器 GPU 机柜 ↔ 数据中心液冷热管理与高密度配电设备',
      en: 'High-TDP AI GPU Server Racks ↔ Liquid Cooling, Thermal & Critical Power Gear',
    },
    driver_id: 'ai_datacenter_capex',
    region: { zh: '全球超大规模数据中心', en: 'Global Hyperscale Data Centers' },
    horizon: { zh: '1–4 个季度（机房机电交付通常略滞后或同步于机柜规划）', en: '1–4 quarters (facility power/cooling buildout)' },
    conditions: {
      zh: '单机柜功率密度提升使液冷与精密配电成为新建 AI 机房配套采购项（注：仅有配套采购证据，未宣称测得交叉价格弹性）',
      en: 'Rising rack power density requires paired deployment of liquid cooling and critical power (bundled co-purchase evidence, not measured cross-price elasticity)',
    },
    invalidation: {
      zh: '若云厂商维持总机柜资本开支不变、但从英伟达 GPU 转向自研 ASIC 芯片，机柜供电与散热需求未必随英伟达份额下降而减少',
      en: 'If hyperscalers shift from NVIDIA GPUs to in-house custom ASICs at the same total rack wattage, Vertiv cooling/power demand remains intact while NVIDIA loses share',
    },
    first_channel: 'orders',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'high',
    source_url: 'https://investors.vertiv.com/',
    report_period: 'FY2025–FY2026',
    updated_at: '2026-12-12',
    summary: {
      zh: '配套使用：表面分属信息技术与工业设备，但高功率 AI 机柜扩建需同步采购液冷与不间断电源设备。',
      en: 'Bundled co-purchase: Classified under IT and Industrials respectively, yet high-density AI rack rollouts require paired liquid cooling and power infrastructure.',
    },
    counterexample: {
      zh: '在「云厂商转向自研芯片但总机柜功率不变」情景下，英伟达受份额挤压而 Vertiv 受影响有限，两者并非无条件绑定。',
      en: 'Under a custom-ASIC shift with unchanged total data-center wattage, NVIDIA faces share pressure while Vertiv rack cooling demand holds up.',
    },
  },
  {
    id: 'rel_nvda_vrt_shared_demand',
    type: 'shared_demand',
    source: 'NVDA',
    target: 'VRT',
    directed: false,
    businesses: {
      zh: '云厂商（微软 / 谷歌 / 亚马逊 / Meta）年度数据中心资本开支预算',
      en: 'Hyperscaler (Microsoft / Alphabet / Amazon / Meta) Annual Data Center Capex Budgets',
    },
    driver_id: 'ai_datacenter_capex',
    region: { zh: '北美及全球云基础设施市场', en: 'North America & Global Cloud Infra' },
    horizon: { zh: '半年至两年资本开支周期', en: '6–24 month capex cycle' },
    conditions: {
      zh: '头部云厂商同步扩张或冻结新建 AI 数据中心资本开支预算',
      en: 'Top cloud providers simultaneously expanding or freezing AI data center capex budgets',
    },
    invalidation: {
      zh: 'Vertiv 另有约 20% 存量维保服务与约 15% 通信/工商业收入，在扩建放缓初期的订单确认时滞长于芯片',
      en: 'Vertiv backlog and ~20% recurring service revenue create a longer revenue lag compared with immediate GPU order cuts',
    },
    first_channel: 'orders',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'high',
    source_url: null,
    report_period: 'FY2025–FY2026',
    updated_at: '2026-12-12',
    summary: {
      zh: '共同需求：两家公司的增量大单高度依赖同一批北美云巨头的 AI 基建预算。',
      en: 'Shared demand: Incremental order growth for both companies depends heavily on the same hyperscaler AI capex budgets.',
    },
    counterexample: {
      zh: '订单转化为营收的节奏不同：芯片削减往往先反映在季度指引，机电设备因在手订单排期会有 1–2 个季度滞后。',
      en: 'Order-to-revenue timing differs: chip cuts hit quarterly guidance faster than backlogged electrical/thermal gear.',
    },
  },
  {
    id: 'rel_nvda_vst_shared_demand',
    type: 'shared_demand',
    source: 'NVDA',
    target: 'VST',
    directed: false,
    businesses: {
      zh: 'AI 数据中心算力扩张预期 ↔ 北美独立发电企业远期基荷购电溢价预期',
      en: 'AI Data Center Compute Expansion ↔ US IPP Long-Term Baseload PPA Pricing Expectations',
    },
    driver_id: 'ai_datacenter_capex',
    region: { zh: '美国市场（PJM / ERCOT 电网）', en: 'United States (PJM / ERCOT Grids)' },
    horizon: { zh: '估值预期即时联动，实际用电负荷交付横跨 2–5 年', en: 'Immediate valuation sentiment; 2–5 year physical load ramp' },
    conditions: {
      zh: '市场将 AI 数据中心远期用电增量折现进独立发电股估值',
      en: 'Equity markets capitalizing multi-year AI data-center power demand expectations into IPP valuations',
    },
    invalidation: {
      zh: '若算力增长由芯片能效大幅提升消化（单位能耗下降），或电网并网延误，芯片销量与发电企业当期电价可出现背离',
      en: 'Energy-efficiency breakthroughs or grid interconnection bottlenecks can decouple chip shipments from utility earnings',
    },
    first_channel: 'valuation',
    evidence_type: 'analyst_inference',
    evidence_strength: 'medium',
    economic_magnitude: 'high',
    source_url: 'https://www.iea.org/reports/energy-and-ai/executive-summary',
    report_period: '2025–2026',
    updated_at: '2026-12-12',
    summary: {
      zh: '共同需求预期：表面跨科技与公用事业，但当云厂商下修数据中心扩建预期时，芯片订单与独立发电股的“AI 溢价估值”可能同时承压。',
      en: 'Shared demand expectation: Across Tech and Utilities, yet a hyperscaler capex slowdown can simultaneously pressure GPU orders and the AI valuation premium priced into merchant power stocks.',
    },
    counterexample: {
      zh: 'Vistra 存量居民/工商业售电与已锁价套保合约在夏季高温或寒潮时受天气和天然气价驱动，与 AI 芯片无关。',
      en: 'Vistra retail load and hedged power cash flows are heavily driven by weather and natural gas prices, independent of AI chips.',
    },
  },
  {
    id: 'rel_nvda_300308_bundled',
    type: 'complements',
    subtype: 'bundled_co_purchase',
    source: 'NVDA',
    target: '300308.SZ',
    directed: false,
    businesses: {
      zh: '英伟达 AI GPU 集群 ↔ 中际旭创 800G / 1.6T 高速光通信收发模块',
      en: 'NVIDIA AI GPU Clusters ↔ Zhongji Innolight 800G / 1.6T Optical Transceivers',
    },
    driver_id: 'ai_datacenter_capex',
    region: { zh: '美股算力核心 ↔ A股光模块制造出海', en: 'US Cloud Clusters ↔ China A Optical Export Manufacturing' },
    horizon: { zh: '1–2 个季度同步采购周期', en: '1–2 quarter synchronized cluster build cycle' },
    conditions: {
      zh: '大规模 GPU 集群组网需要配套采购高速光模块进行机柜间高速互连',
      en: 'Large-scale AI GPU clusters require high-speed optical transceivers for rack-to-rack fabric networking',
    },
    invalidation: {
      zh: '若云厂商转向自研 ASIC 集群，仍需采购高速光模块（中际旭创直供多家云巨头），此时光模块受英伟达单一份额流失的冲击小于 GPU 本身；此外关税或共封装光学(CPO)演进会改变长期弹性',
      en: 'Hyperscaler custom ASIC clusters still require 800G/1.6T optical transceivers sold directly to cloud providers; tariffs or CPO transitions could alter long-term linkage',
    },
    first_channel: 'orders',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'high',
    source_url: null,
    report_period: '2025 Annual Report',
    updated_at: '2026-12-12',
    summary: {
      zh: '跨市场配套与共同需求：虽分属美股与A股，但高速光模块核心增量来自北美云厂商 AI 算力组网资本开支。',
      en: 'Cross-market bundled deployment & shared demand: Listed in the US and China A respectively, yet 800G/1.6T optical transceiver growth is directly tied to North American AI cluster capex.',
    },
    counterexample: {
      zh: '关税升级或供应链限制可能单独冲击跨境光模块利润率，而未必同等冲击美股本土芯片设计商。',
      en: 'Trade tariffs can pressure cross-border optical module margins without equally hurting US chip designers.',
    },
  },
  {
    id: 'rel_6857_nvda_supply',
    type: 'supply_chain',
    subtype: 'foundry_equipment',
    source: '6857.T',
    target: 'NVDA',
    directed: true,
    businesses: {
      zh: '爱德万测试 SoC / HBM 半导体测试系统 → AI GPU 及高带宽存储封测产线',
      en: 'Advantest SoC & HBM Automated Test Equipment → AI GPU & CoWoS/HBM Packaging Test Lines',
    },
    driver_id: 'ai_datacenter_capex',
    region: { zh: '日本半导体设备 → 中国台湾/韩国代工封测 → 美国 AI 芯片', en: 'Japan ATE → Taiwan/Korea Foundry & HBM → US AI Chips' },
    horizon: { zh: '1–3 个季度设备扩产订单周期', en: '1–3 quarter fab/OSAT test capacity expansion cycle' },
    conditions: {
      zh: '先进 AI 芯片复杂度提升延长单颗芯片测试时间，扩产需新增测试机台',
      en: 'Rising AI GPU & HBM complexity increases test time per die, driving incremental tester orders',
    },
    invalidation: {
      zh: '若云厂商转向自研 ASIC，只要总先进芯片与 HBM 出货面积不减，仍需爱德万测试设备；但若全行业算力扩建放缓导致机台利用率下滑，新设备订单弹性可能比芯片更大',
      en: 'Custom ASICs still require SoC/HBM testing if total wafer/HBM volume holds; however, broad capex slowdowns hit capital-equipment new orders sharply once utilization dips',
    },
    first_channel: 'orders',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'high',
    source_url: 'https://www.advantest.com/investors/',
    report_period: 'FY2025',
    updated_at: '2026-12-12',
    summary: {
      zh: '跨市场上下游依赖：日股爱德万在高性能 AI SoC 与 HBM 测试机领域占主导地位，与 AI 算力芯片扩产周期紧密相连。',
      en: 'Cross-market supply chain: Advantest dominates high-end SoC and HBM test systems required to validate AI accelerators before shipment.',
    },
    counterexample: {
      zh: '日元大幅升值会直接折算冲击日股出口设备商的日元计价利润，而对美元计价的美股芯片股影响路径不同。',
      en: 'A sharp JPY rally directly compresses Advantest yen-reported earnings via FX translation, unlike USD-reporting chipmakers.',
    },
  },
  {
    id: 'rel_8035_tsm_supply',
    type: 'supply_chain',
    subtype: 'foundry_equipment',
    source: '8035.T',
    target: 'TSM',
    directed: true,
    businesses: {
      zh: '东京电子涂胶显影/刻蚀/沉积晶圆制造设备 → 台积电先进制程扩产',
      en: 'Tokyo Electron Coater/Developer, Etch & Deposition Tools → TSMC Leading-Edge Fab Capex',
    },
    driver_id: 'ai_datacenter_capex',
    region: { zh: '日本设备 → 全球晶圆代工', en: 'Japan SPE → Global Foundries' },
    horizon: { zh: '半年至两年晶圆厂资本开支周期', en: '6–24 month wafer fab capex cycle' },
    conditions: {
      zh: '先进逻辑与 HBM 晶圆厂上调资本开支扩建洁净室产线',
      en: 'Leading-edge logic and HBM fabs expanding wafer capacity capex',
    },
    invalidation: {
      zh: '东京电子约 34% 营收来自中国大陆成熟/先进晶圆厂扩产，受出口管制政策影响的权重与台积电不同',
      en: 'Tokyo Electron derives ~34% of revenue from mainland China fab spending, creating distinct export-control sensitivity vs TSMC',
    },
    first_channel: 'orders',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'high',
    source_url: null,
    report_period: 'FY2026',
    updated_at: '2026-12-12',
    summary: {
      zh: '上下游设备供应：台积电等晶圆厂先进制程扩产直接拉动日本半导体前道制造设备订单。',
      en: 'Upstream fab equipment supply: TSMC leading-edge capacity expansion directly drives Tokyo Electron front-end tool orders.',
    },
    counterexample: {
      zh: '出口管制收紧可能短期直接压制设备商对特定地区出货，而晶圆代工龙头产能利用率仍满载。',
      en: 'Export restrictions can hit regional tool shipments even while leading-edge foundry utilization stays full.',
    },
  },

  // 3) TSLA & BYD (002594.SZ): Co-existing Substitutes AND Shared Demand!
  {
    id: 'rel_tsla_byd_substitutes',
    type: 'substitutes',
    source: 'TSLA',
    target: '002594.SZ',
    directed: false,
    businesses: {
      zh: '特斯拉纯电车型 ↔ 比亚迪纯电及插混车型（中国、欧洲、东南亚乘用车份额竞争）',
      en: 'Tesla BEV Lineup ↔ BYD BEV & PHEV Lineup (China, Europe & SEA Market Share Competition)',
    },
    driver_id: 'ev_brand_competition',
    region: { zh: '中国、欧洲及新兴市场乘用车终端', en: 'China, Europe & Emerging Auto Markets' },
    horizon: { zh: '季度车型换代与价格促销周期', en: 'Quarterly model cycle & pricing actions' },
    conditions: {
      zh: '在总购车预算近似固定、同价位段车型可直接替换时，一方降价或推新会分流另一方订单',
      en: 'Holding total auto demand fixed within comparable price tiers, aggressive pricing or new models shift share between brands',
    },
    invalidation: {
      zh: '产品竞争绝不等于投资对冲：若发生全球经济衰退、消费信贷收紧或购车补贴退坡，两家车企销量与利润率会同时受损！',
      en: 'Product rivalry is NOT an unconditional portfolio hedge: in a macro recession or auto credit squeeze, BOTH automakers lose volume and margin together!',
    },
    first_channel: 'orders',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'high',
    source_url: null,
    report_period: '2025–2026',
    updated_at: '2026-12-12',
    summary: {
      zh: '替代竞争：在同价位新能源乘用车市场直接争夺终端消费者份额，价格战会压缩行业毛利率。',
      en: 'Product substitutes: Compete head-to-head for EV buyers in overlapping segments; price wars compress margins across peers.',
    },
    counterexample: {
      zh: '当车市整体需求萎缩或行业价格战恶化时，竞争对手股价往往一起下跌而非一涨一跌。',
      en: 'During industry-wide demand slumps or brutal price wars, rival automakers typically fall together rather than hedging each other.',
    },
  },
  {
    id: 'rel_tsla_byd_shared_demand',
    type: 'shared_demand',
    source: 'TSLA',
    target: '002594.SZ',
    directed: false,
    businesses: {
      zh: '全球新能源汽车终端购车需求与居民大额耐用消费景气',
      en: 'Global EV Consumer Demand & Big-Ticket Durable Goods Spending',
    },
    driver_id: 'global_auto_demand',
    region: { zh: '全球主要汽车消费市场（中 / 美 / 欧）', en: 'Global Auto Markets (China / US / Europe)' },
    horizon: { zh: '半年至两年宏观耐用消费周期', en: '6–24 month durable goods & credit cycle' },
    conditions: {
      zh: '居民收入预期、车贷利率与新能源购置税/补贴政策变化同步影响乘用车总需求盘子',
      en: 'Household income, auto loan rates, and EV tax/subsidy policies expand or shrink total EV demand for all players',
    },
    invalidation: {
      zh: '在特定地区加征针对性关税时，本地化生产车企与出口车企影响方向可能分化',
      en: 'Region-specific import tariffs can create divergence between local producers and exporters',
    },
    first_channel: 'revenue',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'high',
    source_url: null,
    report_period: '2025–2026',
    updated_at: '2026-12-12',
    summary: {
      zh: '共同需求：两者70%–80%以上收入均依赖汽车销售，在车市总体萎缩或全球衰退时面临共同需求逆风。',
      en: 'Shared demand: Both derive >70%–80% of revenue from vehicles and face joint headwinds during global auto market contractions.',
    },
    counterexample: {
      zh: '特斯拉另有储能业务（约 10%）与自动驾驶估值期权，比亚迪另有手机组装业务（约 20%）。',
      en: 'Tesla also has energy storage (~10%) while BYD has handset assembly (~20%).',
    },
  },

  // 4) Split legacy `mixed` #1: BYD (002594.SZ) & CATL (300750.SZ)
  {
    id: 'rel_byd_catl_substitutes',
    type: 'substitutes',
    source: '002594.SZ',
    target: '300750.SZ',
    directed: false,
    businesses: {
      zh: '弗迪动力电池/储能外供 ↔ 宁德时代动力与储能电池系统',
      en: 'BYD FinDreams Battery External Supply ↔ CATL EV & ESS Battery Systems',
    },
    driver_id: 'ev_battery_share',
    region: { zh: '中国及全球动力与储能电芯市场', en: 'China & Global EV/ESS Battery Market' },
    horizon: { zh: '年度车企定点与电芯招标周期', en: 'Annual OEM battery design-win & bidding cycle' },
    conditions: {
      zh: '第三方整车厂与储能业主在磷酸铁锂电芯采购中对比亚迪外供与宁德时代进行比价选型',
      en: 'Third-party automakers and storage developers comparing LFP cell pricing between CATL and BYD',
    },
    invalidation: {
      zh: '比亚迪电池优先满足自家整车，与宁德时代更深层的共性在于同受中国新能源车销量和碳酸锂成本周期驱动',
      en: 'BYD primarily supplies its own vehicles; both companies remain jointly tied to overall China NEV volume',
    },
    first_channel: 'orders',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'medium',
    source_url: null,
    report_period: '2025',
    updated_at: '2026-12-12',
    summary: {
      zh: '电芯市场竞争（由旧混合关系拆分）：在动力及储能电池外供份额上存在直接竞争。',
      en: 'Battery share competition (split from legacy mixed relation): Compete for external LFP power and storage battery orders.',
    },
    counterexample: {
      zh: '行业需求高增阶段双方出货量可同时增长。',
      en: 'During rapid EV/ESS market expansion, both can grow shipments simultaneously.',
    },
  },
  {
    id: 'rel_byd_catl_shared_demand',
    type: 'shared_demand',
    source: '002594.SZ',
    target: '300750.SZ',
    directed: false,
    businesses: {
      zh: '中国及全球新能源乘用车与储能装机总需求',
      en: 'China & Global NEV Sales and Energy Storage Installations',
    },
    driver_id: 'cn_nev_demand',
    region: { zh: '中国内需与新能源出海市场', en: 'China Domestic & Export Clean-Tech Markets' },
    horizon: { zh: '季度至年度新能源景气周期', en: 'Quarterly-to-annual NEV demand cycle' },
    conditions: {
      zh: '国内以旧换新政策、购置税减免及海外关税环境同步影响整车及上游电池装机量',
      en: 'China trade-in subsidies, tax exemptions, and overseas EV tariffs jointly drive vehicle and battery volume',
    },
    invalidation: {
      zh: '碳酸锂等上游原材料暴涨时，纯电池厂与垂直一体化整车厂的成本传导节奏可能存在差异',
      en: 'Sharp lithium price spikes can affect pure-play cell makers and vertically integrated OEMs differently',
    },
    first_channel: 'revenue',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'high',
    source_url: null,
    report_period: '2025',
    updated_at: '2026-12-12',
    summary: {
      zh: '共同需求（由旧混合关系拆分）：同处中国新能源车核心链条，行业需求走弱或贸易壁垒上升时往往同步承压。',
      en: 'Shared NEV demand (split from legacy mixed relation): Both anchor China EV manufacturing and face joint headwinds if NEV demand slows.',
    },
    counterexample: {
      zh: '宁德时代客户覆盖全球多家非比亚迪车企（如特斯拉、欧洲车企），具备一定客户多元化缓冲。',
      en: 'CATL supplies a diversified global OEM base beyond BYD.',
    },
  },

  // 5) Split legacy `mixed` #2: Anthropic (ANT) & Alphabet (GOOGL)
  {
    id: 'rel_ant_googl_substitutes',
    type: 'substitutes',
    source: 'ANT',
    target: 'GOOGL',
    directed: false,
    businesses: {
      zh: 'Anthropic Claude 企业级 API / 订阅 ↔ Google Gemini 模型与 Workspace AI',
      en: 'Anthropic Claude Enterprise API & Subscriptions ↔ Google Gemini & Vertex AI Models',
    },
    driver_id: 'llm_model_competition',
    region: { zh: '全球企业与开发者 AI 应用市场', en: 'Global Enterprise & Developer LLM Market' },
    horizon: { zh: '模型迭代周期（3–12 个月）', en: 'Model release cycle (3–12 months)' },
    conditions: {
      zh: '企业客户在前沿大模型 API 采购与推理调用中在 Claude 与 Gemini 之间对比性能与单价',
      en: 'Enterprise developers benchmarking price-performance between Claude and Gemini APIs',
    },
    invalidation: {
      zh: '谷歌核心现金流来自搜索与 YouTube 广告（占营收近 60%+），大模型 API 价格战对两家公司财务生存度影响极不对称',
      en: 'Google generates >60% of revenue from Search/YouTube ads, making LLM API pricing far more existential for pure-play Anthropic',
    },
    first_channel: 'revenue',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'medium',
    source_url: null,
    report_period: '2026',
    updated_at: '2026-12-12',
    summary: {
      zh: '应用层替代竞争（由旧混合关系拆分）：Claude 与 Gemini 在企业 API 与智能助手订阅市场直接竞争。',
      en: 'Model-layer substitutes (split from legacy mixed relation): Claude and Gemini compete directly for enterprise API and subscription workloads.',
    },
    counterexample: {
      zh: 'AI 企业应用渗透率快速提升期，双方 API 调用量可同时高速增长。',
      en: 'Rapid enterprise AI adoption can lift token volume for both providers simultaneously.',
    },
  },
  {
    id: 'rel_googl_ant_supply',
    type: 'supply_chain',
    source: 'GOOGL',
    target: 'ANT',
    directed: true,
    businesses: {
      zh: '谷歌云 (GCP / TPU 算力集群) → Anthropic 模型训练与推理算力托管',
      en: 'Google Cloud (GCP & TPU Clusters) → Anthropic Training & Inference Compute Hosting',
    },
    driver_id: 'ai_datacenter_capex',
    region: { zh: '北美云基础设施', en: 'North American Cloud Infrastructure' },
    horizon: { zh: '多年期云算力采购承诺周期', en: 'Multi-year cloud compute commitment' },
    conditions: {
      zh: 'Anthropic 持续扩充前沿模型训练与企业 API 推理消耗的云算力资源',
      en: 'Anthropic scaling training runs and enterprise API inference on Google Cloud TPUs',
    },
    invalidation: {
      zh: '若大模型商业化放缓导致前沿模型公司削减训练预算，云厂商 AI 云增速与模型公司估值会同时受挫',
      en: 'If frontier model monetization stalls and training budgets are cut, both cloud AI growth and model valuations suffer',
    },
    first_channel: 'orders',
    evidence_type: 'disclosed_fact',
    evidence_strength: 'high',
    economic_magnitude: 'high',
    source_url: null,
    report_period: '2026',
    updated_at: '2026-12-12',
    summary: {
      zh: '底层算力上下游（由旧混合关系拆分）：Anthropic 重度采购谷歌云与 TPU 算力，同时谷歌持有其股权。',
      en: 'Cloud compute supply chain (split from legacy mixed relation): Anthropic relies heavily on Google Cloud TPU infrastructure.',
    },
    counterexample: {
      zh: 'Anthropic 同时采用多云架构（如亚马逊 AWS Trainium/Bedrock），并非单一供应商绑定。',
      en: 'Anthropic also uses multi-cloud capacity on Amazon AWS.',
    },
  },
];

// Migrate remaining non-duplicate edges from portfolio_data_v3.json cleanly
const explicitlyCoveredPairs = new Set([
  'NVDA|VRT',
  'NVDA|VST',
  'NVDA|300308.SZ',
  'NVDA|6857.T',
  '6857.T|NVDA',
  'TSM|8035.T',
  '8035.T|TSM',
  'TSLA|002594.SZ',
  '002594.SZ|300750.SZ',
  'ANT|GOOGL',
]);

const MIGRATED_EDGE_EN: Record<string, { relLabel: string; summary: string }> = {
  'ANT|AMZN': {
    relLabel: 'Cloud Compute Supply Chain',
    summary: 'Anthropic carries multi-year cloud compute commitments on AWS (Bedrock & Trainium), linking its compute scaling to Amazon Web Services.',
  },
  'SPCX|LMT': {
    relLabel: 'Commercial Launch Substitute',
    summary: 'Reusable Falcon/Starship launch capacity competes directly with legacy aerospace contractors for government and commercial space launch budgets.',
  },
  '002594.SZ|7203.T': {
    relLabel: 'Cross-Market Powertrain Substitute',
    summary: 'BYD overseas BEV/PHEV expansion competes against Toyota hybrid vehicles across Southeast Asia, Europe, and emerging markets.',
  },
  'LLY|KO': {
    relLabel: 'Cross-Sector Demand Substitute',
    summary: 'Broad GLP-1 adoption suppresses caloric intake, creating potential long-term volume substitution pressure on sugary beverages and snacks.',
  },
  'TSLA|XOM': {
    relLabel: 'Energy Cost vs Powertrain Substitution',
    summary: 'Crude oil spikes directly lift upstream oil producers (Exxon Mobil) while raising gasoline costs relative to EV charging, though macro stagflation can hurt auto demand.',
  },
  '7203.T|NVDA': {
    relLabel: 'Macro FX Sensitivity Overlap',
    summary: 'Toyota yen-denominated export earnings benefit from JPY weakness while US equities carry USD currency exposure for non-USD investors — a sharp JPY carry unwind can pressure both.',
  },
  '8306.T|TLT': {
    relLabel: 'Opposite Rate-Cycle Sensitivity',
    summary: 'Rising yields expand Japanese commercial bank net interest margins while mechanically lowering long-duration 20+ Year Treasury bond prices.',
  },
  '8306.T|ANT': {
    relLabel: 'Opposite Rate & Duration Exposure',
    summary: 'Higher interest rates support Japanese bank lending margins while raising discount-rate pressure on cash-burning, long-duration AI companies.',
  },
  '8058.T|FCX': {
    relLabel: 'Shared Global Commodity Cycle',
    summary: 'Japanese general trading houses hold major upstream copper and energy stakes, sharing global commodity price drivers with Freeport-McMoRan.',
  },
  '0883.HK|XOM': {
    relLabel: 'Shared Upstream Crude Oil Driver',
    summary: 'Listed in Hong Kong and New York respectively, both are upstream oil & gas producers whose earnings depend directly on global crude prices.',
  },
  '601899.SH|FCX': {
    relLabel: 'Shared Global Copper & Gold Driver',
    summary: 'Leading copper and gold miners in China A-shares and the US — both driven by global LME/COMEX copper and gold prices despite different listing venues.',
  },
  '688981.SH|TSM': {
    relLabel: 'Export-Control Policy Divergence',
    summary: 'Tighter semiconductor export restrictions constrain leading-edge cross-border foundry access while redirecting domestic mature/localized foundry demand toward SMIC.',
  },
  '0700.HK|9988.HK': {
    relLabel: 'Shared China Macro & Liquidity Driver',
    summary: 'Despite platform competition, Tencent and Alibaba share core exposure to Chinese consumer/merchant spending, domestic regulation, and HK offshore liquidity.',
  },
  '9983.T|600519.SH': {
    relLabel: 'Cross-Market China Consumer Demand',
    summary: 'Fast Retailing (UNIQLO) derives substantial overseas revenue from Greater China, linking Japanese apparel retail and Chinese premium liquor to Chinese household demand.',
  },
  'LMT|TSM': {
    relLabel: 'Opposing Geopolitical Sensitivity',
    summary: 'Escalating geopolitical tensions tend to lift defense procurement budgets while raising supply-chain risk premia on East Asian semiconductor manufacturing.',
  },
  'GLD|NVDA': {
    relLabel: 'Macro Risk-Off vs Growth Beta',
    summary: 'During geopolitical shocks or sovereign credit stress, physical gold often attracts safe-haven inflows while high-multiple growth equities face valuation compression.',
  },
};

for (const e of rawV3.edges) {
  const k1 = `${e.source}|${e.target}`;
  const k2 = `${e.target}|${e.source}`;
  if (explicitlyCoveredPairs.has(k1) || explicitlyCoveredPairs.has(k2)) continue;

  let relType: EconomicRelation['type'] = 'shared_demand';
  if (e.relation_type.includes('汇率') || e.relation_type.includes('宏观对冲')) {
    relType = 'macro_exposure';
  } else if (e.polarity === 'substitute') {
    relType = 'substitutes';
  } else if (e.source === 'ANT' && e.target === 'AMZN') {
    relType = 'supply_chain';
  }

  const enInfo = MIGRATED_EDGE_EN[k1] ?? MIGRATED_EDGE_EN[k2];
  if (!enInfo) {
    throw new Error(`Missing English relation translation for ${k1}`);
  }
  const srcStock = rawUniverse.reference_stocks[e.source];
  const tgtStock = rawUniverse.reference_stocks[e.target];
  const srcNameEn = srcStock?.name?.en ?? e.source;
  const tgtNameEn = tgtStock?.name?.en ?? e.target;
  const srcMktEn = srcStock?.market?.en ?? 'Global';
  const tgtMktEn = tgtStock?.market?.en ?? 'Global';

  economicRelations.push({
    id: `rel_${e.source.replace(/[^a-zA-Z0-9]/g, '_')}_${e.target.replace(/[^a-zA-Z0-9]/g, '_')}`,
    type: relType,
    source: e.source,
    target: e.target,
    directed: relType === 'supply_chain',
    businesses: {
      zh: `${e.source_name} ↔ ${e.target_name}（${e.relation_type.replace('宏观对冲', '宏观反向敏感')}）`,
      en: `${srcNameEn} ↔ ${tgtNameEn} (${enInfo.relLabel})`,
    },
    driver_id: relType === 'macro_exposure' ? 'macro_regime' : 'industry_linkage',
    region: { zh: `${e.source_market} / ${e.target_market}`, en: `${srcMktEn} / ${tgtMktEn}` },
    horizon: { zh: '中短期经济与市场周期', en: 'Medium-term business & macro cycle' },
    conditions: {
      zh: '对应的行业竞争格局、大宗价格或宏观利率/汇率传导机制保持有效',
      en: 'Underlying industry competition, commodity pricing, or macro rate/FX transmission holds',
    },
    invalidation: {
      zh: '公司业务结构转型、政策干预或流动性危机导致各类资产无差别同跌',
      en: 'Business mix shifts, policy intervention, or broad liquidity selloffs overriding normal correlations',
    },
    first_channel: relType === 'macro_exposure' ? 'valuation' : 'revenue',
    evidence_type: 'analyst_inference',
    evidence_strength: 'medium',
    economic_magnitude: e.strength >= 5 ? 'high' : 'medium',
    source_url: null,
    report_period: '2025–2026',
    updated_at: '2026-12-12',
    summary: {
      zh: e.explanation.replace('形成天然对冲', '在油价单边冲击下方向相反').replace('可有效缓冲', '在特定避险情景下可能提供一定缓冲'),
      en: enInfo.summary,
    },
    counterexample: {
      zh: '历史或逻辑关联不代表固定对冲比例；极端流动性紧缩时不同资产也可能同跌。',
      en: 'Economic linkage does not guarantee a fixed hedge ratio, especially during broad liquidity squeezes.',
    },
  });
}

// ============================================================================
// Granular Economic Scenarios (P1.7)
// ============================================================================

const scenarios: ScenarioDefinition[] = [
  {
    id: 'ai_capex_slowdown',
    category: 'industry_mechanism',
    name: {
      zh: '云厂商放慢 AI 数据中心扩建预算',
      en: 'Hyperscalers Slow AI Data Center Capex Expansion',
    },
    short_name: { zh: 'AI 扩建放缓', en: 'AI Capex Slowdown' },
    ceteris_paribus: {
      zh: '假设宏观利率、传统消费与非 AI 工业需求保持平稳，仅头部云厂商削减新建 AI 算力集群预算',
      en: 'Holding macro rates, consumer spending, and non-AI industrial demand constant while top cloud providers trim new AI cluster budgets',
    },
    shock_direction: { zh: '新建 AI 数据中心资本开支增速下修', en: 'Downward revision in new AI data center capex' },
    horizon: { zh: '1–4 个季度（订单先行，机电与电力扩容滞后）', en: '1–4 quarters (chip/optics orders first, rack gear & power lag)' },
    primary_channels: {
      zh: '芯片/光模块/测试机新订单 → 在手机柜机电设备交付排期 → 远期新增购电协议溢价与估值',
      en: 'GPU/optics/tester orders → backlogged rack power/cooling deliveries → future merchant power PPA valuation multiples',
    },
    description: {
      zh: '检验表面分属芯片、工业散热、光模块、测试设备与发电的持仓，在云巨头同步放慢扩建时如何通过不同时滞与业务路径共同承压。',
      en: 'Tests how holdings spread across chips, industrial cooling, optical modules, chip testers, and power generation face joint pressure through different channels and lags when cloud giants slow expansion.',
    },
    target_demand_id: 'ai_datacenter_capex',
    overrides: [
      {
        ticker: 'NVDA',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '即时至 1 个季度（数据中心占营收约 90%）', en: 'Immediate to 1Q (Data Center is ~90% of revenue)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '数据中心 GPU 与网络占总营收约 90%，云厂商资本开支放缓会直接冲击下季度排产与高毛利订单预期。',
          en: 'Data Center GPUs & networking represent ~90% of revenue; hyperscaler capex cuts directly hit near-term order visibility.',
        },
      },
      {
        ticker: '300308.SZ',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '即时至 1–2 个季度（光模块占营收约 98%）', en: 'Immediate to 1–2Q (Optical transceivers ~98% of revenue)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '光通信收发模块占营收约 98%，800G/1.6T 高端光模块与北美 AI 集群组网同步采购，扩建放缓直接影响出货增速与单价。',
          en: 'Optical transceivers account for ~98% of revenue; 800G/1.6T demand scales directly with North American AI cluster networking.',
        },
      },
      {
        ticker: '6857.T',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '1–2 个季度（测试机占营收约 77%）', en: '1–2Q (Test systems ~77% of revenue)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '半导体测试系统占营收约 77%，当晶圆与封测厂测试机台利用率回落时，新增资本设备订单往往弹性下修。',
          en: 'Test systems represent ~77% of revenue; once OSAT/fab tester utilization eases, incremental equipment orders drop sharply.',
        },
      },
      {
        ticker: 'VRT',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '2–4 个季度（在手订单缓冲当期营收，新签订单先承压）', en: '2–4Q (Backlog cushions near-term revenue; new orders slow first)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '数据中心终端约占总营收 85%。虽然在手订单与约 20% 存量维保可缓冲当季收入，但新建机柜液冷与配电新增订单及估值会先行承压。',
          en: 'Data centers account for ~85% of revenue. Existing backlog and ~20% service revenue cushion current quarters, but new thermal/power bookings and multiples compress first.',
        },
      },
      {
        ticker: 'VST',
        direction: 'pressured',
        magnitude: 'medium',
        first_channel: 'valuation',
        lag: { zh: '估值即时反应；存量锁价合同现金流受影响较小', en: 'Immediate valuation multiple impact; locked PPA cash flows cushioned' },
        evidence_type: 'demo_assumption',
        rationale: {
          zh: '存量居民售电及已签署的 2,176 MW Meta 存量核电 PPA 现金流相对稳健，但市场赋予独立发电股的“远期高溢价数据中心新增购电预期”会随扩建放缓而回吐。',
          en: 'Existing retail load and locked 2,176 MW operating nuclear PPA cash flows remain stable, but future AI power-demand valuation premiums face repricing.',
        },
      },
      {
        ticker: 'CEG',
        direction: 'pressured',
        magnitude: 'medium',
        first_channel: 'valuation',
        lag: { zh: '估值预期先行，存量核电长协有缓冲', en: 'Valuation multiple first; existing nuclear contracts buffered' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '存量核电运营稳健，但远期新建数据中心高溢价购电合同预期降温会压制估值倍数。',
          en: 'Operating nuclear fleet is steady, but slower hyperscaler expansion cools expectations for future premium data-center PPAs.',
        },
      },
      {
        ticker: 'META',
        direction: 'unknown',
        magnitude: 'medium',
        first_channel: 'cost',
        lag: { zh: '当季资本开支指引与广告收入预期博弈', en: 'Immediate capex vs revenue growth trade-off' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '削减资本开支在短期直接改善自由现金流并缓解折旧压力（利好成本端）。',
          en: 'Trimming capex directly boosts near-term free cash flow and eases future depreciation headwinds.',
        },
        opposing_rationale: {
          zh: '但若放慢扩建是因为 AI 商业化回报不及预期或广告景气走弱，增长估值逻辑又会受损，净方向无法单靠此情景断言。',
          en: 'However, if the slowdown reflects weak AI monetization ROI or softer ad demand, growth multiples suffer — leaving net stock direction ambiguous.',
        },
      },
      {
        ticker: '600900.SH',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'revenue',
        lag: { zh: '无直接传导', en: 'No direct transmission' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '长江电力 95% 收入来自国内大型水电上网电量，受流域来水与国内利率影响，与海外云厂商数据中心资本开支无直接关联。',
          en: 'Yangtze Power derives 95% of revenue from domestic Chinese hydro generation driven by watershed inflows and domestic yields, insulated from US hyperscaler capex.',
        },
      },
    ],
    legacy_factor_fallback: {
      factor_id: 'ai_capex',
      shock_Sign: -1,
      affirmative_limited_tickers: [
        'KO',
        'WMT',
        'COST',
        'MCD',
        'LLY',
        'UNH',
        'LMT',
        'XOM',
        '0883.HK',
        '600519.SH',
        '600900.SH',
        '601398.SH',
        '0941.HK',
        '8306.T',
        '7203.T',
        '7974.T',
        '9983.T',
        'GLD',
        'SHV',
      ],
    },
  },
  {
    id: 'asic_custom_chip_shift',
    category: 'industry_mechanism',
    name: {
      zh: '总算力预算不变，云厂商转向自研芯片（ASIC）',
      en: 'Total Capex Unchanged, Hyperscalers Shift to Custom ASICs',
    },
    short_name: { zh: '转向自研芯片', en: 'Shift to Custom ASICs' },
    ceteris_paribus: {
      zh: '假设云厂商数据中心总资本开支、机柜建设数量与总用电功率均保持不变，仅将采购份额从通用商用 GPU 转向定制自研 ASIC',
      en: 'Holding total data-center capex, rack count, and total megawatt load constant, while shifting silicon spend from merchant GPUs to custom ASICs',
    },
    shock_direction: { zh: '通用 GPU 份额被云厂商定制 ASIC 分流', en: 'Merchant GPU share shifts toward custom cloud ASICs' },
    horizon: { zh: '2–6 个季度芯片架构迭代周期', en: '2–6 quarter silicon architecture transition' },
    primary_channels: {
      zh: '通用 GPU 定价权与份额承压 → ASIC 设计商受益；机房配电散热与晶圆代工总需求保持韧性',
      en: 'Merchant GPU share & gross margin pressured → ASIC design partners benefit; rack cooling/power and wafer foundry demand remain intact',
    },
    description: {
      zh: '区分「特定芯片商的份额风险」与「全行业算力基建总需求」：只要总机柜数量和总耗电功率不变，电力与散热设备并不会机械跟随某一家芯片商同跌。',
      en: 'Separates vendor-specific GPU share risk from aggregate physical infrastructure demand: if total rack wattage stays unchanged, power and cooling do not drop with GPU share.',
    },
    target_demand_id: null,
    overrides: [
      {
        ticker: 'NVDA',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '1–3 个季度（云大客户份额分流与毛利率议价压力）', en: '1–3Q (Hyperscaler share shift & margin pressure)' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '大客户自研芯片直接替代部分通用训练/推理 GPU 采购预算，削弱单一供应商议价权。',
          en: 'In-house hyperscaler ASICs directly substitute a portion of merchant GPU orders and reduce pricing power.',
        },
      },
      {
        ticker: 'AMD',
        direction: 'pressured',
        magnitude: 'medium',
        first_channel: 'orders',
        lag: { zh: '1–3 个季度', en: '1–3Q' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '作为商用 GPU 第二供应商，云客户转向自研 ASIC 同样挤压商用加速器可寻址市场空间。',
          en: 'As a merchant GPU challenger, hyperscaler shift to internal ASICs narrows the addressable merchant accelerator pool.',
        },
      },
      {
        ticker: 'AVGO',
        direction: 'benefited',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '1–3 个季度（定制 AI 芯片与以太网交换芯片放量）', en: '1–3Q (Custom XPU & Ethernet switching ramp)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '博通是云巨头定制 AI ASIC（XPU）及高速以太网交换芯片的核心联合设计方（AI 半导体已占总营收超 50%），直接受益于自研芯片份额提升。',
          en: 'Broadcom is the premier custom AI ASIC (XPU) and Ethernet networking partner for hyperscalers, directly benefiting from custom silicon adoption.',
        },
      },
      {
        ticker: 'GOOGL',
        direction: 'benefited',
        magnitude: 'medium',
        first_channel: 'cost',
        lag: { zh: '1–4 个季度（TPU 降低单位推理算力成本）', en: '1–4Q (TPU lowers unit compute TCO)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '谷歌拥有成熟自研 TPU 体系，转向自研架构降低外部 GPU 溢价依赖并提升谷歌云算力性价比。',
          en: 'Google operates mature in-house TPU clusters, reducing reliance on external GPU margins and improving GCP unit economics.',
        },
      },
      {
        ticker: 'VRT',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'orders',
        lag: { zh: '机柜总功率不变时需求基本稳定', en: 'Stable while total rack wattage holds' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '无论是商用 GPU 机柜还是高密度自研 ASIC 机柜，只要总机柜数量与总热设计功耗不变，均需高功率配电与液冷热管理设备。',
          en: 'High-density custom ASIC racks still generate heat and require critical power and liquid cooling so long as total wattage is unchanged.',
        },
      },
      {
        ticker: 'VST',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'revenue',
        lag: { zh: '电网负荷取决于总瓦数而非芯片品牌', en: 'Grid load depends on megawatts, not chip brand' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '发电厂出售的是电力（MW/MWh），机房里运行的是英伟达 GPU 还是云厂商自研 ASIC 不改变存量购电协议与总用电负荷。',
          en: 'Power plants sell megawatts regardless of whether data center racks run merchant GPUs or custom ASICs.',
        },
      },
      {
        ticker: 'CEG',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'revenue',
        lag: { zh: '核电基荷需求取决于总机房负荷', en: 'Baseload power demand depends on total load' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '总算力机房功率不变时，清洁基荷核电需求不受芯片品牌份额切换直接冲击。',
          en: 'With total data-center wattage unchanged, baseload nuclear power demand is unaffected by silicon vendor share shifts.',
        },
      },
      {
        ticker: 'TSM',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'orders',
        lag: { zh: '先进制程代工通吃 GPU 与主流定制 ASIC', en: 'Foundry manufactures both GPUs and custom ASICs' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '主流商用 AI GPU 与云厂商定制 ASIC 绝大多数均由台积电先进制程与 CoWoS 封装代工，总晶圆需求相对稳健。',
          en: 'TSMC fabricates both merchant GPUs and leading hyperscaler custom ASICs on advanced nodes and CoWoS packaging.',
        },
      },
      {
        ticker: '8035.T',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'orders',
        lag: { zh: '晶圆厂总扩产不变时前道设备需求稳定', en: 'Front-end tool demand tracks total wafer fab capex' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '前道晶圆设备需求取决于先进制程总晶圆产能，不依赖单一芯片设计商份额。',
          en: 'Wafer fab equipment demand tracks aggregate leading-edge wafer capacity rather than single fabless vendor share.',
        },
      },
      {
        ticker: '300308.SZ',
        direction: 'unknown',
        magnitude: 'medium',
        first_channel: 'orders',
        lag: { zh: '取决于自研集群开放光模块直采 vs 专有互连比例', en: 'Depends on hyperscaler direct optics sourcing vs proprietary links' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '云厂商自研 ASIC 集群（如谷歌 TPU 集群）本身就是中际旭创 800G/1.6T 光模块的核心直采大客户，可能继续放量。',
          en: 'Hyperscaler custom ASIC clusters (such as Google TPU pods) are major direct buyers of Innolight 800G/1.6T transceivers.',
        },
        opposing_rationale: {
          zh: '但不同云厂商自研架构的拓扑结构、铜缆(AEC/DAC)与光模块配比存在差异，缺乏公开定量数据断言净增或净减。',
          en: 'However, custom cluster topologies vary in optical-to-copper ratios, leaving the net incremental delta unquantified.',
        },
      },
      {
        ticker: '6857.T',
        direction: 'unknown',
        magnitude: 'medium',
        first_channel: 'orders',
        lag: { zh: '取决于定制 ASIC 单颗测试时长与商用 GPU 差异', en: 'Depends on custom ASIC test time per die vs merchant GPUs' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '定制 AI ASIC 与配套 HBM 同样需要高性能 SoC 和存储测试机。',
          en: 'Custom AI ASICs and paired HBM stacks still require high-end SoC and memory test systems.',
        },
        opposing_rationale: {
          zh: '但英伟达超大尺寸 GPU 单颗测试时长极高，切换到部分轻量推理 ASIC 后的总机台小时数增减缺乏公开测算依据。',
          en: 'Yet ultra-large merchant GPUs command unusually long test times per chip, so net tester-hour change under lighter inference ASICs cannot be verified without die-level specs.',
        },
      },
    ],
  },
  {
    id: 'compute_up_efficiency_up',
    category: 'industry_mechanism',
    name: {
      zh: '算力需求增长，但单位算力能耗大幅下降',
      en: 'Compute Demand Rises While Energy per Token Drops Sharply',
    },
    short_name: { zh: '算力增但能耗降', en: 'Compute Up, Power/Unit Down' },
    ceteris_paribus: {
      zh: '假设模型算法优化与新一代芯片架构使每百万 Token 推理能耗显著下降，同时更低的推理成本刺激 AI 应用调用量上升',
      en: 'Algorithmic and hardware gains cut energy per million tokens, while cheaper inference stimulates higher total AI usage',
    },
    shock_direction: { zh: '推理效率跃升（未预设需求弹性与节能幅度的精确比例）', en: 'Step-change in energy efficiency without assuming exact demand elasticity' },
    horizon: { zh: '1–3 年技术普及与电网负荷重估期', en: '1–3 year efficiency adoption & load reassessment' },
    primary_channels: {
      zh: '软件应用调用量扩张；总电力与液冷需求取决于「需求增长率 vs 单位能耗降幅」孰大',
      en: 'AI application adoption expands; net power & cooling load depends on demand growth vs efficiency gain magnitude',
    },
    description: {
      zh: '当需求增长与单位能耗下降方向相反且缺少精确幅度时，总用电影响必须诚实标记为「尚无法判断」，展开双方理由而非强行猜涨跌。',
      en: 'When volume growth and unit energy savings push in opposite directions without quantified elasticities, total power impact is honestly classified as Unknown with both paths explained.',
    },
    target_demand_id: null,
    overrides: [
      {
        ticker: 'META',
        direction: 'benefited',
        magnitude: 'medium',
        first_channel: 'cost',
        lag: { zh: '1–3 个季度', en: '1–3Q' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '作为 AI 模型部署与广告推荐应用方，单位算力能耗和推理成本下降直接改善利润率并扩大用户调用规模。',
          en: 'Lower inference energy and compute cost per query directly improves margins for large-scale AI application deployers.',
        },
      },
      {
        ticker: 'MSFT',
        direction: 'benefited',
        magnitude: 'medium',
        first_channel: 'cost',
        lag: { zh: '1–3 个季度', en: '1–3Q' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '单位推理能耗下降缓解数据中心电力瓶颈，提升企业软件 Copilot 与云推理毛利率。',
          en: 'Higher energy efficiency eases data-center power bottlenecks and improves software/cloud AI gross margins.',
        },
      },
      {
        ticker: 'VST',
        direction: 'unknown',
        magnitude: 'high',
        first_channel: 'valuation',
        lag: { zh: '取决于总用电量净变化幅度', en: 'Depends on net megawatt load elasticity' },
        evidence_type: 'insufficient_data' as unknown as EvidenceType,
        rationale: {
          zh: '正向路径（杰文斯悖论）：推理成本大降促使 AI 渗透到全天候企业与消费场景，总算力增幅可能超过单卡节能幅度，总用电继续增长。',
          en: 'Upside path (Jevons effect): Cheaper inference unlocks pervasive 24/7 AI workloads whose volume growth outpaces unit power savings.',
        },
        opposing_rationale: {
          zh: '负向路径：若单位能耗降幅大于算力调用增速，云厂商将下调远期新增吉瓦(GW)级购电规划，压制独立发电股估值。缺少两者相对幅度时无法断言净方向。',
          en: 'Downside path: If efficiency gains exceed workload growth, hyperscalers scale back multi-GW power forecasts. Without relative magnitudes, net impact cannot be determined.',
        },
      },
      {
        ticker: 'CEG',
        direction: 'unknown',
        magnitude: 'high',
        first_channel: 'valuation',
        lag: { zh: '取决于远期新增负荷重估', en: 'Depends on long-term load forecast revisions' },
        evidence_type: 'pending_verification',
        rationale: {
          zh: '若总算力弹性极高，24 小时清洁基荷核电依然紧缺。',
          en: 'If total AI demand elasticity exceeds efficiency savings, 24/7 clean baseload nuclear remains scarce.',
        },
        opposing_rationale: {
          zh: '若能效提升大幅缓解电网缺电焦虑，远期核电签约溢价预期可能降温。',
          en: 'If efficiency gains ease grid scarcity fears, future PPA pricing premiums may moderate.',
        },
      },
      {
        ticker: 'VRT',
        direction: 'unknown',
        magnitude: 'medium',
        first_channel: 'orders',
        lag: { zh: '取决于单机柜热密度变化', en: 'Depends on per-rack thermal density trajectory' },
        evidence_type: 'pending_verification',
        rationale: {
          zh: '若算力需求总量大幅扩张，新建机房与机柜总数仍增长。',
          en: 'Higher total compute adoption supports continued data-center buildouts.',
        },
        opposing_rationale: {
          zh: '但若单位算力功耗显著降低，单机柜散热与配电升级斜率可能放缓，缺少具体功耗曲线时无法判断净影响。',
          en: 'However, lower watts per compute unit could moderate liquid-cooling content per workload.',
        },
      },
      {
        ticker: 'NVDA',
        direction: 'unknown',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '短期消化效率冗余 vs 中长期应用爆发', en: 'Short-term digestion vs medium-term demand expansion' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '更低推理成本加速全球企业 AI 普及，扩大中长期芯片装机基数。',
          en: 'Cheaper inference accelerates global enterprise AI adoption over the medium term.',
        },
        opposing_rationale: {
          zh: '但短期内同等业务量所需的 GPU 卡数减少，可能导致客户阶段性消化现有算力库存。',
          en: 'In the near term, fewer GPUs are needed for existing workloads, risking a temporary digestion pause.',
        },
      },
    ],
  },
  {
    id: 'regional_power_price_up',
    category: 'industry_mechanism',
    name: {
      zh: '北美热点电网区域电价上涨',
      en: 'Regional Wholesale Power Prices Rise (PJM / ERCOT)',
    },
    short_name: { zh: '区域电价上涨', en: 'Regional Power Price ↑' },
    ceteris_paribus: {
      zh: '假设美国 PJM / ERCOT 等数据中心密集电网因负荷增长快于电源并网而出现批发市场电价与容量电价上涨，其他宏观条件不变',
      en: 'Wholesale energy and capacity prices rise in data-center-heavy US grids (PJM/ERCOT) as load outpaces supply additions',
    },
    shock_direction: { zh: '北美局部电网批发电价与续约 PPA 价格上行', en: 'Higher regional wholesale & renewal PPA power prices' },
    horizon: { zh: '1–8 个季度（随套保到期滚动重定价）', en: '1–8 quarters (as hedges roll into higher curves)' },
    primary_channels: {
      zh: '未锁价发电企业毛利扩张 vs 未锁价高耗能/数据中心企业运营电费上升',
      en: 'Unhedged IPP margin expansion vs higher operating electricity cost for unhedged power buyers',
    },
    description: {
      zh: '严格区分售电方与用电方，并检查套保锁价比例与地区边界（北美局部电网涨价不等于中国水电涨价）。',
      en: 'Distinguishes power sellers from power buyers, accounting for locked PPAs/hedges and grid geography (US PJM prices do not lift Chinese hydro).',
    },
    target_demand_id: null,
    overrides: [
      {
        ticker: 'VST',
        direction: 'benefited',
        magnitude: 'high',
        first_channel: 'revenue',
        lag: { zh: '随未锁价电量及远期套保滚动兑现（已锁价 PPA 部分不立即提价）', en: 'Realized on unhedged merchant output & rolling hedges (locked PPAs fixed)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '作为 ERCOT 与 PJM 大型独立发电商，远期批发电价与容量价格上行提升未套保敞口及到期续约电量的盈利预期（已按固定价锁定的长期 PPA 则按合同价执行）。',
          en: 'As a major ERCOT/PJM merchant generator, higher forward power and capacity curves lift unhedged and renewal earnings (while fixed-price PPA volumes remain at contract rates).',
        },
      },
      {
        ticker: 'CEG',
        direction: 'benefited',
        magnitude: 'high',
        first_channel: 'revenue',
        lag: { zh: '随商业核电续约与市场化电量兑现', en: 'Realized across uncontracted merchant nuclear output' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '美国最大商业核电运营商，区域基荷电价与容量价格上行直接利好未锁定长协的市场化电量与后续签约议价。',
          en: 'Largest US merchant nuclear operator; higher regional baseload and capacity prices benefit open output and future PPA negotiations.',
        },
      },
      {
        ticker: 'META',
        direction: 'pressured',
        magnitude: 'low',
        first_channel: 'cost',
        lag: { zh: '新增机房运营成本上升，存量已签 2,176 MW PPA 有锁价保护', en: 'Higher opex on unhedged new load; 2,176 MW PPA provides partial hedge' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '作为大型数据中心用电采购方，已签长期 PPA 可锁定部分基荷电价，但未锁定及新增扩建机房面临更高的电力运营与签约成本。',
          en: 'Locked PPAs buffer covered baseload, but incremental unhedged data-center expansion faces higher electricity operating costs.',
        },
      },
      {
        ticker: 'AMZN',
        direction: 'pressured',
        magnitude: 'low',
        first_channel: 'cost',
        lag: { zh: 'AWS 未锁价区域运营电费上升', en: 'Higher unhedged AWS regional power costs' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: 'AWS 在北美拥有庞大数据中心集群，局部电网涨价推高未锁价电力成本（部分可通过云服务定价与长协消化）。',
          en: 'Higher wholesale power prices raise unhedged AWS facility operating costs, partially mitigated by existing PPAs.',
        },
      },
      {
        ticker: '600900.SH',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'revenue',
        lag: { zh: '跨国电网物理隔离', en: 'Physically isolated national power grids' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '中国水电上网电价与北美 PJM/ERCOT 电网物理隔离、毫无传导，充分说明不能把整个公用事业行业统一贴上同一电力标签。',
          en: 'Chinese domestic hydro tariffs are physically and regulatorily isolated from North American wholesale power grids.',
        },
      },
    ],
  },
  {
    id: 'grid_interconnection_delay',
    category: 'industry_mechanism',
    name: {
      zh: '电网并网排期与高压变压器交付延误',
      en: 'Grid Interconnection Queues & Transformer Delivery Delays',
    },
    short_name: { zh: '电网并网延误', en: 'Grid Queue Delay' },
    ceteris_paribus: {
      zh: '假设云厂商算力终端需求并未取消，但受制于输变电审批、并网排队与高压变压器短缺，新建大型机房通电投产时间推迟 6–18 个月',
      en: 'End AI demand is not cancelled, but transmission queues and transformer shortages delay new hyperscale facility energization by 6–18 months',
    },
    shock_direction: { zh: '新建机房与新增电源并网交付节点顺延（项目延迟而非永久取消）', en: 'Schedule slippage on new grid connections (delay, not permanent cancellation)' },
    horizon: { zh: '2–6 个季度交付错期窗口', en: '2–6 quarter delivery timing shift' },
    primary_channels: {
      zh: '新建机房末端配电/液冷与机柜装机收入确认顺延；已并网存量电厂稀缺性反而上升',
      en: 'New facility rack/cooling delivery pushed right; already-interconnected incumbent plants gain scarcity value',
    },
    description: {
      zh: '参考 IEA 对电网排队瓶颈的分析，区分「项目顺延 vs 永久取消」以及「新并网工程 vs 已并网存量电源」。',
      en: 'Informed by IEA grid-bottleneck analysis, distinguishes project delays from cancellations and new interconnections from already-connected incumbent baseload.',
    },
    target_demand_id: null,
    overrides: [
      {
        ticker: 'VRT',
        direction: 'pressured',
        magnitude: 'medium',
        first_channel: 'revenue',
        lag: { zh: '2–4 个季度交付排期顺延', en: '2–4Q shipment & revenue recognition deferral' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '新建数据中心土建与高压变电并网延误，会导致机房内部精密配电与液冷设备的现场交付及收入确认节点向后推迟（订单未取消但当期增速放缓）。',
          en: 'Delayed utility energization pushes back on-site commissioning and revenue recognition for room/rack cooling and power gear.',
        },
      },
      {
        ticker: 'ETN',
        direction: 'unknown',
        magnitude: 'medium',
        first_channel: 'orders',
        lag: { zh: '在手订单极度饱满 vs 产能交付瓶颈', en: 'Record backlog vs physical capacity bottleneck' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '电网变压器与中高压电气设备短缺使伊顿电气业务具备极强定价权和超长在手订单能见度。',
          en: 'Transformer and electrical switchgear scarcity gives Eaton strong pricing power and multi-year backlog visibility.',
        },
        opposing_rationale: {
          zh: '但若现场并网审批卡壳或自身扩产受限，短期出货量增速同样受物理交付上限约束。',
          en: 'However, permitting bottlenecks and physical manufacturing capacity cap near-term shipment acceleration.',
        },
      },
      {
        ticker: 'VST',
        direction: 'unknown',
        magnitude: 'medium',
        first_channel: 'valuation',
        lag: { zh: '存量并网电厂稀缺溢价 vs 新增扩容并网延后', en: 'Incumbent connected plant scarcity vs new build delay' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '正向路径：新建电源并网越慢，Vistra 已在网运行的存量核电（如 2,176 MW 现役机组）与燃气机组的「即插即用」稀缺价值越高。',
          en: 'Upside path: Longer queues for new generation make Vistra’s already-interconnected operating nuclear and gas fleet more scarce and valuable.',
        },
        opposing_rationale: {
          zh: '负向路径：新数据中心负荷通电延迟及 433 MW 扩容工程审批周期拉长，可能推迟远期增量电量兑现节奏。',
          en: 'Downside path: Slower data-center load hookups and longer permitting for uprates can defer incremental volume realization.',
        },
      },
      {
        ticker: 'NVDA',
        direction: 'pressured',
        magnitude: 'medium',
        first_channel: 'orders',
        lag: { zh: '1–3 个季度（机房通电滞后限制服务器上架速度）', en: '1–3Q (Power shell readiness gates server cluster installation)' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '若云厂商已买到芯片却缺乏通电机房上架（“有卡无电”），短期服务器拉货节奏被迫顺延以匹配机房交付进度。',
          en: 'When hyperscalers face power-shell delays ("GPUs waiting on megawatts"), near-term cluster shipments can be paced to match facility readiness.',
        },
      },
    ],
  },
  {
    id: 'ev_brand_share_shift',
    category: 'industry_mechanism',
    name: {
      zh: '车市总销量不变，份额向高性价比中国新能源品牌转移',
      en: 'Auto Total Volume Unchanged, Share Shifts to Chinese EV Brands',
    },
    short_name: { zh: '车企份额转移', en: 'EV Brand Share Shift' },
    ceteris_paribus: {
      zh: '假设全球乘用车总销量与宏观经济稳定，仅终端消费者在同价位段更多转向比亚迪、小米等中国新能源车型',
      en: 'Holding global auto volume and macro growth constant while buyers shift share toward BYD and Xiaomi EV models',
    },
    shock_direction: { zh: '品牌间存量市场份额重分配', en: 'Brand-level market share reallocation' },
    horizon: { zh: '1–4 个季度车型竞争周期', en: '1–4 quarter model cycle' },
    primary_channels: {
      zh: '份额获益方出货与规模效应提升 ↔ 份额流失方降价促销、毛利率承压',
      en: 'Share winners gain volume & operating leverage ↔ share losers cut prices and compress margins',
    },
    description: {
      zh: '与「车市总体萎缩」对照：只有在总盘子不变的纯份额转移情景下，竞争对手才呈现一正一负的替代方向。',
      en: 'Contrasted with Auto Market Contraction: rival automakers move in opposite directions ONLY under pure market-share shifts at constant industry volume.',
    },
    target_demand_id: null,
    overrides: [
      {
        ticker: '002594.SZ',
        direction: 'benefited',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '即时至 1–2 个季度', en: 'Immediate to 1–2Q' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '汽车及相关产品占营收约 80%，国内外份额提升直接带动销量与垂直一体化规模效应。',
          en: 'Autos represent ~80% of revenue; domestic and export share gains directly lift volume and scale economics.',
        },
      },
      {
        ticker: '1810.HK',
        direction: 'benefited',
        magnitude: 'medium',
        first_channel: 'orders',
        lag: { zh: '1–2 个季度', en: '1–2Q' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '智能电动汽车占营收已升至约 22%，新品竞争力强劲直接受益于本土高端新能源份额扩张。',
          en: 'Smart EV segment (~22% of revenue) benefits directly from domestic EV share capture.',
        },
      },
      {
        ticker: '300750.SZ',
        direction: 'benefited',
        magnitude: 'medium',
        first_channel: 'orders',
        lag: { zh: '1–2 个季度', en: '1–2Q' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '国内主流自主新能源品牌大多搭载宁德时代动力电池，中国品牌全球份额上升带动装机量增长。',
          en: 'CATL supplies batteries across leading Chinese EV brands, gaining shipment volume as Chinese EV share rises.',
        },
      },
      {
        ticker: 'TSLA',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'revenue',
        lag: { zh: '即时至 1–2 个季度（交付量与单车毛利率承压）', en: 'Immediate to 1–2Q (Delivery & auto gross margin pressure)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '汽车业务占总营收约 73%，在中国及欧洲市场面临同价位自主新能源车型激烈分流与价格竞争。',
          en: 'Automotive is ~73% of revenue; faces direct volume and pricing competition in China and Europe.',
        },
      },
      {
        ticker: '7203.T',
        direction: 'pressured',
        magnitude: 'medium',
        first_channel: 'revenue',
        lag: { zh: '1–4 个季度（东南亚与中国合资燃油/混动份额承压）', en: '1–4Q (China JV & SEA share pressure)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '汽车业务占营收约 90%，中国新能源车在亚洲及新兴市场加速渗透挤压传统燃油车份额。',
          en: 'Autos represent ~90% of revenue; Chinese EV exports compete directly in China and Southeast Asia.',
        },
      },
    ],
  },
  {
    id: 'auto_market_contraction',
    category: 'industry_mechanism',
    name: {
      zh: '全球车市总体萎缩（耐用消费走弱）',
      en: 'Global Auto Market Contraction (Durable Demand Slump)',
    },
    short_name: { zh: '车市总体萎缩', en: 'Auto Market Slump' },
    ceteris_paribus: {
      zh: '假设居民消费意愿下降、车贷负担偏重或购车补贴退坡，导致全球乘用车总销量下滑并引发全行业促销清库',
      en: 'Weaker household confidence, tight auto credit, or subsidy rollbacks shrink global light-vehicle sales and trigger industry-wide discounting',
    },
    shock_direction: { zh: '乘用车总需求萎缩与全行业价格战', en: 'Industry-wide vehicle demand contraction & discounting' },
    horizon: { zh: '2–6 个季度耐用消费下行期', en: '2–6 quarter durable-goods downturn' },
    primary_channels: {
      zh: '整车厂销量下滑与降价清库 → 产能利用率下降 → 上游动力电池排产与压价传导',
      en: 'Lower OEM deliveries & price cuts → lower plant utilization → upstream battery order & pricing pressure',
    },
    description: {
      zh: '证明产品替代品不等于投资对冲：当车市总需求萎缩时，特斯拉、比亚迪、丰田与上游电池厂会因共同需求下滑而同时承压。',
      en: 'Proves product substitutes are NOT automatic hedges: when aggregate auto demand shrinks, Tesla, BYD, Toyota, and battery suppliers face joint headwinds together.',
    },
    target_demand_id: null,
    overrides: [
      {
        ticker: 'TSLA',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '即时至 1–2 个季度', en: 'Immediate to 1–2Q' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '汽车销售占营收约 73%，可选大额消费收缩与行业降价会同步压缩交付量与整车毛利率。',
          en: 'Automotive (~73% of revenue) faces simultaneous volume and margin compression during big-ticket consumer downturns.',
        },
      },
      {
        ticker: '002594.SZ',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '即时至 1–2 个季度', en: 'Immediate to 1–2Q' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '汽车及相关产品占营收约 80%，尽管具备成本优势，全行业需求萎缩与价格战仍会压低单车盈利与销量增速。',
          en: 'Autos (~80% of revenue) still face per-vehicle margin and volume headwinds when aggregate auto demand contracts.',
        },
      },
      {
        ticker: '7203.T',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '1–2 个季度', en: '1–2Q' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '全球最大车企之一（汽车占 90%），全球乘用车景气度下滑直接拖累销量与汽车金融资产质量。',
          en: 'Global auto downturn directly weighs on vehicle deliveries (90% of revenue) and auto finance credit quality.',
        },
      },
      {
        ticker: '300750.SZ',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'orders',
        lag: { zh: '1–2 个季度（整车去库存向上游电芯传导）', en: '1–2Q (OEM destocking transmits upstream to battery cells)' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '动力电池系统占营收约 70%，整车厂减产去库存会放大上游电池排产波动并引发车企压价。',
          en: 'EV batteries (~70% of revenue) face order destocking and OEM pricing pressure when vehicle sales slow.',
        },
      },
      {
        ticker: '1810.HK',
        direction: 'pressured',
        magnitude: 'medium',
        first_channel: 'orders',
        lag: { zh: '1–2 个季度', en: '1–2Q' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '智能汽车业务（占 22%）面临车市整体价格竞争压力。',
          en: 'Smart EV business (~22% of revenue) faces tougher industry pricing during auto market contractions.',
        },
      },
    ],
  },

  // Upgraded Macro Scenarios preserving all original macro dimensions cleanly
  {
    id: 'us_rates_high',
    category: 'macro_shock',
    name: { zh: '美债长端利率飙升 / 维持高利率', en: 'US Long-End Yields Spike / Higher for Longer' },
    short_name: { zh: '美债利率上行', en: 'US Yields Spike' },
    ceteris_paribus: {
      zh: '假设通胀黏性或财政发债推升无风险利率，经济增长尚未立即崩塌',
      en: 'Sticky inflation or Treasury supply lifts risk-free yields without an immediate growth collapse',
    },
    shock_direction: { zh: '10Y/20Y 美债收益率上行', en: 'Higher 10Y/20Y Treasury yields' },
    horizon: { zh: '即时久期重定价至 1–4 个季度融资成本传导', en: 'Immediate duration repricing to 1–4Q financing impact' },
    primary_channels: {
      zh: '长久期债券与高估值成长股折现率上升承压 ↔ 商业银行净息差与短债票息受益',
      en: 'Long-duration bonds & high-multiple growth compress ↔ bank net interest margins & T-bill yields benefit',
    },
    description: {
      zh: '检验组合在无风险折现率上行时的久期暴露：长债 TLT 与高估值未盈利科技股承压，日美大型银行与短债 SHV 相对受益。',
      en: 'Tests portfolio duration sensitivity: long Treasuries (TLT) and high-duration tech face valuation pressure while banks and short T-bills (SHV) benefit.',
    },
    target_demand_id: null,
    overrides: [],
    legacy_factor_fallback: {
      factor_id: 'us_rates',
      shock_Sign: 1,
      affirmative_limited_tickers: ['WMT', 'COST', 'MCD', 'UNH', 'LMT', 'XOM', '0883.HK', '0941.HK'],
    },
  },
  {
    id: 'jpy_sharp_rally',
    category: 'macro_shock',
    name: { zh: '日元急升 / 套息交易平仓（企业经营端）', en: 'Sharp JPY Rally / Carry-Trade Unwind (Operating Channel)' },
    short_name: { zh: '日元急升冲击', en: 'Sharp JPY Rally' },
    ceteris_paribus: {
      zh: '假设日美利差收窄引发日元快速升值（注：此处衡量企业经营利润与套息流动性影响，与投资人本位币换算损益分开展示）',
      en: 'Narrowing US-Japan rate differentials trigger a sharp JPY rally (measures corporate operating & carry-liquidity impact, distinct from investor base-currency translation)',
    },
    shock_direction: { zh: '日元兑美元快速升值', en: 'Rapid JPY appreciation vs USD' },
    horizon: { zh: '即时汇率与流动性冲击至 1–2 个季度财报折算', en: 'Immediate FX/carry shock to 1–2Q earnings translation' },
    primary_channels: {
      zh: '日本出口车企/设备商日元计价利润率受挤压；海外收入占比高的美股跨国消费股反而受益于弱美元折算',
      en: 'Japanese exporters face yen margin compression; US multinationals with large overseas sales benefit from weaker USD translation',
    },
    description: {
      zh: '区分企业经营汇率敞口与持仓计价币种：丰田等日本出口商高度依赖弱日元，而美股本土内需公用事业并不因日元升值而损失美元营业收入。',
      en: 'Separates corporate operating FX sensitivity from investor base-currency translation: Japanese exporters suffer yen margin compression, whereas domestic US utilities do not lose USD revenue.',
    },
    target_demand_id: null,
    overrides: [
      {
        ticker: '7203.T',
        direction: 'pressured',
        magnitude: 'high',
        first_channel: 'revenue',
        lag: { zh: '当季海外收入折算日元立刻缩水', en: 'Immediate yen revenue & operating profit compression' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '丰田大量产能位于日本、销往北美及全球，日元急升直接压缩出口营业利润率。',
          en: 'Toyota exports heavily from Japan; a stronger yen directly reduces yen-translated overseas operating profit.',
        },
      },
      {
        ticker: '6857.T',
        direction: 'pressured',
        magnitude: 'medium',
        first_channel: 'revenue',
        lag: { zh: '海外营收占 99.4%，日元升值折算承压', en: '99.4% overseas sales face yen translation headwind' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '爱德万海外收入占比高达 99.4%，日元走强对日元口径财报收入与毛利率形成逆风。',
          en: 'With 99.4% overseas revenue, yen appreciation creates a direct translation headwind for JPY earnings.',
        },
      },
      {
        ticker: '8035.T',
        direction: 'pressured',
        magnitude: 'medium',
        first_channel: 'revenue',
        lag: { zh: '出口设备折算与海外竞争报价影响', en: 'Export equipment JPY translation impact' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '半导体设备主要出口海外晶圆厂，日元快速升值压低日元计价收入。',
          en: 'Semiconductor equipment is predominantly exported from Japan, facing JPY translation headwinds.',
        },
      },
      {
        ticker: 'VST',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'revenue',
        lag: { zh: '美国本土发电与售电，无日元经营敞口', en: '100% US domestic power operations; zero JPY operating exposure' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: 'Vistra 为美国本土发电与零售电力企业，营业收入与燃料成本均为美元（注：若投资人以日元或人民币为本位币，汇率换算损益在跨市场汇率栏单独计算，不混同于企业经营风险）。',
          en: 'Vistra generates and sells power domestically in USD (investor base-currency translation is tracked separately from corporate operating FX).',
        },
      },
      {
        ticker: 'CEG',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'revenue',
        lag: { zh: '美国本土核电运营', en: 'US domestic nuclear operations' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '美国本土核电业务无日元经营敞口。',
          en: 'Domestic US nuclear generation has no direct JPY operating exposure.',
        },
      },
      {
        ticker: 'WMT',
        direction: 'limited',
        magnitude: 'low',
        first_channel: 'revenue',
        lag: { zh: '以美国本土必选零售为主', en: 'Primarily US domestic staples retail' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '沃尔玛近七成收入来自美国本土必选消费，弱美元对其国际业务折算甚至偏正面，经营端不受日元升值冲击。',
          en: 'Walmart is ~68% US domestic retail, and a weaker USD modestly helps international revenue translation.',
        },
      },
      {
        ticker: 'KO',
        direction: 'benefited',
        magnitude: 'medium',
        first_channel: 'revenue',
        lag: { zh: '海外营收占比高，弱美元利好美元财报折算', en: 'Large overseas revenue benefits from weaker USD translation' },
        evidence_type: 'disclosed_fact',
        rationale: {
          zh: '可口可乐海外收入占比高，美元走弱使非美货币收入折算为更多美元。',
          en: 'Coca-Cola derives extensive revenue outside the US; a weaker USD boosts USD-reported earnings.',
        },
      },
      {
        ticker: 'GLD',
        direction: 'benefited',
        magnitude: 'medium',
        first_channel: 'valuation',
        lag: { zh: '美元走弱通常提振美元计价金价', en: 'Weaker USD typically supports USD gold prices' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '以美元计价的国际金价在美元走弱周期通常受到支撑。',
          en: 'USD-denominated gold typically benefits when the US dollar weakens.',
        },
      },
      {
        ticker: '8306.T',
        direction: 'benefited',
        magnitude: 'medium',
        first_channel: 'revenue',
        lag: { zh: '伴随日本加息预期，本土净息差扩张', en: 'Accompanying BoJ rate hikes expand domestic NIM' },
        evidence_type: 'analyst_inference',
        rationale: {
          zh: '日元急升往往伴随日本央行加息，利好三菱 UFJ 日本本土存贷利差修复。',
          en: 'JPY rallies driven by BoJ tightening expand MUFG domestic yen lending margins.',
        },
      },
    ],
  },
  {
    id: 'oil_spike_40',
    category: 'macro_shock',
    name: { zh: '国际油价暴涨 40%', en: 'International Crude Oil Surges 40%' },
    short_name: { zh: '油价大涨 40%', en: 'Crude Oil +40%' },
    ceteris_paribus: {
      zh: '假设供给冲击推升原油价格大涨 40%，短期总需求尚未全面衰退',
      en: 'Supply shock drives a 40% surge in crude oil prices prior to a full demand recession',
    },
    shock_direction: { zh: '布伦特/WTI 原油价格大幅上行', en: 'Sharp spike in Brent/WTI crude prices' },
    horizon: { zh: '即时大宗重定价至 1–3 个季度运输及消费成本挤压', en: 'Immediate commodity repricing to 1–3Q fuel/freight cost squeeze' },
    primary_channels: {
      zh: '上游油气开采盈利大增 ↔ 物流零售燃料成本上升、传统燃油车使用成本上升',
      en: 'Upstream oil & gas cash flows surge ↔ freight/retail fuel costs rise and ICE driving costs increase',
    },
    description: {
      zh: '上游油气（XOM、中海油、商社）直接受益，依赖全球物流与居民可支配收入的零售消费受挤压。',
      en: 'Upstream oil producers (XOM, CNOOC, trading houses) benefit directly while fuel-intensive retail and ICE consumers face cost pressure.',
    },
    target_demand_id: null,
    overrides: [],
    legacy_factor_fallback: {
      factor_id: 'oil_price',
      shock_Sign: 1,
      affirmative_limited_tickers: ['LLY', 'UNH', '0941.HK', '600900.SH', '601398.SH', 'SHV', '0700.HK'],
    },
  },
  {
    id: 'global_recession',
    category: 'macro_shock',
    name: { zh: '全球经济陷入衰退', en: 'Global Economic Recession' },
    short_name: { zh: '全球经济衰退', en: 'Global Recession' },
    ceteris_paribus: {
      zh: '假设欧美及主要经济体企业盈利与居民需求全面收缩，央行转向降息避险',
      en: 'Broad contraction in global corporate earnings and consumer demand accompanied by flight-to-safety rate cuts',
    },
    shock_direction: { zh: '全球总需求收缩、避险情绪升温', en: 'Broad global demand contraction & flight to safety' },
    horizon: { zh: '2–6 个季度盈利下修周期', en: '2–6 quarter earnings downgrade cycle' },
    primary_channels: {
      zh: '顺周期工业/金融/可选消费/芯片需求承压 ↔ 长久期国债、黄金、必选刚需与公用事业相对抗跌或受益',
      en: 'Cyclicals, financials, discretionary & semis face demand cuts ↔ Treasuries, gold & staples act as defensive buffers',
    },
    description: {
      zh: '系统性需求衰退测试：检验组合内看似分散的顺周期股票是否会同步下挫，以及长债/黄金/防御资产的缓冲覆盖度。',
      en: 'Systemic demand contraction test: checks how cyclical equities decline together versus defensive bond, gold, and staple buffers.',
    },
    target_demand_id: null,
    overrides: [],
    legacy_factor_fallback: {
      factor_id: 'recession',
      shock_Sign: 1,
      affirmative_limited_tickers: ['LLY', 'CEG', '601398.SH', '7974.T'],
    },
  },
  {
    id: 'geopolitics_export_control',
    category: 'macro_shock',
    name: { zh: '地缘冲突与半导体出口管制升级', en: 'Geopolitical Escalation & Tighter Chip Export Controls' },
    short_name: { zh: '地缘与管制升级', en: 'Geopolitics & Controls ↑' },
    ceteris_paribus: {
      zh: '假设跨境先进芯片、设备与关键技术贸易限制进一步收紧，地区安全预算增加',
      en: 'Tighter cross-border restrictions on advanced chips and fab tools alongside rising defense budgets',
    },
    shock_direction: { zh: '出口管制收紧与地缘摩擦升温', en: 'Stricter export controls & geopolitical friction' },
    horizon: { zh: '即时合规限制至 1–3 年供应链重构', en: 'Immediate compliance restriction to 1–3 year supply-chain re-routing' },
    primary_channels: {
      zh: '跨国半导体供应链合规受限 ↔ 军工国防、黄金避险与本土自主替代需求强化',
      en: 'Cross-border semiconductor supply chains face restrictions ↔ defense, gold & domestic self-reliance gain support',
    },
    description: {
      zh: '跨国芯片与设备链（台积电、英伟达、东京电子、中际旭创）受跨境限制影响，而军工（LMT）、黄金（GLD）与国产晶圆代工（中芯国际）方向不同。',
      en: 'Cross-border semiconductor chains face compliance headwinds while defense (LMT), gold (GLD), and domestic foundry substitution (SMIC) move differently.',
    },
    target_demand_id: null,
    overrides: [],
    legacy_factor_fallback: {
      factor_id: 'geopolitics',
      shock_Sign: 1,
      affirmative_limited_tickers: ['WMT', 'COST', 'KO', 'MCD', 'LLY', 'UNH', 'VST', 'CEG', '600900.SH', '0941.HK', 'SHV'],
    },
  },
  {
    id: 'cn_demand_stimulus',
    category: 'macro_shock',
    name: { zh: '中国内需复苏与稳增长政策发力', en: 'China Domestic Demand Recovery & Policy Stimulus' },
    short_name: { zh: '中国内需复苏', en: 'China Demand Recovery' },
    ceteris_paribus: {
      zh: '假设国内消费刺激与内需稳增长政策显效，居民消费与企业活动回暖',
      en: 'Effective Chinese consumer and growth stimulus lifts household spending and domestic business activity',
    },
    shock_direction: { zh: '大中华区消费与内需景气度回升', en: 'Rebound in Greater China consumer & industrial demand' },
    horizon: { zh: '1–4 个季度盈利修复期', en: '1–4 quarter domestic demand recovery' },
    primary_channels: {
      zh: 'A股/港股内需消费与互联网广告直接受益，同时外溢至大中华区占比高的跨国消费/工业品牌（苹果、优衣库、自由港）',
      en: 'A-share/HK consumer & internet leaders benefit directly, spilling over to multinationals with high China revenue (Apple, Uniqlo, Freeport)',
    },
    description: {
      zh: '追踪中国内需复苏如何同时驱动 A 股白酒/新能源、港股互联网以及日股优衣库、美股苹果和铜矿。',
      en: 'Tracks how Chinese domestic recovery lifts A-share/HK leaders alongside Uniqlo, Apple, and global copper miners.',
    },
    target_demand_id: null,
    overrides: [],
    legacy_factor_fallback: {
      factor_id: 'cn_demand',
      shock_Sign: 1,
      affirmative_limited_tickers: ['VST', 'CEG', 'UNH', 'LMT', 'WMT', 'COST', 'SHV', 'TLT', 'GLD'],
    },
  },
];

// ETF Look-Through Disclosures (P2.11)
const etfDisclosures = {
  GLD: {
    ticker: 'GLD',
    name: { zh: 'SPDR 黄金 ETF', en: 'SPDR Gold Shares ETF' },
    asset_class: { zh: '实物贵金属（大宗商品）', en: 'Physical Precious Metals (Commodities)' },
    as_of: '2026-11-30',
    source: { zh: 'SPDR 官方基金持仓说明书（100% 伦敦金库实物金条）', en: 'SPDR Official Prospectus (100% Allocated Physical Gold Bullion)' },
    is_complete: true,
    constituents: [
      {
        ticker: 'ASSET:GOLD_BULLION',
        name: { zh: '伦敦金库实物黄金', en: 'Allocated Physical Gold Bullion' },
        weight: 1.0,
        market: { zh: '全球大宗商品', en: 'Global Commodities' },
        sector: { zh: '实物黄金', en: 'Physical Gold' },
      },
    ],
  },
  TLT: {
    ticker: 'TLT',
    name: { zh: 'iShares 20年期以上美国国债 ETF', en: 'iShares 20+ Year Treasury Bond ETF' },
    asset_class: { zh: '主权长期固定收益（美国国债）', en: 'Long-Duration Sovereign Fixed Income (US Treasuries)' },
    as_of: '2026-11-30',
    source: { zh: 'BlackRock iShares 官方持仓披露（剩余期限 > 20 年美国财政部国债篮子）', en: 'BlackRock iShares Holdings Disclosure (US Treasury Bonds >20Y Maturity)' },
    is_complete: true,
    constituents: [
      {
        ticker: 'ASSET:UST_20Y_PLUS',
        name: { zh: '20年期以上美国财政部国债篮子', en: 'US Treasury Bonds (20+ Year Maturity Basket)' },
        weight: 0.995,
        market: { zh: '美国国债市场', en: 'US Treasury Market' },
        sector: { zh: '主权长债', en: 'Sovereign Long Bonds' },
      },
      {
        ticker: 'ASSET:USD_CASH_COLLATERAL',
        name: { zh: '美元现金及应计利息', en: 'USD Cash & Accrued Interest' },
        weight: 0.005,
        market: { zh: '美元货币市场', en: 'USD Money Market' },
        sector: { zh: '现金等价物', en: 'Cash Equivalents' },
      },
    ],
  },
  SHV: {
    ticker: 'SHV',
    name: { zh: 'iShares 短期美国国债 ETF', en: 'iShares Short Treasury Bond ETF' },
    asset_class: { zh: '短久期现金等价物（1 年内美国国债）', en: 'Short-Duration Cash Equivalents (≤1Y US Treasury Bills)' },
    as_of: '2026-11-30',
    source: { zh: 'BlackRock iShares 官方持仓披露（剩余期限 ≤ 1 年美国国库券）', en: 'BlackRock iShares Holdings Disclosure (US Treasury Bills ≤1Y Maturity)' },
    is_complete: true,
    constituents: [
      {
        ticker: 'ASSET:UST_0_1Y',
        name: { zh: '1年期以内美国国库券篮子', en: 'US Treasury Bills (≤1 Year Maturity Basket)' },
        weight: 1.0,
        market: { zh: '美国货币市场', en: 'US Money Market' },
        sector: { zh: '现金等价物', en: 'Cash Equivalents' },
      },
    ],
  },
};

// Validation checks (zero orphan IDs, zero duplicate IDs, share bounds [0, 1.01])
const validTickers = new Set(Object.keys(rawUniverse.reference_stocks));
const seenRelIds = new Set<string>();
for (const rel of economicRelations) {
  if (seenRelIds.has(rel.id)) throw new Error(`Duplicate relation id: ${rel.id}`);
  seenRelIds.add(rel.id);
  if (!validTickers.has(rel.source)) throw new Error(`Orphan relation source: ${rel.source}`);
  if (!validTickers.has(rel.target)) throw new Error(`Orphan relation target: ${rel.target}`);
}

const seenSegIds = new Set<string>();
let auditedSegTotal = 0;
let verifiedSegCount = 0;
let pendingSegCount = 0;
let profitBasisSegCount = 0;

for (const [ticker, segs] of Object.entries(segmentsByTicker)) {
  if (!validTickers.has(ticker)) throw new Error(`Orphan segment ticker: ${ticker}`);
  const sumShare = segs.reduce((s, x) => s + x.share, 0);
  if (sumShare < 0.98 || sumShare > 1.02) {
    throw new Error(`Segment share sum out of bounds for ${ticker}: ${sumShare}`);
  }
  for (const seg of segs) {
    if (seenSegIds.has(seg.id)) throw new Error(`Duplicate segment id: ${seg.id}`);
    seenSegIds.add(seg.id);
    auditedSegTotal++;
    if (seg.evidence_type === 'disclosed_fact') verifiedSegCount++;
    if (seg.evidence_type === 'pending_verification') pendingSegCount++;
    if (seg.accounting_basis === 'profit') profitBasisSegCount++;
    for (const da of seg.demand_attributions) {
      if (da.attributable_share !== null && (da.attributable_share < 0 || da.attributable_share > 1)) {
        throw new Error(`Invalid attributable_share on ${seg.id}`);
      }
    }
  }
}

const seenScenarioIds = new Set<string>();
for (const sc of scenarios) {
  if (seenScenarioIds.has(sc.id)) throw new Error(`Duplicate scenario id: ${sc.id}`);
  seenScenarioIds.add(sc.id);
  for (const ov of sc.overrides) {
    if (!validTickers.has(ov.ticker)) {
      throw new Error(`Orphan scenario override ticker ${ov.ticker} in ${sc.id}`);
    }
  }
}

// ============================================================================
// Reusable Economic Drivers & Company -> Business -> Driver Exposures (Section 七)
// ============================================================================

const economicDrivers = [
  {
    id: 'ai_datacenter_capex',
    name: { zh: '全球 AI 数据中心资本开支', en: 'Global AI Data Center Capex' },
    description: {
      zh: '头部云厂商与大模型公司新建 GPU/ASIC 算力集群、高速光互连及高功率机柜的资本开支周期',
      en: 'Hyperscale and frontier-AI capex cycle across compute clusters, optical interconnects, and high-density racks',
    },
    typical_region: { zh: '北美及全球云区域', en: 'North America & Global Cloud Regions' },
    typical_horizon: { zh: '1–4 个季度（订单先行，机电与电力滞后）', en: '1–4 quarters (orders first, rack & power lag)' },
  },
  {
    id: 'regional_power_demand',
    name: { zh: '北美热点电网增量负荷与批发电力', en: 'US Regional Grid Load & Wholesale Power' },
    description: {
      zh: 'PJM / ERCOT 等数据中心密集电网的新增电力负荷、基荷核电长协与批发远期电价波动',
      en: 'Incremental data-center power load, baseload nuclear PPAs, and wholesale forward power curves in PJM/ERCOT',
    },
    typical_region: { zh: '美国 PJM / ERCOT 电网', en: 'US PJM / ERCOT Regional Grids' },
    typical_horizon: { zh: '1–5 年购电协议与并网周期', en: '1–5 year PPA & grid interconnection cycle' },
  },
  {
    id: 'global_ev_demand',
    name: { zh: '全球新能源汽车终端需求与价格战', en: 'Global EV Retail Demand & Pricing Cycle' },
    description: {
      zh: '全球乘用车电动化渗透率、购车融资利率及主要车企间价格竞争',
      en: 'Global EV adoption volume, auto financing rates, and OEM price competition across major markets',
    },
    typical_region: { zh: '中国、欧洲与北美乘用车市场', en: 'China, Europe & North America Auto Markets' },
    typical_horizon: { zh: '季度销量与年度车型换代周期', en: 'Quarterly deliveries & annual model cycles' },
  },
  {
    id: 'china_domestic_consumption',
    name: { zh: '大中华区居民消费与内需政策', en: 'Greater China Household Consumption & Policy' },
    description: {
      zh: '中国居民可选消费、平台电商GMV、高端消费品及内需刺激政策预期',
      en: 'Chinese household spending, e-commerce GMV, premium staples, and domestic policy stimulus',
    },
    typical_region: { zh: '中国内地及港澳地区', en: 'Mainland China & Hong Kong' },
    typical_horizon: { zh: '2–6 个季度宏观与消费周期', en: '2–6 quarter macro & consumer cycle' },
  },
  {
    id: 'us_consumer_ads',
    name: { zh: '北美居民消费与企业数字广告预算', en: 'US Consumer Spending & Digital Ad Budgets' },
    description: {
      zh: '美国居民零售支出、电商活跃度与品牌数字广告投放意愿',
      en: 'US household retail spending, e-commerce volume, and enterprise digital ad budgets',
    },
    typical_region: { zh: '北美及全球主要消费市场', en: 'North America & Global Consumer Markets' },
    typical_horizon: { zh: '1–4 个季度广告与零售周期', en: '1–4 quarter ad & retail cycle' },
  },
  {
    id: 'us_treasury_duration',
    name: { zh: '美元无风险利率与长久期估值折现', en: 'US Treasury Yields & Duration Repricing' },
    description: {
      zh: '长端国债收益率上行或回落对债券价格、银行息差及高估值长久期资产的直接影响',
      en: 'Long-end yield shifts affecting sovereign bond prices, bank net interest margins, and long-duration growth multiples',
    },
    typical_region: { zh: '全球美元定价资产', en: 'Global USD-Priced Assets' },
    typical_horizon: { zh: '1–8 个季度货币政策周期', en: '1–8 quarter monetary policy cycle' },
  },
  {
    id: 'jpy_export_fx',
    name: { zh: '强美元 / 弱日元企业经营汇率敏感度', en: 'Strong USD / Weak JPY Operating FX Sensitivity' },
    description: {
      zh: '日本大型出口制造企业海外营收折算及全球竞争力的经营汇率暴露（与投资者本位币换算分开）',
      en: 'Operating earnings translation and export competitiveness of Japanese exporters under USD/JPY swings',
    },
    typical_region: { zh: '日本出口及跨国制造', en: 'Japan Exporters & Global Manufacturing' },
    typical_horizon: { zh: '1–4 个季度汇兑周期', en: '1–4 quarter FX translation cycle' },
  },
  {
    id: 'global_crude_oil',
    name: { zh: '国际原油价格与上游能源周期', en: 'Global Crude Oil & Upstream Energy Cycle' },
    description: {
      zh: '布伦特/WTI 油价波动对上游油气盈利及下游能源成本的双向影响',
      en: 'Brent/WTI crude price swings driving upstream oil producer earnings and downstream energy costs',
    },
    typical_region: { zh: '全球大宗能源市场', en: 'Global Energy Markets' },
    typical_horizon: { zh: '1–4 个季度供需与地缘周期', en: '1–4 quarter supply & geopolitical cycle' },
  },
  {
    id: 'geopolitical_export_controls',
    name: { zh: '地缘摩擦、关税与半导体出口管制', en: 'Geopolitics, Tariffs & Semiconductor Export Controls' },
    description: {
      zh: '跨境先进制程设备限制、贸易关税壁垒及各国国防预算变化',
      en: 'Cross-border chip tool restrictions, trade tariffs, and sovereign defense budget shifts',
    },
    typical_region: { zh: '亚太、北美与欧洲跨国供应链', en: 'Asia-Pacific, North America & Europe Supply Chains' },
    typical_horizon: { zh: '政策冲击与 1–3 年供应链重构期', en: 'Policy shock & 1–3 year supply-chain realignment' },
  },
  {
    id: 'global_macro_recession',
    name: { zh: '全球宏观总需求收缩与避险周期', en: 'Global Aggregate Demand Contraction & Risk-Off' },
    description: {
      zh: '全球经济衰退导致顺周期订单全面萎缩，同时推升国债与黄金等避险资产配置需求',
      en: 'Global recession compressing cyclical corporate orders while boosting sovereign bond and gold safe-haven demand',
    },
    typical_region: { zh: '全球市场', en: 'Global Markets' },
    typical_horizon: { zh: '2–6 个季度经济下行周期', en: '2–6 quarter economic downturn' },
  },
];

const FACTOR_TO_DRIVER_ID: Record<string, string> = {
  ai_capex: 'ai_datacenter_capex',
  us_consumption: 'us_consumer_ads',
  cn_demand: 'china_domestic_consumption',
  us_rates: 'us_treasury_duration',
  usd_strength: 'jpy_export_fx',
  oil_price: 'global_crude_oil',
  recession: 'global_macro_recession',
  geopolitics: 'geopolitical_export_controls',
};

const companyExposures: Array<{
  id: string;
  ticker: string;
  business_name: BiText;
  driver_id: string;
  direction: 'positive' | 'negative';
  strength: 'high' | 'medium';
  region: BiText;
  horizon: BiText;
  conditions: BiText;
  invalidation: BiText;
  evidence_type: EvidenceType;
  source_url: string | null;
  report_period: string;
  updated_at: string;
  review_status: 'approved' | 'pending_review';
}> = [];

// Explicit verified exposures for regional power & global EV demand
const EXPLICIT_EXPOSURES: typeof companyExposures = [
  {
    id: 'exp_vst_regional_power',
    ticker: 'VST',
    business_name: { zh: 'ERCOT / PJM 发电与核电长协', en: 'ERCOT / PJM Generation & Nuclear PPAs' },
    driver_id: 'regional_power_demand',
    direction: 'positive',
    strength: 'high',
    region: { zh: '美国 PJM / ERCOT 电网', en: 'US PJM / ERCOT Grids' },
    horizon: { zh: '1–5 年电价与长协周期', en: '1–5 year power pricing & PPA horizon' },
    conditions: { zh: '区域用电负荷紧张推升未锁价电量远期电价及新签 PPA 溢价', en: 'Tight regional grid load lifts unhedged forward power curves and new PPA pricing' },
    invalidation: { zh: '高比例提前套保锁价或监管限价会削弱短期电价弹性', en: 'High hedge ratios or regulatory price caps dampen near-term spot upside' },
    evidence_type: 'disclosed_fact',
    source_url: 'https://investor.vistracorp.com/2026-01-09-Vistra-and-Meta-Announce-Agreements-to-Support-Nuclear-Plants-in-PJM-and-Add-New-Nuclear-Generation-to-the-Grid',
    report_period: 'FY2025 / 2026-01 PPA',
    updated_at: '2026-12-12',
    review_status: 'approved',
  },
  {
    id: 'exp_ceg_regional_power',
    ticker: 'CEG',
    business_name: { zh: '北美核电基荷发电与数据中心直供', en: 'US Nuclear Baseload Generation & Data Center PPAs' },
    driver_id: 'regional_power_demand',
    direction: 'positive',
    strength: 'high',
    region: { zh: '美国 PJM 及中大西洋电网', en: 'US PJM & Mid-Atlantic Grids' },
    horizon: { zh: '中长期购电协议周期', en: 'Multi-year nuclear PPA horizon' },
    conditions: { zh: '数据中心对 24/7 无碳核电基荷需求持续增长', en: 'Sustained hyperscale demand for 24/7 carbon-free nuclear baseload power' },
    invalidation: { zh: '并网政策变动或 FERC 核电直连审查延缓新签合同', en: 'FERC co-location rules or interconnection delays slowing new contract execution' },
    evidence_type: 'analyst_inference',
    source_url: 'https://www.iea.org/reports/energy-and-ai/executive-summary',
    report_period: '2025–2026',
    updated_at: '2026-12-12',
    review_status: 'approved',
  },
  {
    id: 'exp_meta_regional_power',
    ticker: 'META',
    business_name: { zh: '北美 AI 数据中心运营电费支出（买方）', en: 'North American Data Center Power Opex (Buyer)' },
    driver_id: 'regional_power_demand',
    direction: 'negative',
    strength: 'medium',
    region: { zh: '美国 PJM 及中西部电网', en: 'US PJM & Midwest Grids' },
    horizon: { zh: '多年期数据中心运维电费', en: 'Multi-year data center operating power cost' },
    conditions: { zh: '未锁价区域电价上涨抬升新建机房运营成本', en: 'Rising regional wholesale power prices increase marginal data center operating costs' },
    invalidation: { zh: '长期固定价 PPA（如 2,609 MW 核电协议）可锁定部分成本，且电费在 Meta 总营收中占比有限', en: 'Fixed-price PPAs hedge contracted load and power cost remains a modest fraction of ad revenue' },
    evidence_type: 'disclosed_fact',
    source_url: 'https://investor.vistracorp.com/2026-01-09-Vistra-and-Meta-Announce-Agreements-to-Support-Nuclear-Plants-in-PJM-and-Add-New-Nuclear-Generation-to-the-Grid',
    report_period: '2026-01-09 Press Release',
    updated_at: '2026-12-12',
    review_status: 'approved',
  },
  {
    id: 'exp_tsla_global_ev',
    ticker: 'TSLA',
    business_name: { zh: '纯电乘用车全球交付', en: 'Global BEV Vehicle Deliveries' },
    driver_id: 'global_ev_demand',
    direction: 'positive',
    strength: 'high',
    region: { zh: '北美、中国与欧洲乘用车市场', en: 'North America, China & Europe Auto Markets' },
    horizon: { zh: '季度交付与毛利率周期', en: 'Quarterly delivery & auto gross margin cycle' },
    conditions: { zh: '全球电动车总需求扩张且汽车消费信贷稳定', en: 'Expanding global EV demand and stable auto financing rates' },
    invalidation: { zh: '品牌间激烈价格战可能使单车利润率在总销量增长时依然承压', en: 'Intense brand price wars can compress margins even when industry volume grows' },
    evidence_type: 'disclosed_fact',
    source_url: null,
    report_period: '2026 Q3',
    updated_at: '2026-12-12',
    review_status: 'approved',
  },
  {
    id: 'exp_byd_global_ev',
    ticker: '002594.SZ',
    business_name: { zh: '纯电及插混汽车制造与出海', en: 'BEV & PHEV Manufacturing and Exports' },
    driver_id: 'global_ev_demand',
    direction: 'positive',
    strength: 'high',
    region: { zh: '中国内地、东南亚、拉美与欧洲', en: 'Mainland China, SEA, LatAm & Europe' },
    horizon: { zh: '季度销量与海外产能爬坡周期', en: 'Quarterly volume & overseas plant ramp' },
    conditions: { zh: '新能源车渗透率提升及国内以旧换新政策支撑', en: 'Rising EV/PHEV penetration and trade-in subsidy support' },
    invalidation: { zh: '海外关税壁垒或国内行业需求收缩会压制销量与单车盈利', en: 'Overseas tariff barriers or domestic auto contraction pressuring volume and margins' },
    evidence_type: 'disclosed_fact',
    source_url: null,
    report_period: '2025–2026',
    updated_at: '2026-12-12',
    review_status: 'approved',
  },
  {
    id: 'exp_catl_global_ev',
    ticker: '300750.SZ',
    business_name: { zh: '全球动力电池系统供应', en: 'Global EV Traction Battery Supply' },
    driver_id: 'global_ev_demand',
    direction: 'positive',
    strength: 'high',
    region: { zh: '中国与全球主流车企供应链', en: 'China & Global OEM Supply Chain' },
    horizon: { zh: '1–4 个季度车企排产周期', en: '1–4 quarter OEM battery procurement cycle' },
    conditions: { zh: '全球新能源车装机量增长拉动电池出货', en: 'Global EV GWh installations driving battery shipments' },
    invalidation: { zh: '车企自研自产电池比例提升或终端车市萎缩导致产能利用率下降', en: 'OEM vertical integration or EV demand slowdown lowering utilization' },
    evidence_type: 'disclosed_fact',
    source_url: null,
    report_period: '2025–2026',
    updated_at: '2026-12-12',
    review_status: 'approved',
  },
];

companyExposures.push(...EXPLICIT_EXPOSURES);

// Auto-generate structured driver exposures from audited segments & strong factor signals (|score| >= 2)
for (const asset of rawV3.assets as Array<{ ticker: string; market: string; factors: Record<string, number> }>) {
  const segs = segmentsByTicker[asset.ticker] ?? [];
  const leadSeg = segs[0];
  const businessName: BiText = leadSeg
    ? leadSeg.name
    : { zh: `${asset.ticker} 主营业务`, en: `${asset.ticker} Core Operations` };
  const evType: EvidenceType = leadSeg?.evidence_type ?? 'demo_assumption';
  const srcUrl = leadSeg?.source_url ?? null;
  const period = leadSeg?.period ?? '2025–2026';

  for (const [fId, rawScore] of Object.entries(asset.factors)) {
    if (Math.abs(rawScore) < 2) continue;
    const driverId = FACTOR_TO_DRIVER_ID[fId];
    if (!driverId) continue;
    // Do NOT tag China regulated hydro (600900.SH) with US AI capex
    if (asset.ticker === '600900.SH' && driverId === 'ai_datacenter_capex') continue;
    // Skip duplicate if already covered explicitly
    if (companyExposures.some((e) => e.ticker === asset.ticker && e.driver_id === driverId)) continue;

    const drv = economicDrivers.find((d) => d.id === driverId)!;
    companyExposures.push({
      id: `exp_${asset.ticker.replace(/[^a-zA-Z0-9]/g, '_')}_${driverId}`,
      ticker: asset.ticker,
      business_name: businessName,
      driver_id: driverId,
      direction: rawScore > 0 ? 'positive' : 'negative',
      strength: 'high',
      region: drv.typical_region,
      horizon: drv.typical_horizon,
      conditions: {
        zh: `主营业务或估值对「${drv.name.zh}」存在强方向敏感性`,
        en: `Core business or valuation exhibits strong directional sensitivity to ${drv.name.en}`,
      },
      invalidation: {
        zh: '个体公司份额变化、合同锁价或地区监管政策可能导致实际表现偏离共同驱动方向',
        en: 'Company-specific share shifts, locked contracts, or local policy may cause divergence from the shared driver',
      },
      evidence_type: evType,
      source_url: srcUrl,
      report_period: period,
      updated_at: '2026-12-12',
      review_status: evType === 'disclosed_fact' ? 'approved' : 'pending_review',
    });
  }
}

const output = {
  meta: {
    schema_version: '2.0',
    generated_at: '2026-12-12',
    total_tickers: Object.keys(segmentsByTicker).length,
    total_segments: auditedSegTotal,
    disclosed_fact_segments: verifiedSegCount,
    pending_verification_segments: pendingSegCount,
    profit_basis_segments: profitBasisSegCount,
    total_relations: economicRelations.length,
    total_drivers: economicDrivers.length,
    total_exposures: companyExposures.length,
    total_scenarios: scenarios.length,
  },
  economic_drivers: economicDrivers,
  company_exposures: companyExposures,
  segments_by_ticker: segmentsByTicker,
  relations: economicRelations,
  scenarios,
  etf_disclosures: etfDisclosures,
  ai_extraction_candidates: [],
};

fs.writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
console.log('[build_economic_knowledge] Validated & generated:', output.meta);
