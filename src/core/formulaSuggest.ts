import type { HyperFormula } from 'hyperformula'

export interface FormulaFunction {
  name: string
  description: string
  category: string
  example?: string
}

export interface FormulaSuggestionContext {
  items: FormulaFunction[]
  /** 被替换的标识符在输入框中的起止位置 */
  start: number
  end: number
  token: string
}

const CATEGORY_ZH: Record<string, string> = {
  'Math and trigonometry': '数学与三角函数',
  'Lookup and reference': '查找与引用',
  Logical: '逻辑',
  'Array manipulation': '数组',
  Statistical: '统计',
  Engineering: '工程',
  Text: '文本',
  Financial: '财务',
  'Date and time': '日期与时间',
  Database: '数据库',
  Operator: '运算符',
  Information: '信息',
  'Matrix functions': '矩阵',
  Custom: '自定义',
}

const ZH_DESCRIPTIONS: Record<string, string> = {
  ABS: '绝对值',
  ACOS: '反余弦',
  ACOSH: '反双曲余弦',
  ACOT: '反余切',
  ACOTH: '反双曲余切',
  ARABIC: '罗马数字转阿拉伯数字',
  ASIN: '反正弦',
  ASINH: '反双曲正弦',
  ATAN: '反正切',
  ATAN2: '两参数反正切',
  ATANH: '反双曲正切',
  BASE: '数字转指定进制',
  CEILING: '向上舍入到倍数',
  'CEILING.MATH': '向上舍入',
  'CEILING.PRECISE': '向上舍入',
  COMBIN: '组合数',
  COMBINA: '可重复组合数',
  COS: '余弦',
  COSH: '双曲余弦',
  COT: '余切',
  COTH: '双曲余切',
  CSC: '余割',
  CSCH: '双曲余割',
  DECIMAL: '指定进制转数字',
  DEGREES: '弧度转角度',
  EVEN: '向上舍入到偶数',
  EXP: '自然指数',
  FACT: '阶乘',
  FACTDOUBLE: '双阶乘',
  FLOOR: '向下舍入到倍数',
  'FLOOR.MATH': '向下舍入',
  'FLOOR.PRECISE': '向下舍入',
  GCD: '最大公约数',
  INT: '向下取整',
  'ISO.CEILING': '向上舍入',
  LCM: '最小公倍数',
  LN: '自然对数',
  LOG: '对数',
  LOG10: '常用对数',
  MOD: '取余数',
  MROUND: '舍入到指定倍数',
  MULTINOMIAL: '多项式系数',
  ODD: '向上舍入到奇数',
  PI: '圆周率',
  POWER: '乘幂',
  PRODUCT: '乘积',
  QUOTIENT: '整除商',
  RADIANS: '角度转弧度',
  RAND: '随机数',
  RANDBETWEEN: '区间随机整数',
  ROMAN: '阿拉伯数字转罗马数字',
  ROUND: '四舍五入',
  ROUNDDOWN: '向下舍入',
  ROUNDUP: '向上舍入',
  SEC: '正割',
  SECH: '双曲正割',
  SEQUENCE: '生成序列',
  SERIESSUM: '幂级数求和',
  SIGN: '符号',
  SIN: '正弦',
  SINH: '双曲正弦',
  SQRT: '平方根',
  SQRTPI: '圆周率平方根',
  SUBTOTAL: '分类汇总',
  SUM: '求和',
  SUMIF: '按条件求和',
  SUMIFS: '多条件求和',
  SUMPRODUCT: '数组乘积求和',
  SUMSQ: '平方和',
  SUMX2MY2: '平方差之和',
  SUMX2PY2: '平方和之和',
  SUMXMY2: '差值平方和',
  TAN: '正切',
  TANH: '双曲正切',
  TRUNC: '截断小数',

  ADDRESS: '根据行列号生成地址',
  CHOOSE: '按序号选择值',
  COLUMN: '返回列号',
  COLUMNS: '返回列数',
  FILTER: '按条件筛选',
  FORMULATEXT: '返回单元格公式文本',
  HLOOKUP: '按行查找',
  HSTACK: '横向拼接数组',
  HYPERLINK: '创建超链接',
  INDEX: '按位置取值',
  MATCH: '查找匹配位置',
  OFFSET: '按偏移取值',
  ROW: '返回行号',
  ROWS: '返回行数',
  SORT: '排序',
  TRANSPOSE: '转置数组',
  UNIQUE: '提取唯一值',
  VLOOKUP: '按列查找',
  VSTACK: '纵向拼接数组',
  XLOOKUP: '通用查找',

  AND: '逻辑与',
  FALSE: '逻辑假',
  IF: '条件判断',
  IFERROR: '出错时返回备用值',
  IFNA: '无匹配时返回备用值',
  IFS: '多条件判断',
  NOT: '逻辑非',
  OR: '逻辑或',
  SWITCH: '按值匹配分支',
  TRUE: '逻辑真',
  XOR: '逻辑异或',

  CHAR: '按编码返回字符',
  CLEAN: '删除不可打印字符',
  CODE: '返回字符编码',
  CONCATENATE: '连接文本',
  CONCAT: '连接文本',
  EXACT: '区分大小写比较文本',
  FIND: '区分大小写查找文本',
  LEFT: '从左侧截取文本',
  LEN: '文本长度',
  LOWER: '转为小写',
  MID: '截取中间文本',
  PROPER: '单词首字母大写',
  REPLACE: '按位置替换文本',
  REPT: '重复文本',
  RIGHT: '从右侧截取文本',
  SEARCH: '不区分大小写查找文本',
  SPLIT: '按分隔符拆分文本',
  SUBSTITUTE: '替换指定文本',
  T: '返回文本',
  TEXT: '按格式转换文本',
  TEXTJOIN: '按分隔符连接文本',
  TRIM: '去除多余空格',
  UNICHAR: '按 Unicode 返回字符',
  UNICODE: '返回 Unicode 编码',
  UPPER: '转为大写',
  VALUE: '文本转数值',

  DATE: '构造日期',
  DATEDIF: '计算日期差',
  DATEVALUE: '文本转日期值',
  DAY: '返回日',
  DAYS: '计算天数差',
  DAYS360: '按 360 天计算天数差',
  EDATE: '按月偏移日期',
  EOMONTH: '月末日期',
  HOUR: '返回小时',
  INTERVAL: '生成时间区间',
  ISOWEEKNUM: 'ISO 周数',
  MINUTE: '返回分钟',
  MONTH: '返回月份',
  NETWORKDAYS: '工作日天数',
  'NETWORKDAYS.INTL': '自定义工作日天数',
  NOW: '当前日期和时间',
  SECOND: '返回秒',
  TIME: '构造时间',
  TIMEVALUE: '文本转时间值',
  TODAY: '今天的日期',
  WEEKDAY: '返回星期',
  WEEKNUM: '返回周数',
  WORKDAY: '偏移工作日',
  'WORKDAY.INTL': '自定义工作日偏移',
  YEAR: '返回年份',
  YEARFRAC: '年数比例',

  CUMIPMT: '累计利息',
  CUMPRINC: '累计本金',
  DB: '固定余额递减折旧',
  DDB: '双倍余额递减折旧',
  DOLLARDE: '美元分数转小数',
  DOLLARFR: '美元小数转分数',
  EFFECT: '实际利率',
  FV: '未来值',
  FVSCHEDULE: '变动利率未来值',
  IPMT: '利息部分',
  IRR: '内部收益率',
  ISPMT: '等额本金利息',
  MIRR: '修正内部收益率',
  NOMINAL: '名义利率',
  NPER: '期数',
  NPV: '净现值',
  PDURATION: '达到目标所需期数',
  PMT: '每期付款额',
  PPMT: '本金部分',
  PV: '现值',
  RATE: '每期利率',
  RRI: '复合增长率',
  SLN: '直线折旧',
  SYD: '年数总和折旧',
  TBILLEQ: '国库券等效收益率',
  TBILLPRICE: '国库券价格',
  TBILLYIELD: '国库券收益率',
  XIRR: '不定期内部收益率',
  XNPV: '不定期净现值',

  DAVERAGE: '数据库条件平均值',
  DCOUNT: '数据库数字计数',
  DCOUNTA: '数据库非空计数',
  DGET: '数据库提取单值',
  DMAX: '数据库最大值',
  DMIN: '数据库最小值',
  DPRODUCT: '数据库乘积',
  DSTDEV: '数据库样本标准差',
  DSTDEVP: '数据库总体标准差',
  DSUM: '数据库条件求和',
  DVAR: '数据库样本方差',
  DVARP: '数据库总体方差',

  ISBINARY: '判断是否二进制数',
  ISBLANK: '判断是否空白',
  ISERR: '判断是否为普通错误',
  ISERROR: '判断是否为错误',
  ISEVEN: '判断是否为偶数',
  ISFORMULA: '判断是否为公式',
  ISLOGICAL: '判断是否为逻辑值',
  ISNA: '判断是否为 #N/A',
  ISNONTEXT: '判断是否非文本',
  ISNUMBER: '判断是否为数字',
  ISODD: '判断是否为奇数',
  ISREF: '判断是否为引用',
  ISTEXT: '判断是否为文本',
  N: '转为数值',
  NA: '返回 #N/A',
  SHEET: '返回工作表序号',
  SHEETS: '返回工作表数量',
  VERSION: '返回版本号',

  ARRAY_CONSTRAIN: '限制数组尺寸',
  ARRAYFORMULA: '启用数组公式',
  MAXPOOL: '最大值池化',
  MEDIANPOOL: '中位数池化',
  MMULT: '矩阵乘法',

  AVEDEV: '平均绝对偏差',
  AVERAGE: '算术平均值',
  AVERAGEA: '含文本的平均值',
  AVERAGEIF: '按条件平均',
  MAXA: '含文本最大值',
  MINA: '含文本最小值',
  COUNT: '统计数字单元格数量',
  COUNTA: '统计非空单元格数量',
  COUNTBLANK: '统计空白单元格',
  COUNTUNIQUE: '统计唯一值',
  COUNTIF: '按条件计数',
  COUNTIFS: '多条件计数',
  MAXIFS: '多条件最大值',
  MINIFS: '多条件最小值',
  MAX: '最大值',
  MIN: '最小值',
  MEDIAN: '中位数',
  MODE: '众数',
  GEOMEAN: '几何平均',
  HARMEAN: '调和平均',
  DEVSQ: '偏差平方和',
  CORREL: '相关系数',
  COVAR: '协方差',
  'COVARIANCE.P': '总体协方差',
  'COVARIANCE.S': '样本协方差',
  STDEV: '样本标准差',
  'STDEV.P': '总体标准差',
  'STDEV.S': '样本标准差',
  STDEVA: '含文本样本标准差',
  STDEVP: '总体标准差',
  STDEVPA: '含文本总体标准差',
  VAR: '样本方差',
  'VAR.P': '总体方差',
  'VAR.S': '样本方差',
  VARA: '含文本样本方差',
  VARP: '总体方差',
  VARPA: '含文本总体方差',
  LARGE: '第 N 大的值',
  SMALL: '第 N 小的值',
  RANK: '排名',
  PERCENTILE: '百分位数',
  'PERCENTILE.EXC': '排除百分位数',
  'PERCENTILE.INC': '包含百分位数',
  QUARTILE: '四分位数',
  'QUARTILE.EXC': '排除四分位数',
  'QUARTILE.INC': '包含四分位数',
  SKEW: '偏度',
  'SKEW.P': '总体偏度',
  SLOPE: '线性回归斜率',
  RSQ: '决定系数',
  PEARSON: '皮尔逊相关系数',
  STANDARDIZE: '标准化',
  STEYX: '回归标准误差',
  FISHER: '费雪变换',
  FISHERINV: '费雪逆变换',
  GAUSS: '高斯函数',
  PHI: '正态密度',
  CONFIDENCE: '置信区间',
  'CONFIDENCE.NORM': '正态置信区间',
  'CONFIDENCE.T': 'T 分布置信区间',

  DELTA: '判断两数是否相等',
  ERF: '误差函数',
  ERFC: '互补误差函数',
  COMPLEX: '构造复数',
  IMABS: '复数模',
  IMAGINARY: '复数虚部',
  IMARGUMENT: '复数辐角',
  IMCONJUGATE: '共轭复数',
  IMCOS: '复数余弦',
  IMCOSH: '复数双曲余弦',
  IMCOT: '复数余切',
  IMCSC: '复数余割',
  IMCSCH: '复数双曲余割',
  IMDIV: '复数除法',
  IMEXP: '复数指数',
  IMLN: '复数自然对数',
  IMLOG10: '复数常用对数',
  IMLOG2: '复数二进制对数',
  IMPOWER: '复数乘幂',
  IMPRODUCT: '复数乘积',
  IMREAL: '复数实部',
  IMSEC: '复数正割',
  IMSECH: '复数双曲正割',
  IMSIN: '复数正弦',
  IMSINH: '复数双曲正弦',
  IMSQRT: '复数平方根',
  IMSUB: '复数减法',
  IMSUM: '复数加法',
  IMTAN: '复数正切',
  BIN2DEC: '二进制转十进制',
  BIN2HEX: '二进制转十六进制',
  BIN2OCT: '二进制转八进制',
  DEC2BIN: '十进制转二进制',
  DEC2HEX: '十进制转十六进制',
  DEC2OCT: '十进制转八进制',
  HEX2BIN: '十六进制转二进制',
  HEX2DEC: '十六进制转十进制',
  HEX2OCT: '十六进制转八进制',
  OCT2BIN: '八进制转二进制',
  OCT2DEC: '八进制转十进制',
  OCT2HEX: '八进制转十六进制',
  BITAND: '按位与',
  BITOR: '按位或',
  BITXOR: '按位异或',
  BITLSHIFT: '按位左移',
  BITRSHIFT: '按位右移',
}

