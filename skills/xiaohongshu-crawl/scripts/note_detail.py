#!/usr/bin/env python3
"""Read-only XHS note detail (body + interact counts) using the DSAgent credential gateway."""
import argparse
import json
import os
import sys

for name in ("stdout", "stderr"):
    stream = getattr(sys, name, None)
    if stream is not None and hasattr(stream, "reconfigure"):
        stream.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CRAWL_SCRIPTS = os.path.join(ROOT, "scripts")
if CRAWL_SCRIPTS not in sys.path:
    sys.path.insert(0, CRAWL_SCRIPTS)
RUNTIME = os.path.join(os.environ.get("DSAGENT_SKILL_ROOT", ""), ".dsagent")
if RUNTIME and RUNTIME not in sys.path:
    sys.path.insert(0, RUNTIME)

from xhs_sign import sign_headers
from runtime.dsagent_runtime import http_post, output_result, log


def unwrap(raw):
    payload = raw.get("payload", raw)
    if isinstance(payload, str):
        payload = json.loads(payload)
    return payload


def fetch(note_id, xsec_token):
    url = "https://edith.xiaohongshu.com/api/sns/web/v1/feed"
    body = {
        "source_note_id": note_id,
        "image_formats": ["jpg", "webp", "avif"],
        "extra": {"need_body_topic": "1"},
        "xsec_source": "pc_search",
        "xsec_token": xsec_token,
    }
    cookie = os.environ.get("DSAGENT_COOKIE", "")
    signed, body_str = sign_headers("POST", url, cookie, payload=body)
    headers = {
        "Content-Type": "application/json;charset=UTF-8",
        "Origin": "https://www.xiaohongshu.com",
        "Referer": "https://www.xiaohongshu.com/explore/" + note_id,
        "Accept": "application/json, text/plain, */*",
    }
    headers.update(signed)
    raw = http_post(url, platform="xhs", json_body=body_str, headers=headers, timeout=30, inject_token=False)
    return unwrap(raw)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("note_id")
    parser.add_argument("xsec_token", nargs="?", default="")
    args = parser.parse_args()
    payload = fetch(args.note_id, args.xsec_token)
    if payload.get("code") != 0 or not payload.get("success", True):
        output_result({"ok": False, "error": payload.get("msg") or str(payload)[:500], "code": payload.get("code")})
        sys.exit(1)
    items = (payload.get("data") or {}).get("items") or []
    if not items:
        output_result({"ok": False, "error": "响应里没有笔记条目", "raw": str(payload)[:500]})
        sys.exit(1)
    nc = items[0].get("note_card") or items[0]
    it = nc.get("interact_info") or {}
    out = {
        "ok": True,
        "note_id": args.note_id,
        "title": nc.get("title") or "",
        "desc": (nc.get("desc") or "")[:1500],
        "time": nc.get("time"),
        "liked": it.get("liked_count"),
        "collected": it.get("collected_count"),
        "comments": it.get("comment_count"),
        "tags": [t.get("name", "") for t in (nc.get("tagList") or [])][:10],
    }
    log(f"[详情] {out['title'][:30]} 赞{out['liked']} 藏{out['collected']} 评{out['comments']}")
    output_result(out)


if __name__ == "__main__":
    main()
