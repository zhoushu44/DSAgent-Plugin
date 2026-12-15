#!/usr/bin/env python3
"""Read-only XHS note comments using the DSAgent credential gateway.
GET /api/sns/web/v2/comment/page?note_id=...&cursor=&top_comment_id=&image_formats=jpg,webp,avif
签名走同目录 xhs_sign.sign_headers（GET 用 params 构造 content_string）。"""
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
from runtime.dsagent_runtime import http_get, output_result, log, CallThrottle


def unwrap(raw):
    payload = raw.get("payload", raw)
    if isinstance(payload, str):
        payload = json.loads(payload)
    return payload


def _flatten_comments(data) -> list:
    """把 v2 评论接口的嵌套结构拉平：一级评论 + 二级回复，统一字段。"""
    if isinstance(data, str):
        # 网关偶尔把 data 以 JSON 字符串回传，尝试还原
        try:
            data = json.loads(data)
        except Exception:
            data = {}
    if not isinstance(data, dict):
        return []
    out = []
    for c in (data.get("comments") or []):
        if not isinstance(c, dict):
            continue
        content = ((c.get("content") or {}).get("message") or "").strip()
        if content:
            out.append({
                "id": c.get("id", ""),
                "user": (c.get("user_info") or {}).get("nickname", ""),
                "content": content[:300],
                "likes": c.get("like_count", 0),
                "level": 1,
                "ip": c.get("ip_location", ""),
            })
        for s in ((c.get("sub_comments") or []))[:5]:
            s_content = ((s.get("content") or {}).get("message") or "").strip()
            if s_content:
                out.append({
                    "id": s.get("id", ""),
                    "user": (s.get("user_info") or {}).get("nickname", ""),
                    "content": s_content[:300],
                    "likes": s.get("like_count", 0),
                    "level": 2,
                    "ip": s.get("ip_location", ""),
                })
    return out


def fetch_comments(note_id, xsec_token, cursor="", top_comment_id=""):
    url = "https://edith.xiaohongshu.com/api/sns/web/v2/comment/page"
    # 注意：参数值里不能出现逗号（签名模块对逗号 safe 不编码，网关 URLSearchParams 会编码成 %2C，
    # 两者不一致就会 406）。image_formats 原值 "jpg,webp,avif" 含逗号，直接去掉（服务端有默认值）。
    params = {
        "note_id": note_id,
        "cursor": cursor,
        "top_comment_id": top_comment_id,
    }
    if xsec_token:
        params["xsec_token"] = xsec_token
    cookie = os.environ.get("DSAGENT_COOKIE", "")
    signed, _ = sign_headers("GET", url, cookie, params=params)
    headers = {
        "Referer": "https://www.xiaohongshu.com/explore/" + note_id,
        "Accept": "application/json, text/plain, */*",
    }
    headers.update(signed)
    raw = http_get(url, platform="xhs", params=params, headers=headers,
                   timeout=30, inject_token=False)
    return unwrap(raw)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("note_id")
    parser.add_argument("xsec_token", nargs="?", default="")
    parser.add_argument("--pages", type=int, default=1, help="最多翻几页（默认1页，每页约20条）")
    args = parser.parse_args()

    all_comments = []
    cursor = ""
    top_comment_id = ""
    throttle = CallThrottle(min_interval=3.0, jitter=1.0)
    for page in range(max(1, args.pages)):
        throttle.wait()
        payload = fetch_comments(args.note_id, args.xsec_token, cursor, top_comment_id)
        if not isinstance(payload, dict):
            output_result({"ok": False, "error": f"响应不是对象：{str(payload)[:300]}"})
            sys.exit(1)
        if payload.get("code") != 0 or payload.get("success") is False:
            output_result({"ok": False,
                           "error": payload.get("msg") or str(payload)[:500],
                           "code": payload.get("code")})
            sys.exit(1)
        data = payload.get("data") or {}
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except Exception:
                data = {}
        if not isinstance(data, dict):
            output_result({"ok": False, "error": f"data 段异常：{str(data)[:300]}"})
            sys.exit(1)
        batch = _flatten_comments(data)
        all_comments.extend(batch)
        log(f"[评论] 第{page + 1}页 +{len(batch)} 条，累计 {len(all_comments)}")
        cursor = data.get("cursor") or ""
        if not data.get("has_more") or not cursor:
            break

    output_result({
        "ok": True,
        "note_id": args.note_id,
        "total": len(all_comments),
        "data": all_comments,
    })


if __name__ == "__main__":
    main()
