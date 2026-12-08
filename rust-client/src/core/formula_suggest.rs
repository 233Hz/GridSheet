//! 公式函数补全：函数清单、光标前缀识别与插入。
//!
//! 函数清单来自 formualizer 实际注册的内置函数，避免补全出引擎不支持的名称。
//! 说明与分类使用中文映射，未收录的函数回退到分类名称。

use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormulaFunction {
    pub name: String,
    pub description: String,
    pub category: String,
    pub example: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormulaSuggestionContext {
    pub items: Vec<FormulaFunction>,
    /// 被替换标识符的字符起点（含）。
    pub start: usize,
    /// 光标所在的字符终点（不含）。
    pub end: usize,
    pub token: String,
}

/// 从 formualizer 已注册函数构建补全列表（按名称排序、去重）。
pub fn builtin_functions() -> Vec<FormulaFunction> {
    formualizer::workbook::ensure_builtins_loaded();
    let mut seen = HashSet::new();
    let mut items: Vec<FormulaFunction> =
        formualizer::eval::function_registry::snapshot_registered()
            .into_iter()
            .filter(|(namespace, name, _)| {
                namespace.is_empty()
                    && !name.is_empty()
                    && !name.starts_with("HF.")
                    && !name.starts_with("_xlfn.")
            })
            .filter_map(|(_, name, _)| {
                let upper = name.to_uppercase();
                if !seen.insert(upper.clone()) {
                    return None;
                }
                let category = category_for(&upper);
                Some(FormulaFunction {
                    description: description_for(&upper)
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("{category}函数")),
                    example: format!("{upper}()"),
                    category: category.to_owned(),
                    name: upper,
                })
            })
            .collect();
    items.sort_by(|a, b| a.name.cmp(&b.name));
    items
}

fn category_for(name: &str) -> &'static str {
    if name.starts_with("IS") || matches!(name, "NA" | "N" | "SHEET" | "SHEETS" | "VERSION") {
        return "信息";
    }
    if name.starts_with("IM")
        || name.ends_with("2DEC")
        || name.contains("2HEX")
        || name.contains("2OCT")
        || name.contains("2BIN")
        || name.starts_with("BIT")
        || name.starts_with("ERF")
        || name == "DELTA"
        || name == "COMPLEX"
    {
        return "工程";
    }
    if matches!(
        name,
        "SUM" | "SUMIF" | "SUMIFS" | "SUMPRODUCT" | "SUMSQ" | "PRODUCT"
    ) || name.starts_with("AVERAGE")
        || name.starts_with("COUNT")
        || name.starts_with("MAX")
        || name.starts_with("MIN")
        || name.starts_with("STDEV")
        || name.starts_with("VAR")
        || name.contains("PERCENTILE")
        || name.contains("QUARTILE")
        || matches!(
            name,
            "MEDIAN" | "MODE" | "LARGE" | "SMALL" | "RANK" | "CORREL" | "COVAR"
        )
    {
        return "统计";
    }
    if matches!(
        name,
        "IF" | "IFS"
            | "IFERROR"
            | "IFNA"
            | "AND"
            | "OR"
            | "NOT"
            | "XOR"
            | "SWITCH"
            | "TRUE"
            | "FALSE"
    ) {
        return "逻辑";
    }
    if matches!(
        name,
        "VLOOKUP"
            | "HLOOKUP"
            | "XLOOKUP"
            | "LOOKUP"
            | "INDEX"
            | "MATCH"
            | "OFFSET"
            | "ROW"
            | "ROWS"
            | "COLUMN"
            | "COLUMNS"
            | "FILTER"
            | "SORT"
            | "UNIQUE"
            | "TRANSPOSE"
            | "CHOOSE"
            | "ADDRESS"
            | "HSTACK"
            | "VSTACK"
    ) {
        return "查找与引用";
    }
    if name.starts_with("DATE")
        || name.starts_with("TIME")
        || name.starts_with("YEAR")
        || name.starts_with("MONTH")
        || name.starts_with("DAY")
        || name.starts_with("HOUR")
        || name.starts_with("MINUTE")
        || name.starts_with("SECOND")
        || name.starts_with("WEEK")
        || matches!(
            name,
            "NOW" | "TODAY" | "EDATE" | "EOMONTH" | "DATEDIF" | "NETWORKDAYS"
        )
    {
        return "日期与时间";
    }
    if matches!(
        name,
        "CONCAT"
            | "CONCATENATE"
            | "TEXTJOIN"
            | "LEFT"
            | "RIGHT"
            | "MID"
            | "LEN"
            | "LOWER"
            | "UPPER"
            | "PROPER"
            | "TRIM"
            | "REPLACE"
            | "SUBSTITUTE"
            | "SEARCH"
            | "FIND"
            | "TEXT"
            | "VALUE"
            | "CHAR"
            | "CODE"
            | "EXACT"
            | "REPT"
            | "SPLIT"
    ) {
        return "文本";
    }
    if matches!(
        name,
        "FV" | "PV"
            | "PMT"
            | "NPER"
            | "RATE"
            | "IRR"
            | "NPV"
            | "XIRR"
            | "XNPV"
            | "SLN"
            | "SYD"
            | "DB"
            | "DDB"
            | "IPMT"
            | "PPMT"
            | "EFFECT"
            | "NOMINAL"
    ) {
        return "财务";
    }
    "数学"
}

