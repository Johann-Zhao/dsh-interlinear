/**
 * Pure first-page front-matter heuristics shared by the bilingual page model.
 *
 * The model receives positioned text fragments, not semantic roles. This file
 * gives the model conservative text/geometry probes for the top of page 1:
 * author lines, affiliations, standalone contact/link lines, abstract starts,
 * section starts and ordinary prose. Nothing here reads a PDF, a file or the
 * network, so every rule is deterministic and testable with synthetic lines.
 *
 * Safety rule: a line that merely mentions an email address or a URL inside a
 * sentence is prose, not metadata. Only lines whose own text is contact/link
 * information (or an author/affiliation line that ends with one) are preserved
 * as non-translatable `meta` blocks.
 */

export interface FirstPageLine {
  text: string
  x: number
  right: number
  baseline: number
  top: number
  fontSize: number
  fontName: string
}

export interface FirstPageScanContext {
  width: number
  height: number
  bodyFontSize: number
  bodyFontName: string
  /** The model's existing font/size heading rule, applied after metadata probes. */
  isHeading?: (line: FirstPageLine) => boolean
}

export interface AuthorTypography {
  fontSize?: number
  fontName?: string
  bodyFontSize?: number
  bodyFontName?: string
}

const CAPTION_START = /^(?:Figure|Fig\.?|Table)\s+[A-Z]?\d+\s*[.:：—-]/

/* -------------------------------------------------------------------------- */
/* Link / email / label probes                                                */
/* -------------------------------------------------------------------------- */

// A bare known-host link (github.com/...), an explicit scheme, or www.*.
const URL_TOKEN =
  /(?:https?:\/\/|www\.)[^\s<>"'`]+|(?:github\.com|gitlab\.com|bitbucket\.org|huggingface\.co|doi\.org|arxiv\.org|openreview\.net|orcid\.org|bit\.ly|tinyurl\.com)\/[^\s<>"'`]+/gi
const DOI_TOKEN = /10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/g
const ARXIV_TOKEN = /\barxiv\s*:\s*\d{4}\.\d{4,5}(?:v\d+)?/gi
const EMAIL_TOKEN =
  /(?:\{[^{}\s@]*@[^{}\s@]*\}|[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g

/** Words that may surround a link/email in a pure contact or resource line. */
const LINK_EMAIL_LABELS = new Set([
  'email',
  'emails',
  'e-mail',
  'e-mails',
  'mail',
  'electronic',
  'address',
  'addresses',
  'corresponding',
  'correspondence',
  'author',
  'authors',
  'contact',
  'contacts',
  'to',
  'at',
  'for',
  'of',
  'in',
  'on',
  'by',
  'from',
  'via',
  'with',
  'and',
  'or',
  'code',
  'codes',
  'data',
  'dataset',
  'datasets',
  'project',
  'projects',
  'page',
  'pages',
  'homepage',
  'homepages',
  'website',
  'websites',
  'web',
  'site',
  'sites',
  'url',
  'urls',
  'uri',
  'link',
  'links',
  'github',
  'gitlab',
  'bitbucket',
  'huggingface',
  'arxiv',
  'doi',
  'doi.org',
  'orcid',
  'preprint',
  'available',
  'online',
  'open',
  'source',
  'sources',
  'repository',
  'repositories',
  'repo',
  'repos',
  'supplementary',
  'supplement',
  'material',
  'materials',
  'appendix',
  'resource',
  'resources',
  'software',
  'tool',
  'tools',
  'toolkit',
  'benchmark',
  'benchmarks',
  'demo',
  'demos',
  'model',
  'models',
  'weights',
  'checkpoint',
  'checkpoints',
  'paper',
  'papers',
  'pdf',
  'html',
  'http',
  'https',
  'www',
  'also',
  'now',
  'publicly',
  'released',
])

const CJK_LABELS =
  /电子邮箱|邮箱地址|通讯作者邮箱|通信作者邮箱|通讯作者|通信作者|联系邮箱|作者邮箱|邮箱|代码|数据|项目主页|项目地址|项目|链接|网址|主页|地址|论文|预印本|开源|公开|在线|仓库|资源|补充材料|材料|模型|基准|工具箱|工具|软件|平台/g

/** Replace explicit URL/DOI/arXiv/email tokens with spaces and count them. */
function stripLinkTokens(value: string): { rest: string; count: number } {
  let rest = value
  let count = 0
  for (const pattern of [URL_TOKEN, DOI_TOKEN, ARXIV_TOKEN, EMAIL_TOKEN]) {
    rest = rest.replace(pattern, () => {
      count += 1
      return ' '
    })
  }
  return { rest, count }
}

function cleanResidual(value: string): string {
  return value
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, ' ')
    .replace(/\[[^\s\]]{1,32}\]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:./|·•\-–—]+/u, '')
    .replace(/[\s,;:./|·•\-–—]+$/u, '')
    .trim()
}