const DISTRIBUTION_ZH: Array<[RegExp, string]> = [
  [/^BETA|^BETADIST|^BETAINV/, 'Beta 分布'],
  [/^BINOM|^CRITBINOM/, '二项分布'],
  [/^CHI/, '卡方分布'],
  [/^EXPON/, '指数分布'],
  [/^F(DIST|INV|TEST)/, 'F 分布'],
  [/^GAMMA/, 'Gamma 分布'],
  [/^HYPGEOM/, '超几何分布'],
  [/^LOGNORM/, '对数正态分布'],
  [/^NEGBINOM/, '负二项分布'],
  [/^NORM/, '正态分布'],
  [/^POISSON/, '泊松分布'],
  [/^T(DIST|INV|TEST)/, 'T 分布'],
  [/^WEIBULL/, 'Weibull 分布'],
]

function fallbackDescription(name: string, category: string): string {
  const categoryZh = CATEGORY_ZH[category] ?? category
  if (name.startsWith('BESSEL')) return '贝塞尔函数'
  if (/^BIT/.test(name)) return '按位运算'
  if (/^IM/.test(name)) return '复数运算'
  if (/^IS/.test(name)) return '信息判断'
  for (const [pattern, label] of DISTRIBUTION_ZH) {
    if (!pattern.test(name)) continue
    if (/INV/.test(name)) return `${label}反函数`
    if (/TEST/.test(name)) return `${label}检验`
    return label
  }
  if (/DIST$/.test(name)) return '概率分布'
  if (/INV$/.test(name)) return '分布反函数'
  if (/TEST$/.test(name)) return '统计检验'
  return `${categoryZh}函数`
}

