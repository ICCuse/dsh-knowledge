/**
 * dsh-knowledge — bridge the agent into the user's global knowledge base at
 * D:\knowledge (the same Markdown + YAML frontmatter library the Codex
 * `kb.cmd` CLI writes). Four tools:
 *
 * - `kb_add`       write one note, byte-compatible with the Python kb CLI:
 *                  slugify/unique_path/frontmatter semantics replicated here
 *                  (no shell, no encoding loss).
 * - `kb_search`    keyword scan over notes (title > tags > content scoring),
 *                  mirroring `kb search --no-llm` output shape.
 * - `kb_show`      locate a note by title/path/tag and return its full text.
 * - `kb_timeline`  append one line to notes/99_时间线.md (the "失联等于白写"
 *                  sync the knowledge skill mandates after every writeback).
 *
 * The Python CLI stays authoritative for the heavy read side (ask/reflect/
 * map/ingest); this package owns the deterministic write + quick-read surface
 * so the agent can participate in the shared library without shell encodings.
 * @module @deepseek-ai/dsh-knowledge
 */
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
export const name = 'dsh-knowledge';
export const inject = ['tools'];
/** Note types mirroring kb/config.py DIRS. */
const NOTE_TYPES = [
    'source', 'reference', 'lesson', 'pattern', 'preference',
    'project', 'concept', 'moc', 'decision', 'note',
];
/** Type -> relative directory under <kbRoot>/notes (kb/config.py DIRS). */
const TYPE_DIRS = Object.freeze({
    source: 'sources',
    reference: 'references',
    lesson: 'lessons',
    pattern: 'patterns',
    preference: 'preferences',
    project: 'projects',
    concept: 'concepts',
    moc: 'moc',
    decision: 'decisions',
    note: 'notes',
});
export const Config = z.object({
    kbRoot: z.string().default('D:\\knowledge'),
    maxSearchResults: z.number().default(8),
});
/** Fail-loud integer validation. */
function validateInt(label, value, fallback) {
    const resolved = value === undefined ? fallback : value;
    if (!Number.isInteger(resolved) || resolved < 1) {
        throw new Error(`dsh-knowledge: invalid ${label} ${resolved} — must be an integer >= 1`);
    }
    return resolved;
}
/**
 * slugify — replicates kb/ingest.py: NFKC normalize, collapse every char
 * outside `[\w\u4e00-\u9fff]` (JS `\w` = [A-Za-z0-9_]) to `-`, cap at 60,
 * fall back to `untitled`.
 */
