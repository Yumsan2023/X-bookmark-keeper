#!/usr/bin/env python3
"""Step 5: Offline Antigravity (`agy` CLI) batch TLDR generator for Long-form Bookmarks.

Zero external Python dependencies. Reads either:
  - A lightweight Pending TLDR Queue exported from the extension (`x-toolkit-tldr-queue`), OR
  - A full/hot backup JSON (`data_sandbox/out/hot_library_backup.json`).

Uses `agy` headless print mode (`agy -p ... --model <slug> --effort low --output-format json --json-schema ...`)
with:
  - Automatic tier routing: 600–1,999 chars -> flash_lite model; >= 2,000 chars -> flash model
  - Automatic skip of unrepaired X Articles (< 400 chars effective body) + pending-repair report
  - Exact FNV-1a 64-bit `source_hash` matching TypeScript `src/db/tldr.ts`
  - Incremental JSONL checkpoint (`tldr_checkpoint.jsonl`) for instant Ctrl+C resume
  - Concurrent worker pool + retries + final `tldr_patch.json` (`x-toolkit-tldr-patch` v1) output

Examples:
  # 1) Inspect eligible counts & tier split without invoking agy:
  python3 data-pipeline/05_batch_tldr.py --backup data_sandbox/out/hot_library_backup.json --dry-run

  # 2) Smoke-test 30 items with agy CLI:
  python3 data-pipeline/05_batch_tldr.py --queue x-toolkit-tldr-queue-2026-11-27.json --limit 30

  # 3) Full run with 4 parallel workers (resume-safe):
  python3 data-pipeline/05_batch_tldr.py --queue x-toolkit-tldr-queue-2026-11-27.json --workers 4
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

TLDR_QUEUE_FORMAT = "x-toolkit-tldr-queue"
TLDR_PATCH_FORMAT = "x-toolkit-tldr-patch"
TLDR_SCHEMA_VERSION = 1

LONG_FORM_MIN_CHARS = 600
X_ARTICLE_UNREPAIRED_MIN_CHARS = 400
FLASH_TIER_MIN_CHARS = 2000

# Default Antigravity CLI model slugs (verified via `agy models`)
DEFAULT_FLASH_LITE_MODEL = "gemini-3.8-flash-low"
DEFAULT_FLASH_MODEL = "gemini-3.8-flash-medium"


def find_agy_bin() -> Optional[str]:
    found = shutil.which("agy")
    if found:
        return found
    local_bin = Path.home() / ".local" / "bin" / "agy"
    if local_bin.exists():
        return str(local_bin)
    return None

BATCH_OUTPUT_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "tweet_id": {"type": "string"},
                    "summary": {"type": "string"},
                    "points": {
                        "type": "array",
                        "items": {"type": "string"},
                        "minItems": 2,
                        "maxItems": 4,
                    },
                },
                "required": ["tweet_id", "summary", "points"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["items"],
    "additionalProperties": False,
}


def compute_source_hash(effective_text: str) -> str:
    """Deterministic 64-bit FNV-1a hex hash matching `src/db/tldr.ts:computeSourceHash`."""
    h = 0xCBF29CE484222325
    prime = 0x100000001B3
    mask = 0xFFFFFFFFFFFFFFFF
    for b in effective_text.encode("utf-8"):
        h ^= b
        h = (h * prime) & mask
    return f"{h:016x}"


def is_x_article_post(post: Dict[str, Any]) -> bool:
    quoted = post.get("quoted") or {}
    tags = post.get("tags") or []
    return (
        post.get("has_article") == 1
        or bool(str(post.get("article_title") or "").strip())
        or bool(str(quoted.get("article_title") or "").strip())
        or bool(str(quoted.get("article_id") or "").strip())
        or "X文章" in tags
    )


def extract_effective_text(post: Dict[str, Any]) -> str:
    """Canonical combined text matching `src/db/tldr.ts:extractEffectiveText`."""
    parts: List[str] = []
    title = str(post.get("article_title") or "").strip()
    if title:
        parts.append(f"标题：{title}")
    body = str(post.get("text") or "").strip()
    if body:
        parts.append(body)
    for item in post.get("thread") or []:
        t = str((item or {}).get("text") or "").strip()
        if t:
            parts.append(t)
    quoted = post.get("quoted") or {}
    q_article = str(quoted.get("article_text") or "").strip()
    if q_article:
        q_title = str(quoted.get("article_title") or "").strip()
        parts.append(f"引用文章《{q_title}》：\n{q_article}" if q_title else f"引用文章：\n{q_article}")
    return "\n\n".join(parts).strip()


def load_queue_items(
    input_path: Path,
    include_existing: bool = False,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, int]]:
    """Load eligible Long-form Bookmark items from either a Pending Queue JSON or a Backup JSON."""
    raw = json.loads(input_path.read_text(encoding="utf-8"))
    stats = {
        "total_scanned": 0,
        "queued": 0,
        "queued_flash_lite": 0,
        "queued_flash": 0,
        "skipped_unrepaired_xarticles": 0,
        "skipped_already_covered": 0,
        "skipped_locked": 0,
    }

    if isinstance(raw, dict) and raw.get("format") == TLDR_QUEUE_FORMAT:
        items = list(raw.get("items") or [])
        unrepaired = list(raw.get("unrepaired_x_articles") or [])
        for it in items:
            if not it.get("source_hash"):
                it["source_hash"] = compute_source_hash(str(it.get("effective_text") or ""))
            if not it.get("recommended_tier"):
                cc = int(it.get("char_count") or len(str(it.get("effective_text") or "")))
                it["recommended_tier"] = "flash" if cc >= FLASH_TIER_MIN_CHARS else "flash_lite"
        stats["total_scanned"] = int((raw.get("stats") or {}).get("total_scanned") or len(items))
        stats["queued"] = len(items)
        stats["queued_flash_lite"] = sum(1 for x in items if x.get("recommended_tier") != "flash")
        stats["queued_flash"] = sum(1 for x in items if x.get("recommended_tier") == "flash")
        stats["skipped_unrepaired_xarticles"] = len(unrepaired)
        return items, unrepaired, stats

    # Otherwise treat as x-toolkit-full backup or legacy bookmark-keeper JSON
    if isinstance(raw, dict) and isinstance(raw.get("bookmarks"), dict):
        posts = raw["bookmarks"].get("posts") or []
    elif isinstance(raw, dict) and isinstance(raw.get("posts"), list):
        posts = raw["posts"]
    elif isinstance(raw, list):
        posts = raw
    else:
        raise ValueError(f"Unsupported input JSON structure: {input_path}")

    items = []
    unrepaired = []
    stats["total_scanned"] = len(posts)

    for p in posts:
        if not isinstance(p, dict):
            continue
        if (p.get("source") or "bookmark") != "bookmark":
            continue
        if (p.get("status") or "active") != "active":
            continue
        is_xart = is_x_article_post(p)
        eff = extract_effective_text(p)
        cc = len(eff)
        if is_xart:
            if cc < X_ARTICLE_UNREPAIRED_MIN_CHARS:
                unrepaired.append(
                    {
                        "tweet_id": str(p.get("tweet_id") or ""),
                        "screen_name": str(p.get("screen_name") or ""),
                        "url": str(p.get("url") or ""),
                        "article_title": str(p.get("article_title") or (p.get("quoted") or {}).get("article_title") or ""),
                        "char_count": cc,
                    }
                )
                continue
        elif cc < LONG_FORM_MIN_CHARS:
            continue

        src_hash = compute_source_hash(eff)
        existing_tldr = p.get("tldr")
        if isinstance(existing_tldr, dict) and str(existing_tldr.get("summary") or "").strip():
            if existing_tldr.get("edited_by_user"):
                stats["skipped_locked"] += 1
                continue
            prev_hash = str(existing_tldr.get("source_hash") or "")
            if (not prev_hash or prev_hash == src_hash) and not include_existing:
                stats["skipped_already_covered"] += 1
                continue

        tier = "flash" if cc >= FLASH_TIER_MIN_CHARS else "flash_lite"
        if tier == "flash":
            stats["queued_flash"] += 1
        else:
            stats["queued_flash_lite"] += 1

        items.append(
            {
                "tweet_id": str(p.get("tweet_id") or ""),
                "screen_name": str(p.get("screen_name") or ""),
                "name": str(p.get("name") or ""),
                "url": str(p.get("url") or ""),
                "lang": str(p.get("lang") or ""),
                "folder": str(p.get("folder") or ""),
                "article_title": str(p.get("article_title") or (p.get("quoted") or {}).get("article_title") or ""),
                "is_x_article": is_xart,
                "char_count": cc,
                "recommended_tier": tier,
                "source_hash": src_hash,
                "effective_text": eff,
            }
        )

    stats["queued"] = len(items)
    stats["skipped_unrepaired_xarticles"] = len(unrepaired)
    return items, unrepaired, stats


def load_checkpoint(ckpt_path: Path) -> Dict[str, Dict[str, Any]]:
    done: Dict[str, Dict[str, Any]] = {}
    if not ckpt_path.exists():
        return done
    for line in ckpt_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rec = json.loads(line)
            tid = str(rec.get("tweet_id") or "").strip()
            if tid and str(rec.get("summary") or "").strip():
                done[tid] = rec
        except Exception:
            continue
    return done


def build_batch_prompt(batch: List[Dict[str, Any]], max_chars_per_post: int = 4500) -> str:
    payload = []
    for it in batch:
        text = str(it.get("effective_text") or "")
        if len(text) > max_chars_per_post:
            half = max_chars_per_post // 2
            text = text[:half] + "\n...[中间已截断]...\n" + text[-half:]
        payload.append(
            {
                "tweet_id": it["tweet_id"],
                "author": f"@{it.get('screen_name', '')}",
                "folder": it.get("folder", ""),
                "text": text,
            }
        )

    instructions = (
        "你是高信息密度的长文书签 TL;DR 提炼专家。请为下面 JSON 数组中的每条长推文/长文章生成结构化中文 TL;DR。\n"
        "严格遵守以下规则：\n"
        "1. 无论原文是英文还是中文，一律使用自然简洁的**简体中文**输出（专有名词、产品名、技术术语保留英文原词）。\n"
        "2. 每条必须包含：\n"
        "   - `tweet_id`：原样返回，禁止修改或遗漏；\n"
        "   - `summary`：1 句核心结论（≤ 40 个汉字），直接点破核心价值/结论/做法，禁止写“作者分享了…”“这篇文章介绍了…”之类的废话开头；\n"
        "   - `points`：2–4 条关键要点（每条 ≤ 50 个汉字），提炼具体论据、步骤、数据、工具或反常识洞察，禁止空洞套话。\n"
        "3. 严禁编造原文中不存在的事实或数据；忠实于原文内容。\n"
        "4. 只输出符合 JSON Schema 的 JSON 对象，不要输出任何额外说明或 Markdown。\n\n"
        "待摘要条目：\n"
        + json.dumps(payload, ensure_ascii=False)
    )
    return instructions


def extract_json_payload(raw_stdout: str) -> Dict[str, Any]:
    """Unwrap `agy --output-format json` envelope or parse raw JSON text."""
    text = raw_stdout.strip()
    if not text:
        raise ValueError("Empty stdout from agy CLI")
    obj = json.loads(text)
    if isinstance(obj, dict):
        if "items" in obj and isinstance(obj["items"], list):
            return obj
        # `agy --output-format json` wraps result in `response` (or `result` / `output`)
        for key in ("response", "result", "output", "text"):
            inner = obj.get(key)
            if isinstance(inner, dict) and isinstance(inner.get("items"), list):
                return inner
            if isinstance(inner, str) and inner.strip():
                s = inner.strip()
                if s.startswith("```"):
                    lines = s.splitlines()
                    s = "\n".join(lines[1:-1] if lines[-1].strip().startswith("```") else lines[1:]).strip()
                parsed_inner = json.loads(s)
                if isinstance(parsed_inner, dict) and isinstance(parsed_inner.get("items"), list):
                    return parsed_inner
    raise ValueError(f"Unexpected JSON structure from agy CLI: {text[:240]}")


def run_agy_batch(
    agy_bin: str,
    batch: List[Dict[str, Any]],
    model: str,
    effort: str,
    schema_path: Path,
    timeout_sec: int,
    max_retries: int = 3,
) -> List[Dict[str, Any]]:
    prompt = build_batch_prompt(batch)
    by_id = {it["tweet_id"]: it for it in batch}
    cmd = [
        agy_bin,
        "-p",
        prompt,
        "--model",
        model,
        "--output-format",
        "json",
        "--json-schema",
        str(schema_path),
        "--print-timeout",
        f"{timeout_sec}s",
        "--disable-slash-commands",
    ]
    if effort:
        cmd.extend(["--effort", effort])

    last_err: Optional[Exception] = None
    for attempt in range(1, max_retries + 1):
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=timeout_sec + 30,
                check=False,
            )
            if proc.returncode != 0:
                err_msg = (proc.stderr or proc.stdout or "").strip()[:300]
                raise RuntimeError(f"agy exited {proc.returncode}: {err_msg}")
            parsed = extract_json_payload(proc.stdout)
            now_ms = int(time.time() * 1000)
            results: List[Dict[str, Any]] = []
            for entry in parsed.get("items") or []:
                tid = str(entry.get("tweet_id") or "").strip()
                summary = str(entry.get("summary") or "").strip()
                pts = [str(x).strip() for x in (entry.get("points") or []) if str(x).strip()][:4]
                if tid in by_id and summary:
                    results.append(
                        {
                            "tweet_id": tid,
                            "summary": summary,
                            "points": pts,
                            "model": model,
                            "generated_at": now_ms,
                            "source_hash": by_id[tid]["source_hash"],
                        }
                    )
            if not results:
                raise ValueError("No valid TLDR items matched batch tweet_ids")
            return results
        except Exception as exc:
            last_err = exc
            if attempt < max_retries:
                backoff = min(30, 3 * (2 ** (attempt - 1)))
                time.sleep(backoff)
    raise RuntimeError(f"Batch failed after {max_retries} attempts: {last_err}")


def write_patch_file(patch_path: Path, records: Dict[str, Dict[str, Any]], runner: str = "agy-cli") -> None:
    patch_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "format": TLDR_PATCH_FORMAT,
        "version": TLDR_SCHEMA_VERSION,
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "runner": runner,
        "items": list(records.values()),
    }
    patch_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def write_unrepaired_report(report_path: Path, unrepaired: List[Dict[str, Any]]) -> None:
    if not unrepaired:
        return
    report_path.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        f"# 待补全 X 文章清单（共 {len(unrepaired)} 条）",
        "",
        "> 以下 `X文章` 有效正文不足 400 字（尚未在扩展里拉取全文），已自动跳过 TLDR 生成，避免看标题臆测摘要。",
        "> 在扩展「同步与补全」里补全全文后，重新导出待摘要队列即可自动纳入下一轮增量 TLDR。",
        "",
    ]
    for idx, it in enumerate(unrepaired[:300], 1):
        title = it.get("article_title") or "(无标题)"
        lines.append(f"{idx}. **@{it.get('screen_name', '')}** · {title}（{it.get('char_count', 0)} 字） — {it.get('url', '')}")
    if len(unrepaired) > 300:
        lines.append(f"\n...其余 {len(unrepaired) - 300} 条详见 JSON 队列文件。")
    report_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def chunk_list(items: List[Any], size: int) -> List[List[Any]]:
    return [items[i : i + size] for i in range(0, len(items), max(1, size))]


def main() -> int:
    parser = argparse.ArgumentParser(description="Batch-generate Chinese TLDRs via Antigravity `agy` CLI")
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--queue", type=Path, help="Pending TLDR Queue JSON exported from extension")
    src.add_argument("--backup", type=Path, help="Full or hot backup JSON (e.g. data_sandbox/out/hot_library_backup.json)")
    parser.add_argument("--out-dir", type=Path, default=Path("data_sandbox/out"), help="Output directory")
    parser.add_argument("--checkpoint", type=Path, default=None, help="JSONL checkpoint path (default: <out-dir>/tldr_checkpoint.jsonl)")
    parser.add_argument("--patch-out", type=Path, default=None, help="Final TLDR Patch JSON path (default: <out-dir>/tldr_patch.json)")
    parser.add_argument("--tier", choices=["all", "flash_lite", "flash"], default="all", help="Filter which model tier to run")
    parser.add_argument("--flash-lite-model", default=DEFAULT_FLASH_LITE_MODEL, help="agy model slug for 600–1999 char posts")
    parser.add_argument("--flash-model", default=DEFAULT_FLASH_MODEL, help="agy model slug for >=2000 char posts")
    parser.add_argument("--effort", default="", choices=["", "low", "medium", "high"], help="Optional override for agy --effort (omit when model slug already includes effort)")
    parser.add_argument("--batch-size", type=int, default=15, help="Posts per agy invocation (recommended 10–20)")
    parser.add_argument("--workers", type=int, default=3, help="Parallel agy workers")
    parser.add_argument("--limit", type=int, default=0, help="Max items to process in this run (0 = all)")
    parser.add_argument("--timeout", type=int, default=240, help="Per-batch timeout in seconds")
    parser.add_argument("--include-existing", action="store_true", help="Include items that already have a fresh TLDR (for model upgrades)")
    parser.add_argument("--dry-run", action="store_true", help="Print eligible counts & write unrepaired report without calling agy")
    parser.add_argument("--export-only", action="store_true", help="Export patch JSON from existing checkpoint without calling agy")
    args = parser.parse_args()

    input_path = args.queue or args.backup
    if not input_path.exists():
        print(f"[ERROR] Input file not found: {input_path}", file=sys.stderr)
        return 1

    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path = args.checkpoint or (out_dir / "tldr_checkpoint.jsonl")
    patch_path = args.patch_out or (out_dir / "tldr_patch.json")

    items, unrepaired, stats = load_queue_items(input_path, include_existing=args.include_existing)
    if unrepaired:
        write_unrepaired_report(out_dir / "unrepaired_x_articles.md", unrepaired)

    done_map = load_checkpoint(ckpt_path)

    if args.export_only:
        write_patch_file(patch_path, done_map)
        print(f"[OK] Exported {len(done_map)} TLDRs from checkpoint -> {patch_path}")
        return 0

    pending = [
        it
        for it in items
        if (args.tier == "all" or it.get("recommended_tier") == args.tier)
        and (
            it["tweet_id"] not in done_map
            or (done_map[it["tweet_id"]].get("source_hash") and done_map[it["tweet_id"]].get("source_hash") != it["source_hash"])
        )
    ]
    if args.limit > 0:
        pending = pending[: args.limit]

    lite_pending = [it for it in pending if it.get("recommended_tier") != "flash"]
    flash_pending = [it for it in pending if it.get("recommended_tier") == "flash"]

    print(
        f"[INFO] Scanned {stats['total_scanned']} | Eligible {stats['queued']} "
        f"(lite {stats['queued_flash_lite']}, flash {stats['queued_flash']}) | "
        f"Skipped unrepaired X Articles: {stats['skipped_unrepaired_xarticles']} | "
        f"Already in checkpoint: {len(done_map)}"
    )
    print(f"[INFO] Pending this run: {len(pending)} (flash_lite={len(lite_pending)}, flash={len(flash_pending)})")

    if args.dry_run:
        if unrepaired:
            print(f"[INFO] Wrote pending-repair X Articles list -> {out_dir / 'unrepaired_x_articles.md'}")
        return 0

    if not pending:
        write_patch_file(patch_path, done_map)
        print(f"[OK] Nothing pending. Final patch up to date ({len(done_map)} items) -> {patch_path}")
        return 0

    agy_bin = find_agy_bin()
    if not agy_bin:
        print(
            "[ERROR] `agy` CLI not found on PATH or ~/.local/bin/agy.\n"
            "  Install Antigravity CLI (`curl -fsSL https://antigravity.google/cli/install.sh | bash`) and re-run.",
            file=sys.stderr,
        )
        return 2

    jobs: List[Tuple[str, List[Dict[str, Any]]]] = []
    for b in chunk_list(lite_pending, args.batch_size):
        jobs.append((args.flash_lite_model, b))
    for b in chunk_list(flash_pending, max(5, args.batch_size // 2)):
        jobs.append((args.flash_model, b))

    lock = threading.Lock()
    completed_items = 0
    failed_batches = 0
    t0 = time.time()

    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as sf:
        json.dump(BATCH_OUTPUT_SCHEMA, sf, ensure_ascii=False)
        schema_path = Path(sf.name)

    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            fut_map = {
                pool.submit(run_agy_batch, agy_bin, batch, model, args.effort, schema_path, args.timeout): (idx + 1, model, len(batch))
                for idx, (model, batch) in enumerate(jobs)
            }
            for fut in concurrent.futures.as_completed(fut_map):
                b_idx, model, b_len = fut_map[fut]
                try:
                    results = fut.result()
                    with lock:
                        with ckpt_path.open("a", encoding="utf-8") as ckpt_f:
                            for rec in results:
                                ckpt_f.write(json.dumps(rec, ensure_ascii=False) + "\n")
                                done_map[rec["tweet_id"]] = rec
                        completed_items += len(results)
                        elapsed = time.time() - t0
                        rate = completed_items / max(0.1, elapsed)
                        print(
                            f"[BATCH {b_idx}/{len(jobs)}] model={model} +{len(results)}/{b_len} "
                            f"| total_done={completed_items}/{len(pending)} ({rate:.1f} posts/s)"
                        )
                except Exception as exc:
                    failed_batches += 1
                    print(f"[WARN] Batch {b_idx}/{len(jobs)} ({model}, {b_len} items) failed: {exc}", file=sys.stderr)
    finally:
        schema_path.unlink(missing_ok=True)
        write_patch_file(patch_path, done_map)

    print(
        f"[DONE] Generated {completed_items} new TLDRs (failed batches: {failed_batches}). "
        f"Total patch items: {len(done_map)} -> {patch_path}"
    )
    return 0 if failed_batches == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
