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
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
export declare const name = "dsh-knowledge";
export declare const inject: string[];
export interface Config {
    /** Knowledge base root (default `D:\\knowledge`). */
    kbRoot?: string;
    /** Maximum search results (default 8). */
    maxSearchResults?: number;
}
export declare const Config: z<Config>;
/**
 * slugify — replicates kb/ingest.py: NFKC normalize, collapse every char
 * outside `[\w\u4e00-\u9fff]` (JS `\w` = [A-Za-z0-9_]) to `-`, cap at 60,
 * fall back to `untitled`.
 */
export declare function slugify(title: string, maxLen?: number): string;
/** Local ISO timestamp with offset, matching Python astimezone().isoformat(timespec='seconds'). */
export declare function nowIso(now?: Date): string;
/** Emit the frontmatter block exactly like python-frontmatter's dump shape. */
export declare function frontmatter(meta: Record<string, unknown>, content: string): string;
/** Parse frontmatter + content from a note's raw text (lenient). */
export declare function parseNote(text: string, fallbackTitle: string): {
    title: string;
    type: string;
    tags: string[];
    content: string;
};
/**
 * Install the plugin: register the four kb tools.
 * @param ctx - plugin context carrying the tools service; disposed with it.
 * @param config - validated {@link Config}.
 */
export declare function apply(ctx: Context, config: Config): void;
//# sourceMappingURL=index.d.ts.map