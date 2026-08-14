import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { CallId } from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as Knowledge from '@deepseek-ai/dsh-knowledge'
import { slugify, nowIso, frontmatter, parseNote } from '@deepseek-ai/dsh-knowledge'

/**
 * Behavior suite for the knowledge-base bridge: slugify/frontmatter parity
 * with the Python kb CLI, kb_add (typed dirs, dedup), kb_search (scoring),
 * kb_show, and kb_timeline — all against a fake in-memory fs rooted at a
 * configurable kbRoot.
 */

class FakeFs {
  readonly files = new Map<string, string>()
  readonly dirs = new Set<string>(['fake:/kb'])

  norm(p: string): string {
    return p.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/'
  }

  async resolve(path: string): Promise<{ targetKey: string }> {
    return { targetKey: this.norm(path) }
  }

  private parents(p: string): string[] {
    const parts = p.split('/')
    parts.pop()
    const out: string[] = []
    let cur = ''
    for (const part of parts) {
      cur = cur === '' ? part : `${cur}/${part}`
      out.push(cur)
    }
    return out
  }

  async stat(target: { targetKey: string }): Promise<{ kind: string } | undefined> {
    const key = this.norm(target.targetKey)
    if (this.files.has(key)) return { kind: 'file' }
    if (this.dirs.has(key)) return { kind: 'dir' }
    for (const f of this.files.keys()) {
      if (f.startsWith(`${key}/`)) return { kind: 'dir' }
    }
    return undefined
  }

  async listDir(target: { targetKey: string }): Promise<{ name: string; kind: string; target: { targetKey: string } }[]> {
    const key = this.norm(target.targetKey)
    const children = new Map<string, 'file' | 'dir'>()
    for (const f of this.files.keys()) {
      if (f.startsWith(`${key}/`)) {
        const name = f.slice(key.length + 1).split('/')[0]!
        children.set(name, 'file')
      }
    }
    for (const d of this.dirs.keys()) {
      if (d.startsWith(`${key}/`)) {
        const rest = d.slice(key.length + 1)
        if (rest.includes('/')) continue
        children.set(rest, 'dir')
      }
    }
    return [...children.entries()].map(([name, kind]) => ({ name, kind, target: { targetKey: `${key}/${name}` } }))
  }

  async readText(target: { targetKey: string }): Promise<string> {
    const value = this.files.get(this.norm(target.targetKey))
    if (value === undefined) throw new Error(`missing ${target.targetKey}`)
    return value
  }

  async writeText(target: { targetKey: string }, content: string): Promise<void> {
    const key = this.norm(target.targetKey)
    this.files.set(key, content)
    for (const p of this.parents(key)) this.dirs.add(p)
  }
}

async function harness(): Promise<{ ctx: Context; fs: FakeFs }> {
  const ctx = new Context()
  const fs = new FakeFs()
  await mountAgentLoopTestDependencies(ctx)
  ctx.provide('fs', fs)
  await ctx.plugin(Knowledge, { kbRoot: 'fake:/kb' })
  return { ctx, fs }
}

const signal = new AbortController().signal

async function callTool(ctx: Context, name: string, args: Record<string, unknown>): Promise<unknown> {
  const result = await ctx.tools.execute({ signal, callId: CallId(`k-${name}`), name, arguments: args })
  if (result.isError) throw new Error(`tool ${name} failed: ${result.content.map(b => b.type === 'text' ? b.text : '').join('')}`)
  return result.value
}

describe('slugify / frontmatter parity', () => {
  it('slugifies Chinese titles and collapses separators, capping at 60 chars', () => {
    expect(slugify(' 解决 dsh web 启动失败 (插件产物缺失) ')).toBe('解决-dsh-web-启动失败-插件产物缺失')
    expect(slugify('a  b   c')).toBe('a-b-c')
    expect(slugify('x'.repeat(80)).length).toBe(60)
    expect(slugify('   ')).toBe('untitled')
  })

  it('nowIso matches Python astimezone isoformat shape', () => {
    expect(nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)
  })

  it('frontmatter round-trips through parseNote', () => {
    const text = frontmatter({
      title: '测试笔记', type: 'lesson', tags: ['a', 'b'], aliases: [],
      status: 'reviewed', created: '2026-08-14T12:00:00+08:00', updated: '2026-08-14T12:00:00+08:00',
    }, '正文第一行\n\n正文第二行')
    const note = parseNote(text, 'fallback')
    expect(note.title).toBe('测试笔记')
    expect(note.type).toBe('lesson')
    expect(note.tags).toEqual(['a', 'b'])
    expect(note.content).toContain('正文第一行')
  })
})