function isLabelOnlyResidual(value: string): boolean {
  const withoutCjkLabels = value.replace(CJK_LABELS, ' ')
  // Any CJK left after removing known label words is a sentence, not a label.
  if (/[\u3400-\u9fff]/u.test(withoutCjkLabels)) return false
  const words = wordsOf(withoutCjkLabels)
  if (words.length === 0) return true
  return words.every((word) => LINK_EMAIL_LABELS.has(word.toLowerCase()))
}

/**
 * True when a line's own text is contact/link metadata: a standalone email,
 * URL or DOI, a "Code: https://..." style resource line, or an author /
 * affiliation line that ends with an email/URL. A sentence that embeds an
 * email or URL stays prose.
 */
export function isContactOrLinkLine(text: string): boolean {
  const value = text.replace(/\s+/g, ' ').trim()
  if (!value) return false
  const { rest, count } = stripLinkTokens(value)
  if (count === 0) return false
  const residual = cleanResidual(rest)
  if (residual === '') return true
  if (isLabelOnlyResidual(residual)) return true
  // "Alice Example, alice@example.com" or "Example University, https://..." is
  // still author/affiliation metadata once the trailing link is removed.
  const probe = residual.replace(/[\s.;:!?。；：！？]+$/u, '').trim()
  if (probe === '') return true
  return looksLikeAuthorLine(probe) || looksLikeAffiliationLine(probe)
}

/* -------------------------------------------------------------------------- */
/* Author / affiliation probes                                                */
/* -------------------------------------------------------------------------- */

/** Lowercase particles that may sit between name tokens. */
const NAME_PARTICLES = new Set([
  'and',
  'or',
  'et',
  'und',
  'y',
  'e',
  'de',
  'del',
  'della',
  'di',
  'da',
  'dos',
  'das',
  'do',
  'du',
  'des',
  'la',
  'le',
  'les',
  'van',
  'von',
  'vom',
  'der',
  'den',
  'ten',
  'ter',
  'zu',
  'zur',
  'zum',
  'bin',
  'ibn',
  'al',
  'el',
  'ap',
  'af',
  'av',
])

/** Lowercase connectors allowed inside an affiliation name. */
const AFFILIATION_PARTICLES = new Set([
  ...NAME_PARTICLES,
  'of',
  'for',
  'in',
  'on',
  'at',
  'to',
  'from',
  'by',
  'with',
  'the',
  'as',
  'en',
  'im',
  'am',
  'fur',
  'für',
  'über',
  'ueber',
])