fn description_for(name: &str) -> Option<&'static str> {
    Some(match name {
        "ABS" => "绝对值",
        "ACOS" => "反余弦",
        "AND" => "逻辑与",
        "AVERAGE" => "算术平均值",
        "AVERAGEIF" => "按条件求平均",
        "AVERAGEIFS" => "多条件求平均",
        "CEILING" => "向上舍入到倍数",
        "CHOOSE" => "按序号选择值",
        "CLEAN" => "删除不可打印字符",
        "COLUMN" => "返回列号",
        "COLUMNS" => "返回列数",
        "CONCAT" | "CONCATENATE" => "连接文本",
        "COUNT" => "统计数值单元格",
        "COUNTA" => "统计非空单元格",
        "COUNTBLANK" => "统计空白单元格",
        "COUNTIF" => "按条件计数",
        "COUNTIFS" => "多条件计数",
        "DATE" => "构造日期",
        "DATEDIF" => "计算日期间隔",
        "DAY" => "返回日",
        "EDATE" => "月份偏移日期",
        "EOMONTH" => "月末日期",
        "EXACT" => "区分大小写比较文本",
        "EXP" => "自然指数",
        "FIND" => "区分大小写查找文本",
        "FLOOR" => "向下舍入到倍数",
        "HLOOKUP" => "按行查找",
        "HOUR" => "返回小时",
        "IF" => "条件判断",
        "IFERROR" => "出错时返回备用值",
        "IFNA" => "未匹配时返回备用值",
        "IFS" => "多条件判断",
        "INDEX" => "按位置取值",
        "INT" => "向下取整",
        "ISBLANK" => "判断是否空白",
        "ISERROR" => "判断是否为错误",
        "ISNA" => "判断是否为 #N/A",
        "ISNUMBER" => "判断是否为数字",
        "ISTEXT" => "判断是否为文本",
        "LEFT" => "从左侧截取文本",
        "LEN" => "文本长度",
        "LN" => "自然对数",
        "LOG" => "对数",
        "LOG10" => "常用对数",
        "LOOKUP" => "查找值",
        "LOWER" => "转为小写",
        "MATCH" => "查找匹配位置",
        "MAX" => "最大值",
        "MEDIAN" => "中位数",
        "MID" => "截取中间文本",
        "MIN" => "最小值",
        "MINUTE" => "返回分钟",
        "MOD" => "取余数",
        "MONTH" => "返回月份",
        "NOW" => "当前日期和时间",
        "NOT" => "逻辑非",
        "NPV" => "净现值",
        "OFFSET" => "按偏移取值",
        "OR" => "逻辑或",
        "PMT" => "每期付款额",
        "POWER" => "乘幂",
        "PRODUCT" => "乘积",
        "PROPER" => "单词首字母大写",
        "RAND" => "随机数",
        "RANDBETWEEN" => "区间随机整数",
        "REPLACE" => "按位置替换文本",
        "REPT" => "重复文本",
        "RIGHT" => "从右侧截取文本",
        "ROMAN" => "阿拉伯数字转罗马数字",
        "ROUND" => "四舍五入",
        "ROUNDDOWN" => "向下舍入",
        "ROUNDUP" => "向上舍入",
        "ROW" => "返回行号",
        "ROWS" => "返回行数",
        "SEARCH" => "不区分大小写查找文本",
        "SECOND" => "返回秒",
        "SIGN" => "符号",
        "SIN" => "正弦",
        "SORT" => "排序",
        "SQRT" => "平方根",
        "SUBSTITUTE" => "替换指定文本",
        "SUBTOTAL" => "分类汇总",
        "SUM" => "求和",
        "SUMIF" => "按条件求和",
        "SUMIFS" => "多条件求和",
        "SUMPRODUCT" => "数组乘积求和",
        "SUMSQ" => "平方和",
        "SWITCH" => "按值匹配分支",
        "TEXT" => "按格式转文本",
        "TEXTJOIN" => "按分隔符连接文本",
        "TIME" => "构造时间",
        "TODAY" => "当前日期",
        "TRANSPOSE" => "转置数组",
        "TRIM" => "去除多余空格",
        "TRUE" | "FALSE" => "逻辑值",
        "UNIQUE" => "获取唯一值",
        "UPPER" => "转为大写",
        "VALUE" => "文本转数值",
        "VLOOKUP" => "按列查找",
        "WEEKDAY" => "返回星期",
        "WORKDAY" => "偏移工作日",
        "XLOOKUP" => "通用查找",
        "XOR" => "逻辑异或",
        "YEAR" => "返回年份",
        "YEARFRAC" => "年分数",
        _ => return None,
    })
}