describe('kb_add', () => {
  it('writes a typed note with frontmatter and routes to the right directory', async () => {
    const { ctx, fs } = await harness()
    const out = await callTool(ctx, 'kb_add', {
      title: '解决 dsh web 启动失败', type: 'lesson',
      body: '原因：插件产物缺失\n解法：定向重建',
      tags: 'dsh,插件', domain: '工具',
    }) as { ok: boolean; path: string }
    expect(out.ok).toBe(true)
    expect(out.path).toBe('notes/lessons/解决-dsh-web-启动失败.md')
    const text = fs.files.get('fake:/kb/notes/lessons/解决-dsh-web-启动失败.md')
    expect(text).toBeDefined()
    expect(text).toContain('title: 解决 dsh web 启动失败')
    expect(text).toContain('type: lesson')
    expect(text).toContain('tags: [dsh, 插件]')
    expect(text).toContain('domain: 工具')
    expect(text).toContain('status: reviewed')
    expect(text).toContain('created: "')
    expect(text).toContain('原因：插件产物缺失')
  })

  it('deduplicates titles with a numeric suffix', async () => {
    const { ctx, fs } = await harness()
    await callTool(ctx, 'kb_add', { title: '同一标题', type: 'note', body: '第一份' })
    const out = await callTool(ctx, 'kb_add', { title: '同一标题', type: 'note', body: '第二份' }) as { ok: boolean; path: string }
    expect(out.path).toBe('notes/notes/同一标题-2.md')
    expect(fs.files.get('fake:/kb/notes/notes/同一标题.md')).toBeDefined()
  })
})

describe('kb_search / kb_show', () => {
  it('finds notes by title and returns snippet', async () => {
    const { ctx } = await harness()
    await callTool(ctx, 'kb_add', { title: '量化回测的滑点处理', type: 'lesson', body: '滑点要按成交量加权，不能简单固定。' })
    await callTool(ctx, 'kb_add', { title: '无关笔记', type: 'note', body: '今天天气不错。' })
    const out = await callTool(ctx, 'kb_search', { query: '滑点' }) as { ok: boolean; hits: { path: string; title: string; snippet: string }[] }
    expect(out.ok).toBe(true)
    expect(out.hits.length).toBeGreaterThan(0)
    expect(out.hits[0]!.title).toContain('滑点')
    expect(out.hits[0]!.path).toContain('lessons')
  })

  it('kb_show returns the full note text', async () => {
    const { ctx } = await harness()
    await callTool(ctx, 'kb_add', { title: 'ADR-2026-08-14 决策：插件放 base bundle', type: 'decision', body: '决定：挂 base bundle，理由：全员生效。' })
    const out = await callTool(ctx, 'kb_show', { query: 'ADR-2026-08-14' }) as { ok: boolean; text: string }
    expect(out.ok).toBe(true)
    expect(out.text).toContain('type: decision')
    expect(out.text).toContain('决定：挂 base bundle')
  })
})

describe('kb_timeline', () => {
  it('creates the timeline in the table format and appends parsed rows under today', async () => {
    const { ctx, fs } = await harness()
    const now = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    await callTool(ctx, 'kb_timeline', { entry: 'lesson: 解决了 dsh web 启动失败' })
    await callTool(ctx, 'kb_timeline', { entry: 'decision: 插件放 base bundle' })
    const text = fs.files.get('fake:/kb/notes/99_时间线.md')
    expect(text).toBeDefined()
    expect(text).toContain('# 知识库时间线')
    expect(text).toContain(`## ${today}`)
    expect(text).toContain('| 写回 | lesson: 解决了 dsh web 启动失败 |  |')
    expect(text).toContain('| decision | 插件放 base bundle |  |')
  })
})
