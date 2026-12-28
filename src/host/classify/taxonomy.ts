/** Controlled vocabulary + keyword classifier (FR-ARCH-01/02). */
import type { Classification } from '../../shared/library.js'

export interface LabelDefinition {
  id: string
  zh: string
  keywords: string[]
}

/** Default PHM-oriented taxonomy; replaceable via a YAML content pack (ADR-0003). */
export const DEFAULT_TAXONOMY: LabelDefinition[] = [
  {
    id: 'fault-diagnosis',
    zh: '故障诊断',
    keywords: [
      'bearing',
      'gearbox',
      'fault diagnosis',
      'fault detection',
      'faulty',
      '轴承',
      '齿轮箱',
      '故障诊断',
      '早期故障',
    ],
  },
  {
    id: 'prognostics-rul',
    zh: '预测性维护 / RUL',
    keywords: [
      'remaining useful life',
      'rul',
      'prognostics',
      'predictive maintenance',
      'degradation',
      'health indicator',
      '剩余寿命',
      '预测性维护',
      '退化',
    ],
  },
  {
    id: 'signal-processing',
    zh: '信号处理',
    keywords: [
      'vibration',
      'envelope spectrum',
      'wavelet',
      'fft',
      'spectrum',
      'signal processing',
      '振动',
      '包络谱',
      '小波',
      '频谱',
    ],
  },
  {
    id: 'deep-learning',
    zh: '深度学习',
    keywords: [
      'neural network',
      'deep learning',
      'cnn',
      'transformer',
      'lstm',
      'attention',
      'convolutional',
      '深度学习',
      '神经网络',
      '注意力',
    ],
  },
  {
    id: 'digital-twin',
    zh: '数字孪生 / IIoT',
    keywords: ['digital twin', 'iiot', 'cyber-physical', 'industry 4.0', '数字孪生', '工业互联网'],
  },
  {
    id: 'industrial-vision',
    zh: '工业质检 / 视觉',
    keywords: [
      'defect detection',
      'anomaly detection',
      'visual inspection',
      'mvtec',
      '表面缺陷',
      '缺陷检测',
      '视觉检测',
    ],
  },
  {
    id: 'datasets-benchmarks',
    zh: '数据集与基准',
    keywords: ['benchmark', 'dataset', 'cwru', 'xjtu-sy', 'c-mapss', '数据集', '基准'],
  },
  {
    id: 'review',
    zh: '综述 / 教程',
    keywords: ['survey', 'review', 'tutorial', 'roadmap', '综述', '教程'],
  },
  {
    id: 'other',
    zh: '其他',
    keywords: [],
  },
]

const MAX_EVIDENCE_PER_LABEL = 3

function countHits(text: string, keywords: string[]): string[] {
  const hits: string[] = []
  for (const keyword of keywords) {
    if (!text.includes(keyword)) continue
    // Do not double count overlapping keywords ("envelope spectrum" implies "spectrum").
    if (hits.some((hit) => hit.includes(keyword))) continue
    hits.push(keyword)
    if (hits.length >= MAX_EVIDENCE_PER_LABEL) break
  }
  return hits
}

/**
 * Deterministic keyword classification; the LLM classifier (FR-ARCH-02) runs
 * first in production and falls back to this when unavailable.
 */
export function classifyByKeywords(
  text: string,
  taxonomy: LabelDefinition[] = DEFAULT_TAXONOMY,
): Classification {
  const haystack = text.toLowerCase()
  const scored = taxonomy
    .filter((label) => label.keywords.length > 0)
    .map((label) => ({ label, hits: countHits(haystack, label.keywords) }))
    .filter((entry) => entry.hits.length > 0)
    .sort((a, b) => b.hits.length - a.hits.length || a.label.id.localeCompare(b.label.id))

  if (scored.length === 0) {
    return { labels: ['other'], primaryLabel: 'other', confidence: 0.2, evidence: [] }
  }

  const labels = scored.slice(0, 3).map((entry) => entry.label.id)
  const primary = scored[0]
  const confidence = Math.min(0.95, 0.4 + 0.15 * (primary?.hits.length ?? 0))
  return {
    labels,
    primaryLabel: primary?.label.id,
    confidence: Number(confidence.toFixed(2)),
    evidence: scored.slice(0, 3).map((entry) => ({ label: entry.label.id, hits: entry.hits })),
  }
}