/// 在光标前识别函数前缀；仅在公式上下文中返回结果。
pub fn formula_suggestions(
    functions: &[FormulaFunction],
    value: &str,
    caret_chars: usize,
    limit: usize,
) -> Option<FormulaSuggestionContext> {
    if !value.trim_start().starts_with('=') {
        return None;
    }
    let chars: Vec<char> = value.chars().collect();
    let pos = caret_chars.min(chars.len());
    let before: String = chars[..pos].iter().collect();
    let quotes = quote_state(&before);
    if quotes.in_string || quotes.in_sheet {
        return None;
    }
    let mut start = pos;
    while start > 0 {
        let ch = chars[start - 1];
        if ch.is_alphanumeric() || ch == '_' || ch == '.' {
            start -= 1;
        } else {
            break;
        }
    }
    if start == pos {
        return None;
    }
    let first = chars[start];
    if !(first.is_alphabetic() || first == '_') {
        return None;
    }
    let prev = start.checked_sub(1).map(|i| chars[i]);
    if let Some(prev) = prev
        && prev != '='
        && !matches!(
            prev,
            '+' | '-'
                | '*'
                | '/'
                | '^'
                | '&'
                | '%'
                | '<'
                | '>'
                | ','
                | '('
                | ')'
                | ' '
                | '\t'
                | '\n'
        )
    {
        return None;
    }
    let token: String = chars[start..pos].iter().collect();
    let prefix = token.to_uppercase();
    let mut items: Vec<FormulaFunction> = functions
        .iter()
        .filter(|function| function.name.starts_with(&prefix))
        .cloned()
        .collect();
    items.sort_by(|a, b| {
        a.name
            .len()
            .cmp(&b.name.len())
            .then_with(|| a.name.cmp(&b.name))
    });
    items.truncate(limit);
    if items.is_empty() {
        return None;
    }
    Some(FormulaSuggestionContext {
        items,
        start,
        end: pos,
        token,
    })
}

/// 把建议函数名写回公式，保留光标位置。
pub fn apply_formula_suggestion(
    value: &str,
    context: &FormulaSuggestionContext,
    name: &str,
) -> (String, usize) {
    let chars: Vec<char> = value.chars().collect();
    let end = context.end.min(chars.len());
    let rest: String = chars[end..].iter().collect();
    let next = rest.trim_start().chars().next();
    let suffix = if matches!(next, Some('(') | Some(')')) {
        ""
    } else {
        "()"
    };
    let mut out: String = chars[..context.start].iter().collect();
    out.push_str(name);
    out.push_str(suffix);
    out.push_str(&rest);
    let caret = context.start + name.chars().count() + usize::from(!suffix.is_empty());
    (out, caret)
}