export function slugify(title, maxLen = 60) {
    const t = String(title).normalize('NFKC').trim()
        .replace(/[^\w\u4e00-\u9fff]+/gu, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^-+|-+$/g, '');
    return t.slice(0, maxLen) || 'untitled';
}
/** Local ISO timestamp with offset, matching Python astimezone().isoformat(timespec='seconds'). */
export function nowIso(now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const tz = -now.getTimezoneOffset();
    const sign = tz >= 0 ? '+' : '-';
    const abs = Math.abs(tz);
    const offset = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
    const local = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
        + `T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    return `${local}${offset}`;
}
/** First non-empty line, leading/trailing `-*` stripped (kb/cli.py _first_line). */
function firstLine(text) {
    for (const line of text.split(/\r?\n/)) {
        const s = line.trim();
        if (s)
            return s.replace(/^[-*]+/, '').replace(/[-*]+$/, '').trim();
    }
    return '';
}
/** Whether a plain YAML scalar needs quoting (approximates PyYAML's safe emit). */
function needsQuotes(value) {
    if (value === '')
        return true;
    if (/^[\s\-?:,\[\]{}#&*!|>'"%@`]/.test(value))
        return true;
    if (/[:#](\s|$)/.test(value))
        return true;
    if (/^[\d.+-]/.test(value))
        return true;
    if (/^(true|false|null|yes|no|on|off)$/i.test(value))
        return true;
    if (/[{}[\],&*#?|>'"%@`]/.test(value))
        return true;
    if (/^\s|\s$/.test(value))
        return true;
    return false;
}
/** One YAML scalar/array value: strings quoted only when PyYAML would. */
function yamlValue(value) {
    if (typeof value === 'string')
        return needsQuotes(value) ? JSON.stringify(value) : value;
    if (Array.isArray(value))
        return `[${value.map(yamlValue).join(', ')}]`;
    return String(value);
}
/** Emit the frontmatter block exactly like python-frontmatter's dump shape. */
export function frontmatter(meta, content) {
    const lines = ['---'];
    for (const [key, value] of Object.entries(meta)) {
        lines.push(`${key}: ${yamlValue(value)}`);
    }
    lines.push('---', '');
    return `${lines.join('\n')}${content}\n`;
}
/** Parse frontmatter + content from a note's raw text (lenient). */
export function parseNote(text, fallbackTitle) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    const fm = m?.[1] ?? '';
    const content = m?.[2] ?? text;
    const meta = {};
    for (const line of fm.split(/\r?\n/)) {
        const kv = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line.trim());
        if (kv !== null)
            meta[kv[1]] = kv[2].trim().replace(/^"|"$/g, '').replace(/^'|'$/g, '');
    }
    const tags = (meta.tags ?? '')
        .replace(/[[\]"]/g, '')
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean);
    return {
        title: meta.title ?? fallbackTitle,
        type: meta.type ?? 'note',
        tags,
        content,
    };
}
/**
 * Install the plugin: register the four kb tools.
 * @param ctx - plugin context carrying the tools service; disposed with it.
 * @param config - validated {@link Config}.
 */
export function apply(ctx, config) {
    const kbRoot = config.kbRoot.replace(/[\\/]+$/, '');
    const maxSearchResults = validateInt('maxSearchResults', config.maxSearchResults, 8);
    const fsOf = () => ctx.get('fs');
    const notesRoot = `${kbRoot}/notes`;
    /** Recursively walk a directory, returning every file target + rel path. */
    async function walkFiles(fs, target, base, out) {
        let entries;
        try {
            entries = await fs.listDir(target);
        }
        catch {
            return;
        }
        for (const entry of entries) {
            const rel = `${base}/${entry.name}`;
            const child = entry.target ?? await fs.resolve(`${kbRoot}/${rel}`);
            const info = entry.kind !== undefined ? { kind: entry.kind } : await fs.stat(child);
            if (info !== undefined && info.kind === 'dir') {
                await walkFiles(fs, child, rel, out);
            }
            else if (rel.endsWith('.md')) {
                out.push({ path: rel, target: child });
            }
        }
    }
    ctx.tools.register(defineTool({
        name: 'kb_add',
        description: 'Write one note to the global knowledge base (D:\\knowledge), byte-compatible with the Codex kb.cmd CLI: '
            + 'Markdown + YAML frontmatter, typed directories (lesson/pattern/preference/project/reference/concept/moc/'
            + 'decision/note), title slugged to a unique file. Use at task end for the writeback questions: bug root cause '
            + '-> lesson; new findings -> reference; important decisions -> decision (ADR).',
        parameters: {
            title: { type: 'string', required: true, description: 'Note title; becomes the filename (slugged, unique).' },
            body: { type: 'string', description: 'Markdown body. Chinese is fine; keep one note one topic.' },
            type: {
                type: 'string',
                enum: [...NOTE_TYPES],
                description: 'Note type; routes to notes/lessons, notes/references, notes/decisions, etc.',
            },
            tags: { type: 'string', description: 'Comma-separated tags.' },
            project: { type: 'string', description: 'Project name (project type).' },
            domain: { type: 'string', description: 'Domain (e.g. 因果范式/量化/工具/通用).' },
        },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, path: { type: 'string' }, reason: { type: 'string' } } },
            render(_args, value) { return [{ type: 'text', text: JSON.stringify(value) }]; },
        },
        async execute(args, _exec) {
            const a = args;
            const title = typeof a.title === 'string' ? a.title.trim() : '';
            if (title === '')
                throw new Error('kb_add: `title` is required');
            const type = typeof a.type === 'string' && NOTE_TYPES.includes(a.type) ? a.type : 'note';
            const body = typeof a.body === 'string' ? a.body.trim() : '';
            const tags = typeof a.tags === 'string'
                ? a.tags.replace(/，/g, ',').split(',').map(t => t.trim()).filter(Boolean)
                : [];
            const meta = {};
            if (typeof a.project === 'string' && a.project !== '')
                meta.project = a.project;
            if (typeof a.domain === 'string' && a.domain !== '')
                meta.domain = a.domain;
            const fs = fsOf();
            if (fs === undefined)
                return { ok: false, reason: 'fs service unavailable in this deployment' };
            const dir = `${notesRoot}/${TYPE_DIRS[type] ?? 'notes'}`;
            const slug = slugify(title);
            let dest = `${dir}/${slug}.md`;
            let n = 2;
            const fsTarget = async (p) => fs.resolve(p);
            while ((await fs.stat(await fsTarget(dest))) !== undefined) {
                dest = `${dir}/${slug}-${n}.md`;
                n += 1;
            }
            const now = nowIso();
            const content = frontmatter({
                title, type, tags, aliases: [], status: 'reviewed',
                summary: firstLine(body),
                created: now, updated: now, ...meta,
            }, body);
            await fs.writeText(await fsTarget(dest), content);
            const rel = dest.slice(kbRoot.length + 1);
            return { ok: true, path: rel };
        },
    }));
    ctx.tools.register(defineTool({
        name: 'kb_search',
        description: 'Keyword search over the global knowledge base (D:\\knowledge): scores title > tags > content and returns '
            + 'path/title/type + snippet. Run BEFORE starting work that involves the user\'s projects, preferences, or prior '
            + 'work; after compaction; or when asked "do you remember".',
        parameters: {
            query: { type: 'string', required: true, description: 'Keyword(s) to find.' },
            top_k: { type: 'integer', description: 'Max results (default 5).' },
        },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, hits: { type: 'array', items: { type: 'json' } } } },
            render(_args, value) { return [{ type: 'text', text: JSON.stringify(value, null, 1) }]; },
        },
        async execute(args, _exec) {
            const a = args;
            const query = typeof a.query === 'string' ? a.query.trim().toLowerCase() : '';
            if (query === '')
                throw new Error('kb_search: `query` is required');
            const topK = typeof a.top_k === 'number' && Number.isInteger(a.top_k) ? Math.max(1, a.top_k) : 5;
            const fs = fsOf();
            if (fs === undefined)
                return { ok: false, hits: [], reason: 'fs service unavailable in this deployment' };
            const files = [];
            const rootTarget = await fs.resolve(notesRoot);
            await walkFiles(fs, rootTarget, 'notes', files);
            const scored = [];
            for (const file of files) {
                let text;
                try {
                    text = await fs.readText(file.target);
                }
                catch {
                    continue;
                }
                const note = parseNote(text, file.path);
                const titleHit = note.title.toLowerCase().includes(query) ? 3 : 0;
                const tagHit = note.tags.some(tag => tag.toLowerCase().includes(query)) ? 2 : 0;
                const body = note.content.toLowerCase();
                const contentHit = body.includes(query) ? 1 : 0;
                const score = titleHit + tagHit + contentHit;
                if (score === 0)
                    continue;
                const snippet = note.content.replace(/\s+/g, ' ').trim().slice(0, 160);
                scored.push({ path: file.path, title: note.title, type: note.type, snippet, score });
            }
            scored.sort((a, b) => b.score - a.score);
            return { ok: true, hits: scored.slice(0, Math.min(topK, maxSearchResults)) };
        },
    }));
    ctx.tools.register(defineTool({
        name: 'kb_show',
        description: 'Read one note from the global knowledge base in full: locate by title, path, or tag substring and return '
            + 'path + frontmatter + body. Use after kb_search to read the full note.',
        parameters: {
            query: { type: 'string', required: true, description: 'Title / path / tag substring.' },
        },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, path: { type: 'string' }, text: { type: 'string' }, reason: { type: 'string' } } },
            render(_args, value) {
                const v = value;
                return [{ type: 'text', text: v.text ?? JSON.stringify(value) }];
            },
        },
        async execute(args, _exec) {
            const a = args;
            const query = typeof a.query === 'string' ? a.query.trim().toLowerCase() : '';
            if (query === '')
                throw new Error('kb_show: `query` is required');
            const fs = fsOf();
            if (fs === undefined)
                return { ok: false, reason: 'fs service unavailable in this deployment' };
            const files = [];
            await walkFiles(fs, await fs.resolve(notesRoot), 'notes', files);
            let best;
            for (const file of files) {
                let text;
                try {
                    text = await fs.readText(file.target);
                }
                catch {
                    continue;
                }
                const note = parseNote(text, file.path);
                if (note.title.toLowerCase().includes(query) || file.path.toLowerCase().includes(query)
                    || note.tags.some(tag => tag.toLowerCase().includes(query))) {
                    best = { path: file.path, target: file.target, note, text };
                    break;
                }
            }
            if (best === undefined) {
                for (const file of files) {
                    const text = await fs.readText(file.target);
                    if (parseNote(text, file.path).content.toLowerCase().includes(query)) {
                        best = { path: file.path, target: file.target, note: parseNote(text, file.path), text };
                        break;
                    }
                }
            }
            if (best === undefined)
                return { ok: false, reason: 'no matching note found' };
            return { ok: true, path: best.path, text: best.text };
        },
    }));
    ctx.tools.register(defineTool({
        name: 'kb_timeline',
        description: 'Append one line to notes/99_时间线.md (the knowledge-base progress log). MUST be called after every kb_add '
            + 'writeback — "失联等于白写": new sessions recover progress from the timeline. Table-aware: when the timeline '
            + 'uses the date-section table format, a row is appended under today\'s section.',
        parameters: {
            entry: { type: 'string', required: true, description: 'One-line entry, e.g. "lesson: 解决了 dsh web 启动失败（插件产物缺失）".' },
            note: { type: 'string', description: 'Optional note file path for the table 文件 column.' },
        },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, line: { type: 'string' }, reason: { type: 'string' } } },
            render(_args, value) { return [{ type: 'text', text: JSON.stringify(value) }]; },
        },
        async execute(args, _exec) {
            const a = args;
            const entry = typeof a.entry === 'string' ? a.entry.trim() : '';
            if (entry === '')
                throw new Error('kb_timeline: `entry` is required');
            const note = typeof a.note === 'string' ? a.note.trim() : '';
            const fs = fsOf();
            if (fs === undefined)
                return { ok: false, reason: 'fs service unavailable in this deployment' };
            const path = `${notesRoot}/99_时间线.md`;
            const target = await fs.resolve(path);
            const now = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
            const dateKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
            const line = `- ${stamp} ${entry}`;
            const existing = (await fs.stat(target)) !== undefined ? await fs.readText(target) : '';
            let next;
            if (existing === '') {
                next = `# 知识库时间线\n\n## ${dateKey}\n\n| 项 | 内容 | 文件 |\n|----|------|------|\n| 写回 | ${entry} | ${note} |\n`;
            }
            else if (/^\| 项 \|/m.test(existing)) {
                // Table format: append under today's date section (create it if absent).
                const lines = existing.split('\n');
                const dateRe = /^## (\d{4}-\d{2}-\d{2})(?:（|$)/;
                const typeMatch = /^(lesson|reference|decision|pattern|preference|project|concept|moc|note)\s*[:：]\s*(.*)$/i.exec(entry);
                const item = typeMatch === null ? '写回' : typeMatch[1];
                const content = typeMatch === null ? entry : typeMatch[2];
                const row = `| ${item} | ${content} | ${note} |`;
                const todayIdx = lines.findIndex(l => dateRe.test(l) && (l.match(dateRe)?.[1] === dateKey));
                if (todayIdx >= 0) {
                    let lastRow = -1;
                    for (let i = todayIdx + 1; i < lines.length; i++) {
                        if (/^## /.test(lines[i]))
                            break;
                        if (lines[i].startsWith('|') && !/^\|[-\s]+\|/.test(lines[i]))
                            lastRow = i;
                    }
                    if (lastRow >= 0)
                        lines.splice(lastRow + 1, 0, row);
                    else
                        lines.splice(todayIdx + 1, 0, '', '| 项 | 内容 | 文件 |', '|----|------|------|', row);
                }
                else {
                    const before = lines.findIndex(l => /^## /.test(l) && !dateRe.test(l));
                    const section = [`## ${dateKey}`, '', '| 项 | 内容 | 文件 |', '|----|------|------|', row];
                    if (before >= 0)
                        lines.splice(before, 0, ...section);
                    else
                        lines.push('', ...section);
                }
                next = `${lines.join('\n')}\n`;
            }
            else {
                next = existing.endsWith('\n') ? `${existing}${line}\n` : `${existing}\n${line}\n`;
            }
            await fs.writeText(target, next);
            return { ok: true, line };
        },
    }));
}
//# sourceMappingURL=index.js.map