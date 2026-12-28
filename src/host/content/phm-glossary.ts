/** Built-in PHM content pack (FR-DOM-01): English -> Chinese terminology. */
import type { LexiconEntry } from '../../shared/lexicon.js'

export const PHM_GLOSSARY_VERSION = '2026-10-20'

export const DEFAULT_PHM_GLOSSARY: readonly LexiconEntry[] = [
  {
    term: 'fault diagnosis',
    zh: '故障诊断',
    oneLine: '判断设备哪里坏了、坏到什么程度。',
    prereqs: ['信号处理基础', '旋转机械结构与常见失效形式'],
    source: 'domain',
  },
  {
    term: 'prognostics',
    zh: '预测',
    oneLine: '估计设备还能正常工作多久。',
    prereqs: ['可靠性工程基础', '退化建模'],
    source: 'domain',
  },
  {
    term: 'remaining useful life',
    zh: '剩余使用寿命',
    oneLine: '从当前时刻到失效还有多少时间或循环。',
    prereqs: ['prognostics', '退化建模'],
    source: 'domain',
  },
  {
    term: 'condition monitoring',
    zh: '状态监测',
    oneLine: '持续采集设备状态信号，尽早发现异常。',
    source: 'domain',
  },
  {
    term: 'predictive maintenance',
    zh: '预测性维护',
    oneLine: '按预测结果安排维修，而不是定期拆修。',
    prereqs: ['condition monitoring', 'remaining useful life'],
    source: 'domain',
  },
  {
    term: 'vibration signal',
    zh: '振动信号',
    oneLine: '设备振动随时间变化的测量序列，是诊断的主要信息源。',
    prereqs: ['傅里叶变换', '采样定理'],
    source: 'domain',
  },
  {
    term: 'envelope spectrum',
    zh: '包络谱',
    oneLine: '解调后得到的低频谱，用来找轴承等冲击性故障特征。',
    prereqs: ['希尔伯特变换', '频谱分析'],
    source: 'domain',
  },
  {
    term: 'spectral kurtosis',
    zh: '谱峭度',
    oneLine: '在频带上衡量冲击性强弱的指标，用于选解调频带。',
    source: 'domain',
  },
  {
    term: 'cepstrum',
    zh: '倒谱',
    oneLine: '对频谱再取对数傅里叶变换，能分离调制边带。',
    prereqs: ['傅里叶变换'],
    source: 'domain',
  },
  {
    term: 'fast fourier transform',
    zh: '快速傅里叶变换（FFT）',
    oneLine: '把时域信号分解成频率成分的高效算法。',
    source: 'domain',
  },
  {
    term: 'wavelet transform',
    zh: '小波变换',
    oneLine: '同时在时间和频率上定位信号变化的变换方法。',
    prereqs: ['傅里叶变换'],
    source: 'domain',
  },
  {
    term: 'time domain',
    zh: '时域',
    oneLine: '直接看信号随时间变化的形态与统计量。',
    source: 'domain',
  },
  {
    term: 'frequency domain',
    zh: '频域',
    oneLine: '把信号按频率分解后观察能量分布。',
    source: 'domain',
  },
  {
    term: 'feature extraction',
    zh: '特征提取',
    oneLine: '从原始信号中构造能区分健康与故障的指标。',
    prereqs: ['时域统计量', '频域分析'],
    source: 'domain',
  },
  {
    term: 'health indicator',
    zh: '健康指标',
    oneLine: '随退化单调变化的单变量指标，用于 RUL 预测。',
    prereqs: ['feature extraction', '退化建模'],
    source: 'domain',
  },
  {
    term: 'degradation',
    zh: '退化',
    oneLine: '设备性能随时间不可逆下降的过程。',
    source: 'domain',
  },
  {
    term: 'run-to-failure',
    zh: '全寿命试验',
    oneLine: '从健康一直运行到失效的完整实验数据。',
    source: 'domain',
  },
  {
    term: 'cross-domain',
    zh: '跨域',
    oneLine: '训练和测试来自不同工况或不同设备的数据设置。',
    prereqs: ['迁移学习', 'domain adaptation'],
    source: 'domain',
  },
  {
    term: 'domain adaptation',
    zh: '域适应',
    oneLine: '让模型从源域迁移到目标工况的方法族。',
    prereqs: ['迁移学习'],
    source: 'domain',
  },
  {
    term: 'transfer learning',
    zh: '迁移学习',
    oneLine: '把已训练模型的知识用到新任务或新数据上。',
    source: 'domain',
  },
  {
    term: 'benchmark dataset',
    zh: '基准数据集',
    oneLine: '被广泛使用的公开数据，便于横向比较方法。',
    source: 'domain',
  },
  {
    term: 'cwru',
    zh: 'CWRU 轴承数据集',
    oneLine: '凯斯西储大学轴承故障数据，诊断入门最常用基准。',
    source: 'domain',
  },
  {
    term: 'xjtu-sy',
    zh: 'XJTU-SY 全寿命数据集',
    oneLine: '西安交大与 SY 公司发布的轴承全寿命加速退化数据。',
    source: 'domain',
  },
  {
    term: 'c-mapss',
    zh: 'C-MAPSS 涡扇发动机数据集',
    oneLine: 'NASA 的发动机退化仿真数据，RUL 预测的经典基准。',
    source: 'domain',
  },
  {
    term: 'ablation study',
    zh: '消融实验',
    oneLine: '逐个去掉模块，看性能变化以证明每个模块有用。',
    source: 'domain',
  },
  {
    term: 'baseline',
    zh: '基线方法',
    oneLine: '作为对照的已有方法，须同等调参才算公平。',
    source: 'domain',
  },
  {
    term: 'data leakage',
    zh: '数据泄漏',
    oneLine: '训练时用到了测试阶段才能获得的信息。',
    source: 'domain',
  },
  {
    term: 'digital twin',
    zh: '数字孪生',
    oneLine: '与物理实体同步的虚拟模型，可用于仿真与预测。',
    source: 'domain',
  },
]

/** Entries whose English term occurs in the text, for translation glossary injection. */
export function glossaryEntriesFor(
  text: string,
  entries: readonly LexiconEntry[] = DEFAULT_PHM_GLOSSARY,
): LexiconEntry[] {
  const haystack = text.toLowerCase()
  return entries.filter((entry) => haystack.includes(entry.term.toLowerCase()))
}

export function glossaryVersion(entries: readonly LexiconEntry[] = DEFAULT_PHM_GLOSSARY): string {
  return `phm-${PHM_GLOSSARY_VERSION}-${entries.length}`
}
