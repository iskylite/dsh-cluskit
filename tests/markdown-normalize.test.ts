import { describe, expect, it } from 'vitest'
import {
  formatMarkdownForDisplay,
  normalizeEscapedNewlines,
} from '../packages/plugin-ops-ui/src/markdown-normalize.ts'

describe('normalizeEscapedNewlines', () => {
  it('restores double-escaped newlines in the screenshot worker report payload', () => {
    const raw =
      '结论：POD2/6/7 共 30 台节点（p[2,6-7]c[0-9]）全部 SSH 可达；以「hy-smi --showpids 无 DCU(KFD) 进程」作为空闲判据，当前空闲节点为 6 台：POD2: p2c0、p2c2、p2c5、p2c6（4 台）；POD6: p6c8、p6c9（2 台）；POD7: 无空闲节点（10 台均检测到 KFD/DCU 进程）。\\n\\n明细：\\n- POD2（10 台）：空闲 p2c0/p2c2/p2c5/p2c6（No KFD PIDs currently running）；占用 p2c1、p2c3、p2c4、p2c7、p2c8、p2c9。\\n- POD6（10 台）：空闲 p6c8、p6c9；占用 p6c0、p6c1、p6c2、p6c3、p6c4、p6c5、p6c6、p6c7。\\n- POD7（10 台）：p7c0–p7c9 全部有 KFD 进程，无空闲节点。\\n\\n证据与时效：本 Run 于 2026-12-20 15:06 对 POD6 剩余节点 p6c[1,3,7-9] 与 POD7 剩余节点 p7c[1-7,9] 执行 hy-smi --showpids。\\n说明：调度侧状态查询 (clusops_state) 因环境缺少 sinfo 不可用。'

    const normalized = normalizeEscapedNewlines(raw)
    expect(normalized).not.toContain('\\n')
    expect(normalized).toContain('。\n\n明细：\n- POD2（10 台）：')
    expect(normalized).toContain('。\n- POD6（10 台）：')
    expect(normalized).toContain('。\n- POD7（10 台）：')
    expect(normalized).toContain('。\n\n证据与时效：')
    expect(normalized).toContain('。\n说明：')
  })

  it('preserves escaped newlines inside inline code spans on single-line text', () => {
    const raw = '请执行 `printf "a\\nb\\n"` 检查\\n\\n完成后回复结果。'
    expect(normalizeEscapedNewlines(raw)).toBe('请执行 `printf "a\\nb\\n"` 检查\n\n完成后回复结果。')
  })

  it('preserves escaped newlines inside fenced code blocks in multiline Markdown', () => {
    const raw = '执行示例：\n```bash\necho -e "a\\nb"\n```\n完成。'
    expect(normalizeEscapedNewlines(raw)).toBe(raw)
  })

  it('unescapes structural and CJK breaks in mixed text while keeping ASCII code escapes', () => {
    const raw = '执行受阻：\n结论：失败。\\n\\n明细：\\n- A\\n说明：可运行 `printf "x\\ny"` 复核。'
    expect(normalizeEscapedNewlines(raw)).toBe(
      '执行受阻：\n结论：失败。\n\n明细：\n- A\n说明：可运行 `printf "x\\ny"` 复核。',
    )
  })

  it('restores double-escaped fenced code blocks when no real newlines exist', () => {
    const raw = '结果：\\n\\n```bash\\nhy-smi\\n```'
    expect(normalizeEscapedNewlines(raw)).toBe('结果：\n\n```bash\nhy-smi\n```')
  })

  it('preserves literal double backslashes and Windows drive paths', () => {
    const raw = '路径为 C:\\new\\n以及字面量 \\\\n。'
    expect(normalizeEscapedNewlines(raw)).toBe('路径为 C:\\new\n以及字面量 \\\\n。')
  })

  it('normalizes escaped newlines after English words followed by a colon', () => {
    const raw = 'Summary:\\n- node A ok\\nNote:\\nAll healthy.'
    expect(normalizeEscapedNewlines(raw)).toBe('Summary:\n- node A ok\nNote:\nAll healthy.')
  })

  it('does not treat an inline triple-backtick code span at line start as an unclosed fence', () => {
    const raw = '```foo```\\n明细：\\n- A\\n\\n说明：正常。'
    expect(normalizeEscapedNewlines(raw)).toBe('```foo```\n明细：\n- A\n\n说明：正常。')
    const mixed = '```foo``` 行内代码\n结论：完成。\\n\\n明细：\\n- B'
    expect(normalizeEscapedNewlines(mixed)).toBe('```foo``` 行内代码\n结论：完成。\n\n明细：\n- B')
  })

  it('returns already-normalized text unchanged', () => {
    const raw = '结论：正常。\n\n- 节点 A：空闲\n- 节点 B：空闲'
    expect(normalizeEscapedNewlines(raw)).toBe(raw)
  })
})

describe('formatMarkdownForDisplay', () => {
  it('adds a GFM hard break only between consecutive prose lines in the screenshot payload', () => {
    const raw =
      '结论：共 30 台。\\n\\n明细：\\n- POD2：空闲 4 台。\\n- POD6：空闲 2 台。\\n\\n证据与时效：本 Run 执行 hy-smi --showpids。\\n说明：调度侧状态查询不可用。'

    const formatted = formatMarkdownForDisplay(raw)
    expect(formatted).toBe(
      '结论：共 30 台。\n\n明细：\n- POD2：空闲 4 台。\n- POD6：空闲 2 台。\n\n证据与时效：本 Run 执行 hy-smi --showpids。  \n说明：调度侧状态查询不可用。',
    )
  })

  it('leaves Markdown tables untouched', () => {
    const raw = '汇总：\n\n| 节点 | 状态 |\n| --- | --- |\n| p2c0 | 空闲 |\n| p2c1 | 占用 |'
    expect(formatMarkdownForDisplay(raw)).toBe(raw)
  })

  it('leaves fenced code blocks untouched', () => {
    const raw = '命令：\n```bash\nline1\nline2\n```\n结束。'
    expect(formatMarkdownForDisplay(raw)).toBe(raw)
  })

  it('does not double-break headings, blockquotes, or explicit hard breaks', () => {
    const raw = '# 标题\n正文一  \n正文二\\\n正文三\n> 引用一\n> 引用二\n---\n尾注'
    expect(formatMarkdownForDisplay(raw)).toBe(raw)
  })
})