fn quote_state(text: &str) -> QuoteState {
    let chars: Vec<char> = text.chars().collect();
    let mut state = QuoteState {
        in_string: false,
        in_sheet: false,
    };
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if state.in_string {
            if ch == '"' {
                if chars.get(i + 1) == Some(&'"') {
                    i += 1;
                } else {
                    state.in_string = false;
                }
            }
        } else if state.in_sheet {
            if ch == '\'' {
                if chars.get(i + 1) == Some(&'\'') {
                    i += 1;
                } else {
                    state.in_sheet = false;
                }
            }
        } else if ch == '"' {
            state.in_string = true;
        } else if ch == '\'' {
            state.in_sheet = true;
        }
        i += 1;
    }
    state
}

struct QuoteState {
    in_string: bool,
    in_sheet: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn functions() -> Vec<FormulaFunction> {
        [
            ("SUM", "求和", "数学"),
            ("SUMIF", "条件求和", "数学"),
            ("SUMIFS", "多条件求和", "数学"),
            ("SUMPRODUCT", "数组乘积求和", "数学"),
            ("AVERAGE", "平均值", "统计"),
        ]
        .into_iter()
        .map(|(name, description, category)| FormulaFunction {
            name: name.to_owned(),
            description: description.to_owned(),
            category: category.to_owned(),
            example: format!("{name}()"),
        })
        .collect()
    }

    #[test]
    fn suggests_only_in_formula_context() {
        assert!(formula_suggestions(&functions(), "sum", 3, 8).is_none());
        let result = formula_suggestions(&functions(), "=su", 3, 8).unwrap();
        assert_eq!(
            result
                .items
                .iter()
                .map(|item| item.name.as_str())
                .collect::<Vec<_>>(),
            vec!["SUM", "SUMIF", "SUMIFS", "SUMPRODUCT"]
        );
        assert_eq!(result.start, 1);
        assert_eq!(result.token, "su");
    }

    #[test]
    fn supports_operators_parentheses_and_commas() {
        assert_eq!(
            formula_suggestions(&functions(), "=1+su", 5, 8)
                .unwrap()
                .items[0]
                .name,
            "SUM"
        );
        assert_eq!(
            formula_suggestions(&functions(), "=IF(A1,su", 9, 8)
                .unwrap()
                .items[0]
                .name,
            "SUM"
        );
        assert_eq!(
            formula_suggestions(&functions(), "=ROUND(su", 9, 8)
                .unwrap()
                .items[0]
                .name,
            "SUM"
        );
    }

    #[test]
    fn skips_strings_sheet_names_and_ranges() {
        assert!(formula_suggestions(&functions(), "=\"sum", 5, 8).is_none());
        assert!(formula_suggestions(&functions(), "='su", 4, 8).is_none());
        assert!(formula_suggestions(&functions(), "=A1:su", 6, 8).is_none());
        assert!(formula_suggestions(&functions(), "=SUM!su", 7, 8).is_none());
        assert_eq!(
            formula_suggestions(&functions(), "=\"Bob's\"&su", 11, 8)
                .unwrap()
                .items[0]
                .name,
            "SUM"
        );
    }

    #[test]
    fn applies_suggestion_with_parentheses() {
        let context = formula_suggestions(&functions(), "=su", 3, 8).unwrap();
        assert_eq!(
            apply_formula_suggestion("=su", &context, "SUM"),
            ("=SUM()".to_owned(), 5)
        );
        let context = formula_suggestions(&functions(), "=su(A1)", 3, 8).unwrap();
        assert_eq!(
            apply_formula_suggestion("=su(A1)", &context, "SUM"),
            ("=SUM(A1)".to_owned(), 4)
        );
    }

    #[test]
    fn limits_items_and_orders_by_length() {
        let result = formula_suggestions(&functions(), "=sum", 4, 2).unwrap();
        assert_eq!(
            result
                .items
                .iter()
                .map(|item| item.name.as_str())
                .collect::<Vec<_>>(),
            vec!["SUM", "SUMIF"]
        );
    }

    #[test]
    fn builtins_are_available_and_described() {
        let list = builtin_functions();
        assert!(list.len() > 300, "formualizer builtins: {}", list.len());
        let sum = list.iter().find(|item| item.name == "SUM").unwrap();
        assert_eq!(sum.description, "求和");
        assert!(list.iter().all(|item| !item.description.is_empty()));
    }
}