/** 从 HyperFormula 实例提取函数列表（中文描述 + 示例），用于公式提示 */
export function buildFormulaFunctions(hf: HyperFormula): FormulaFunction[] {
  return hf
    .getAvailableFunctions()
    .filter((entry) => !entry.canonicalName.startsWith('HF.'))
    .map((entry) => {
      const details = hf.getFunctionDetails(entry.canonicalName)
      return {
        name: entry.canonicalName,
        description:
          ZH_DESCRIPTIONS[entry.canonicalName] ??
          fallbackDescription(entry.canonicalName, entry.category),
        category: CATEGORY_ZH[entry.category] ?? entry.category,
        example: details?.examples?.[0],
      }
    })
}

function quoteState(text: string): { inString: boolean; inSheet: boolean } {
  let inString = false
  let inSheet = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++
        else inString = false
      }
      continue
    }
    if (inSheet) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++
        else inSheet = false
      }
      continue
    }
    if (ch === '"') inString = true
    else if (ch === "'") inSheet = true
  }
  return { inString, inSheet }
}

/**
 * 根据公式文本与光标位置给出函数补全建议。
 * 只在 `=` 开头、标识符上下文且不在字符串 / 工作表名内时生效。
 */
export function formulaSuggestions(
  functions: FormulaFunction[],
  value: string,
  caret: number,
  limit = 8,
): FormulaSuggestionContext | null {
  if (!value.trimStart().startsWith('=')) return null
  const pos = Math.max(0, Math.min(caret, value.length))
  const before = value.slice(0, pos)
  const quotes = quoteState(before)
  if (quotes.inString || quotes.inSheet) return null

  const match = /([\p{L}_][\p{L}\p{N}_.]*)$/u.exec(before)
  if (!match) return null
  const token = match[1]
  const start = pos - token.length
  const prev = start > 0 ? before[start - 1] : ''
  if (prev && prev !== '=' && !/[+\-*/^&%<>,(\s]/.test(prev)) return null

  const prefix = token.toUpperCase()
  const items = functions
    .filter((fn) => fn.name.toUpperCase().startsWith(prefix))
    .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, limit)
  if (!items.length) return null
  return { items, start, end: pos, token }
}

/** 把建议函数插入公式，自动补上括号并把光标放进括号内 */
export function applyFormulaSuggestion(
  value: string,
  context: FormulaSuggestionContext,
  name: string,
): { value: string; caret: number } {
  const rest = value.slice(context.end)
  const nextChar = rest.trimStart()[0]
  const suffix = nextChar === '(' || nextChar === ')' ? '' : '()'
  const nextValue = value.slice(0, context.start) + name + suffix + rest
  return {
    value: nextValue,
    caret: context.start + name.length + (suffix ? 1 : 0),
  }
}