const AFFILIATION_STEMS = [
  'universit',
  'institut',
  'department',
  'dept',
  'school',
  'college',
  'faculty',
  'laborator',
  'academy',
  'centre',
  'center',
  'corporation',
  'corp',
  'company',
  'hospital',
  'museum',
  'observatory',
  'foundation',
  'ministry',
  'research',
  'openai',
  'deepmind',
  'google',
  'microsoft',
  'amazon',
  'nvidia',
  'intel',
  'tencent',
  'alibaba',
  'bytedance',
  'baidu',
  'huawei',
  'salesforce',
  'adobe',
  'samsung',
  'siemens',
  'philips',
  'hitachi',
  'fujitsu',
  'naver',
  'kakao',
  'tsinghua',
  'stanford',
  'harvard',
  'oxford',
  'cambridge',
  'berkeley',
  'princeton',
  'columbia',
  'cornell',
  'caltech',
  'polytechnic',
  'polytechnique',
  'politecnico',
  'technische',
  'hochschule',
  'université',
  'universitat',
  'universität',
  'universidad',
  'universidade',
  'università',
  'école',
  'ecole',
]
const AFFILIATION_WORDS = new Set([
  'inc',
  'ltd',
  'gmbh',
  'mit',
  'cmu',
  'eth',
  'epfl',
  'inria',
  'cnrs',
  'mpi',
  'kaist',
  'postech',
  'nyu',
  'ucla',
  'ucsd',
  'pku',
  'ibm',
  'nec',
  'mila',
  'allen',
  'apple',
  'sony',
  'yale',
])

/** Common lowercase words that mark a sentence rather than an affiliation. */
const PREDICATE_WORDS = new Set([
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'am',
  'does',
  'did',
  'done',
  'has',
  'have',
  'had',
  'having',
  'can',
  'could',
  'may',
  'might',
  'must',
  'shall',
  'should',
  'will',
  'would',
  'we',
  'our',
  'us',
  'you',
  'your',
  'their',
  'its',
  'it',
  'they',
  'them',
  'he',
  'she',
  'his',
  'her',
  'this',
  'that',
  'these',
  'those',
  'who',
  'whom',
  'whose',
  'which',
  'what',
  'when',
  'where',
  'why',
  'how',
  'not',
  'no',
  'yes',
  'also',
  'only',
  'such',
  'both',
  'each',
  'more',
  'most',
  'many',
  'some',
  'all',
  'any',
  'other',
  'another',
  'than',
  'then',
  'there',
  'here',
  'very',
  'much',
  'so',
  'just',
  'even',
  'still',
  'yet',
  'already',
  'often',
  'always',
  'never',
  'about',
  'between',
  'among',
  'through',
  'during',
  'after',
  'before',
  'under',
  'over',
  'across',
  'within',
  'without',
  'into',
  'onto',
  'upon',
  'against',
  'toward',
  'towards',
  'because',
  'while',
  'whereas',
  'although',
  'though',
  'if',
  'unless',
  'since',
  'until',
  'whether',
  'located',
  'propose',
  'proposes',
  'proposed',
  'present',
  'presents',
  'presented',
  'show',
  'shows',
  'showed',
  'shown',
  'demonstrate',
  'demonstrates',
  'demonstrated',
  'describe',
  'describes',
  'described',
  'introduce',
  'introduces',
  'introduced',
  'study',
  'studies',
  'studied',
  'use',
  'uses',
  'used',
  'using',
  'based',
  'offer',
  'offers',
  'provide',
  'provides',
  'provided',
  'include',
  'includes',
  'included',
  'achieve',
  'achieves',
  'achieved',
  'report',
  'reports',
  'reported',
  'find',
  'finds',
  'found',
  'consider',
  'considers',
  'investigate',
  'investigates',
  'evaluate',
  'evaluates',
  'evaluated',
  'outperform',
  'outperforms',
  'improve',
  'improves',
  'improved',
  'compare',
  'compares',
  'compared',
  'release',
  'releases',
  'released',
  'learn',
  'learns',
  'learned',
  'succeed',
  'succeeds',
  'unlike',
  'however',
  'therefore',
  'thus',
  'hence',
  'moreover',
  'furthermore',
  'finally',
])

