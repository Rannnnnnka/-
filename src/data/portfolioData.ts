export interface Segment {
  name: string;
  share: number;
  driver: string;
  period: string;
  note: string;
}

export interface Asset {
  ticker: string;
  name: string;
  market: string;
  gics_sector: string;
  true_camp: string;
  factors: Record<string, number>;
  max_sensitivity: number;
  segments: Segment[];
}

export interface Factor {
  id: string;
  name: string;
  shock_label: string;
  invert_for_shock: boolean;
  description: string;
}

export interface Preset {
  id: string;
  name: string;
  tag: string;
  description: string;
  tickers: string[];
}

export type Polarity = 'complement' | 'substitute' | 'mixed';

export interface Edge {
  source: string;
  target: string;
  source_name: string;
  target_name: string;
  source_market: string;
  target_market: string;
  relation_type: string;
  polarity: Polarity;
  strength: number;
  explanation: string;
}

export interface PortfolioData {
  meta: {
    version: string;
    updated_at: string;
    total_assets: number;
    total_edges: number;
    disclaimer: string;
  };
  factors: Factor[];
  presets: Preset[];
  assets: Asset[];
  edges: Edge[];
}

import rawData from './portfolio_data_v3.json';

export const DATA = rawData as PortfolioData;
export const { meta, factors, presets, assets, edges } = DATA;

export const FACTOR_IDS = factors.map((f) => f.id);
