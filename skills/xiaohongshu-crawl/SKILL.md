---
name: xiaohongshu-crawl
description: "小红书数据采集：按关键词搜索笔记、采集笔记详情与评论、用户主页数据，导出 CSV / JSON。触发：小红书、xhs、笔记采集、小红书评论、小红书博主、小红书搜索。排除：小红书内容排版（用 smart-compose）、抖音/知乎数据采集。需绑定 xhs 账号。"
metadata:
  builtin_skill_version: "1.0"
  dsagent:
    display_name: "小红书·数据采集"
    emoji: "📕"
    requires:
      xhs: "小红书账号"
---

# 小红书数据采集

## 概述

本技能用于采集小红书平台的内容数据，包括：
- **搜索笔记**：按关键词搜索笔记列表
- **笔记详情**：获取指定笔记的详细信息（标题、正文、图片、互动数据）
- **评论采集**：采集笔记的评论数据
- **用户主页**：采集用户公开主页信息与笔记列表

## 前置条件

- 必须先在「账号连接」页面绑定小红书账号（xhs 平台）
- 登录态有效期较短（约 1-3 天），过期后需重新登录
- Cookie 中的 `web_session` 是判定登录成功的关键凭证

## 入口命令（必须是正文第一条命令）

运行器把正文里第一条「带技能目录占位符的脚本命令」当作技能入口，
所以关键词搜索必须写在最前，否则用户主页脚本会被当成入口、把关键词拼进 Referer 而报错。
本节不要再出现其他脚本命令行：

> `python "{this_skill_dir}/scripts/search_notes.py" "{keyword}"`

按作者 ID 读主页作品列表用 `xhs-profile-notes` 技能，不在这里。

## 使用方法

直接说你想搜什么就行：
- `搜索小红书 手机壳`
- `小红书搜 穿搭`
- `采集小红书关键词 护肤`

技能会自动提取关键词，搜索笔记并返回结果。

## 采集能力

### 1. 关键词搜索

搜索小红书笔记：

> `python "{this_skill_dir}/scripts/search_notes.py" "{keyword}"`

- 接口：`https://edith.xiaohongshu.com/api/sns/web/v1/search/notes`
- 返回：笔记 ID、标题、描述、点赞数、用户信息
- 支持翻页（page 参数）

### 2. 笔记详情（正文 + 评论数）

先搜索拿到每条笔记的 `xsec_token`，再取正文。令牌必带，不带会被拒：

> `python "{this_skill_dir}/scripts/search_notes.py" "detail:<笔记ID>:<xsec_token>"`

- 返回：正文、发布时间、点赞、收藏、评论数
- 注意：这是经搜索脚本分流的用法，改入口或分流逻辑时两处要一起改

### 3. 评论采集

- **尚未实现，且旧接口已失效**：`/api/sns/web/v1|v2/comment/page` 实测均返回 HTTP 404
- 需要评论数据时，先用浏览器抓包找到现行接口，再补 `note_comments.py`

## 风控注意事项

- 小红书风控等级最高（L3），请求间隔必须 ≥ 3 秒
- 频繁请求会迅速触发风控，导致 Cookie 失效
- 建议使用小号登录
- 采集内容仅供数据分析，不得用于商业用途

## 环境变量

技能执行时，以下环境变量由 DSAgent 插件自动注入：

| 变量 | 说明 |
|------|------|
| `DSAGENT_COOKIE` | 小红书登录 Cookie 字符串 |
| `DSAGENT_PLATFORM` | 平台 ID（xhs） |
| `DSAGENT_ACCOUNT_ID` | 账号 ID |
| `DSAGENT_WORKSPACE` | 工作目录 |
| `DSAGENT_SKILL_ROOT` | 技能根目录 |
| `DSCONNECT_URL` | 本地代理网关地址 |
| `DSCONNECT_TOKEN` | 网关令牌（占位） |
| `DSCONNECT_AGENT_ID` | 智能体 ID |

## 输出格式

采集完成后，通过 stdout 输出 `__DSAGENT_RESULT__` 行，JSON 格式：

```json
{
  "ok": true,
  "data": [
    {
      "note_id": "abc123",
      "title": "超好看的手机壳分享",
      "desc": "...",
      "user": "小红书用户",
      "liked_count": 1234
    }
  ],
  "total": 20,
  "keyword": "手机壳"
}
```

## 工作流

1. 确认用户已在账号连接页面绑定小红书账号（xhs 平台）
2. 从用户请求中提取搜索关键词
3. 执行 `python scripts/search_notes.py "关键词"` 搜索笔记
4. 按需执行 `note_detail.py` 获取详情或 `note_comments.py` 采集评论
5. 读取 stdout 中的 `__DSAGENT_RESULT__` JSON 行，解析结果数据
6. 向用户展示采集结果摘要

## 错误处理

- 小红书风控等级最高（L3），请求间隔必须 >= 3 秒
- Cookie 中 `web_session` 失效时需重新登录（有效期约 1-3 天）
- 频繁请求会触发风控导致 Cookie 失效，建议使用小号
- 采集内容仅供数据分析，不得用于商业用途