const LATIN_WORD = /[\p{L}][\p{L}'’.-]*/gu

function wordsOf(text: string): string[] {
  return text.match(LATIN_WORD) ?? []
}

function isLowerWord(word: string): boolean {
  return word === word.toLowerCase() && word !== word.toUpperCase()
}

function startsUpperCase(word: string): boolean {
  return /^\p{Lu}/u.test(word)
}

function hasAffiliationKeyword(text: string): boolean {
  if (/大学|学院|研究所|研究院|实验室|研究中心|科学院|工程院|公司|医院/.test(text)) return true
  for (const word of wordsOf(text)) {
    const lower = word.toLowerCase().replace(/[.'’]+$/g, '')
    if (AFFILIATION_WORDS.has(lower)) return true
    for (const stem of AFFILIATION_STEMS) {
      if (lower.startsWith(stem)) return true
    }
  }
  return false
}

/**
 * Author-name lines: at least two name tokens, optional lowercase particles,
 * separators (comma, ampersand, "and", superscript markers) for multiple
 * authors, and no lowercase prose words. A trailing full stop is tolerated.
 */
export function looksLikeAuthorLine(text: string, typography?: AuthorTypography): boolean {
  let value = text.replace(/\s+/g, ' ').trim()
  if (!value) return false
  if (/[!?！？]$/u.test(value)) return false
  if (/[.。]$/u.test(value)) value = value.slice(0, -1).trim()
  if (!value) return false
  if (/[:：]/u.test(value)) return false
  // Numbered/roman section headings are never author lists.
  if (/^(?:\d+(?:\.\d+)*[.)]?|[IVXLC]+[.)])\s+/u.test(value)) return false
  const words = wordsOf(value)
  if (words.length < 2) return false
  const hasMarker = /[\d*†‡§¶#¹²³⁴⁵⁶⁷⁸⁹⁰]/u.test(value)
  const hasSeparator = /[,;&]/u.test(value) || /\band\b/i.test(value) || hasMarker
  let nameTokens = 0
  let allCapsNameTokens = 0
  for (const word of words) {
    const bare = word.replace(/[.'’]+$/g, '')
    if (!bare) continue
    if (startsUpperCase(bare)) {
      nameTokens += 1
      if (bare === bare.toUpperCase()) allCapsNameTokens += 1
      continue
    }
    if (isLowerWord(bare)) {
      if (NAME_PARTICLES.has(bare.toLowerCase())) continue
      return false
    }
    return false
  }
  if (nameTokens < 2) return false
  const allCapsOnly = allCapsNameTokens === nameTokens
  if (allCapsOnly && !hasSeparator) {
    // "ALICE EXAMPLE" could also be a short all-caps heading. Accept it as a
    // single author only with body-like typography; multi-author all-caps
    // lists with separators are accepted above.
    const bodyFace =
      typography?.fontName !== undefined &&
      typography.bodyFontName !== undefined &&
      typography.fontName === typography.bodyFontName
    const bodySized =
      typography?.fontSize !== undefined &&
      typography.bodyFontSize !== undefined &&
      typography.fontSize <= typography.bodyFontSize * 1.06
    if (!(nameTokens === 2 && bodyFace && bodySized)) return false
  }
  if (!hasSeparator && nameTokens > 3) return false
  if (!hasSeparator && nameTokens === 3) {
    const middle = words[1]
    if (middle === undefined || !/^(?:\p{Lu}\.){1,3}$/u.test(middle)) return false
  }
  return true
}

/**
 * Affiliation/institution lines: contain an organisation keyword, do not end
 * with a question/exclamation mark, and carry no sentence predicate. A single
 * trailing full stop is tolerated.
 */
export function looksLikeAffiliationLine(text: string): boolean {
  let value = text.replace(/\s+/g, ' ').trim()
  if (!value) return false
  if (/[!?！？]$/u.test(value)) return false
  if (/[.。]$/u.test(value)) value = value.slice(0, -1).trim()
  if (!value) return false
  if (!hasAffiliationKeyword(value)) return false
  if (looksLikeAuthorLine(value)) return false
  const words = wordsOf(value)
  if (words.length === 0) return false
  let lowerContent = 0
  for (const word of words) {
    if (!isLowerWord(word)) continue
    const lower = word.toLowerCase()
    if (AFFILIATION_PARTICLES.has(lower)) continue
    if (PREDICATE_WORDS.has(lower)) return false
    lowerContent += 1
  }
  return lowerContent <= 2
}

/** Any self-identifying front-matter metadata line on page 1. */
export function looksLikeFrontMatterMetadata(text: string): boolean {
  return isContactOrLinkLine(text) || looksLikeAuthorLine(text) || looksLikeAffiliationLine(text)
}

/* -------------------------------------------------------------------------- */
/* Content-start probes                                                       */
/* -------------------------------------------------------------------------- */

/** "Abstract", "ABSTRACT", "摘要" as a heading, optionally glued to its text. */
export function isAbstractStart(text: string): boolean {
  const value = text.replace(/\s+/g, ' ').trim()
  const match = /^(Abstract|ABSTRACT|摘要)(.*)$/u.exec(value)
  if (match === null) return false
  const rest = match[2] ?? ''
  if (rest === '') return true
  if (/^\s*[:：.—–-]/u.test(rest)) return true
  // "Abstract We study..." (heading glued to a sentence) counts; the adjective
  // use "Abstract reasoning..." does not.
  return /^\s+[A-Z0-9(“"\u3400-\u9fff]/u.test(rest)
}

const SECTION_NAMES = new Set([
  'introduction',
  'background',
  'related work',
  'related works',
  'related research',
  'prior work',
  'prior works',
  'literature review',
  'preliminaries',
  'preliminary',
  'problem formulation',
  'problem statement',
  'problem setup',
  'problem setting',
  'approach',
  'method',
  'methods',
  'methodology',
  'proposed method',
  'proposed approach',
  'our approach',
  'our method',
  'framework',
  'overview',
  'experimental setup',
  'experiments',
  'experiment',
  'experimental results',
  'experiments and results',
  'results',
  'results and discussion',
  'evaluation',
  'evaluations',
  'analysis',
  'discussion',
  'discussions',
  'ablation study',
  'ablation studies',
  'limitations',
  'limitation',
  'conclusion',
  'conclusions',
  'concluding remarks',
  'future work',
  'future directions',
  'acknowledgments',
  'acknowledgements',
  'acknowledgment',
  'acknowledgement',
  'appendix',
  'appendices',
  'supplementary material',
  'supplementary materials',
  'references',
  'bibliography',
])
const CJK_SECTIONS = new Set([
  '引言',
  '绪论',
  '背景',
  '相关工作',
  '方法',
  '实验',
  '结果',
  '讨论',
  '结论',
  '参考文献',
  '致谢',
  '附录',
])

/** A known section title such as "1 Introduction" or "I. INTRODUCTION". */
export function looksLikeSectionStart(text: string): boolean {
  const compact = text.replace(/\s+/g, ' ').trim()
  if (!compact || compact.length > 90) return false
  if (/[!?。！？]$/u.test(compact)) return false
  const withoutNumber = compact
    .replace(/^(?:\d+(?:\.\d+)*[.)]?|[IVXLC]+[.)]|[A-Z][.)])\s+/u, '')
    .trim()
  const name = withoutNumber.replace(/[\s:：.]+$/u, '').trim()
  if (SECTION_NAMES.has(name.toLowerCase())) return true
  return CJK_SECTIONS.has(name)
}

/** Lowercase words that do not count as prose evidence on their own. */
const PROSE_PARTICLES = new Set([
  ...NAME_PARTICLES,
  'of',
  'for',
  'in',
  'on',
  'at',
  'to',
  'from',
  'by',
  'with',
  'the',
  'a',
  'an',
  'as',
  'en',
  'im',
  'am',
  'fur',
  'für',
  'über',
  'ueber',
])

/**
 * Ordinary prose: two or more lowercase content words, or a sentence-final
 * line with at least one lowercase content word, or a longer sentence.
 * Author/affiliation/contact lines are excluded first.
 */
export function looksLikeProse(text: string): boolean {
  const value = text.replace(/\s+/g, ' ').trim()
  if (!value) return false
  if (isContactOrLinkLine(value)) return false
  if (looksLikeAuthorLine(value)) return false
  if (looksLikeAffiliationLine(value)) return false
  const cjkCount = (value.match(/[\u3400-\u9fff]/gu) ?? []).length
  if (cjkCount > 0) {
    if (/[。！？]/u.test(value) && cjkCount >= 3) return true
    if (/[，、；：]/u.test(value) && cjkCount >= 8) return true
    return cjkCount >= 14
  }
  const words = wordsOf(value)
  if (words.length < 2) return false
  let lowerContent = 0
  for (const word of words) {
    if (!isLowerWord(word)) continue
    if (PROSE_PARTICLES.has(word.toLowerCase())) continue
    lowerContent += 1
  }
  const endsSentence = /[.!?。！？]["'”’)\]]*$/u.test(value)
  if (lowerContent >= 2) return true
  if (endsSentence && lowerContent >= 1) return true
  if (endsSentence && words.length >= 4) return true
  return false
}

/* -------------------------------------------------------------------------- */
/* First-page content boundary                                                */
/* -------------------------------------------------------------------------- */

/**
 * Find the top coordinate where the first translatable content starts on
 * page 1: an explicit Abstract heading, the first section heading, or the first
 * substantive prose line. Author/affiliation/contact lines and the title are
 * skipped. `undefined` means no content-like row was recognized (the caller
 * keeps its conservative fallback and never drops the rows as a side effect).
 */
export function findFirstPageContentTop(
  rows: readonly FirstPageLine[],
  context: FirstPageScanContext,
): number | undefined {
  const { height, bodyFontSize, bodyFontName } = context
  if (!(height > 0) || !(bodyFontSize > 0)) return undefined
  const candidates: FirstPageLine[] = []
  for (const row of rows) {
    const text = row.text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (row.fontSize < bodyFontSize * 0.78) continue
    if (/^\d{1,4}$/.test(text) && (row.top > height * 0.9 || row.top < height * 0.075)) continue
    const atTop = row.top < height * 0.075
    const atBottom =
      row.top > height * 0.905 ||
      row.baseline > height * 0.955 ||
      (row.top > height * 0.889 && row.fontSize < bodyFontSize * 0.94)
    if ((atTop || atBottom) && row.fontSize <= bodyFontSize * 1.06) continue
    candidates.push(row)
  }
  // Mirror the title selection: the largest title-sized lines in the top 40%.
  let titleSize = 0
  for (const row of candidates) {
    const text = row.text.replace(/\s+/g, ' ').trim()
    if (row.top >= height * 0.4) continue
    if (row.fontSize < bodyFontSize * 1.3) continue
    if (text.length < 5 || CAPTION_START.test(text)) continue
    titleSize = Math.max(titleSize, row.fontSize)
  }
  // Anything above the title (a license notice, arXiv stamp, journal banner)
  // is page cover text, not the start of the article's prose.
  let titleTop: number | undefined
  if (titleSize > 0) {
    for (const row of candidates) {
      const text = row.text.replace(/\s+/g, ' ').trim()
      if (row.top >= height * 0.4 || text.length < 5) continue
      if (CAPTION_START.test(text) || row.fontSize < titleSize * 0.9) continue
      titleTop = Math.min(titleTop ?? Number.POSITIVE_INFINITY, row.top)
    }
  }
  const isTitle = (row: FirstPageLine): boolean => {
    if (titleSize <= 0 || row.top >= height * 0.4) return false
    const text = row.text.replace(/\s+/g, ' ').trim()
    return row.fontSize >= titleSize * 0.9 && text.length >= 5 && !CAPTION_START.test(text)
  }
  const ordered = [...candidates].sort((a, b) => a.top - b.top || a.x - b.x)
  for (const row of ordered) {
    const text = row.text.replace(/\s+/g, ' ').trim()
    if (titleTop !== undefined && row.top < titleTop - 1) continue
    if (isTitle(row) || CAPTION_START.test(text)) continue
    if (isAbstractStart(text) && row.top >= height * 0.06 && row.top <= height * 0.85) {
      return row.top
    }
    if (isContactOrLinkLine(text)) continue
    if (looksLikeSectionStart(text)) return row.top
    if (
      looksLikeAuthorLine(text, {
        fontSize: row.fontSize,
        fontName: row.fontName,
        bodyFontSize,
        bodyFontName,
      }) ||
      looksLikeAffiliationLine(text)
    ) {
      continue
    }
    if (context.isHeading?.(row) === true) return row.top
    if (looksLikeProse(text)) return row.top
  }
  return undefined
}
