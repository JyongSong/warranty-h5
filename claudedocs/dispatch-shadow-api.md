# 自动派单影子期 API（给 SongGPT 读）

只读，没有写接口。两边（warranty-h5 / songgpt）都以这份为准，改格式先改这里。

## 基本
- Base URL：生产 `https://<warranty-h5 域名>`（部署时填）
- 鉴权：`Authorization: Bearer <DISPATCH_SHADOW_API_KEY>`
  - 跟 `REPORT_API_KEY` 是两把不同的 Key。Vercel 环境变量没配时，所有请求一律返回 401
  - songgpt 侧把这把 Key 存进 Secret Manager，不能写进代码，也不能放在命令行参数里
- 响应都是 JSON，带 `Cache-Control: no-store`
- 时间字段是 ISO 8601 UTC 格式（`2026-12-01T01:00:00.000Z`），显示时换算成 KST（UTC+9）
- 错误：`401 {"error":"Unauthorized"}` / `400 {"error":"…"}`（参数不对） / `404`（resource 不存在） / `500 {"error":"데이터 조회에 실패했습니다."}`

## 影子模式是什么
系统设置 `installation.dispatcher.shadowMode = true` 时，自动派单：
1. 照常计算候选人（能力 → 地区 → 20km/10km 分档 → 区县精确匹配 → 本月派单数 → 最久没请求 → 距离）
2. 把结果记录为 `assignmentSource = "SHADOW"` 的候选记录
3. **2026-12-18 起**：照常给推荐技师建一条分配，进「배정 승인 대기」（管理员批准前不发任何请求/短信）。
   管理员批准 = 和推荐一致；不批准、直接分配给别人 = 不一致（记下原因）。
   （2026-12-18 之前：不建分配，开 issue `SHADOW_DISPATCH_MANUAL`「수동 배정 필요 (시범 기간)」交给管理员手动分配）
4. 管理员手动分配时会记下：系统推荐的是谁、是否一致、不一致的原因

## 1. `GET /api/internal/dispatch-shadow/snapshot`
当前**等待管理员决定**的影子订单（11:00 / 16:00 汇报用）：包括没有分配、等管理员手动分配的单，以及推荐技师在「배정 승인 대기」等批准的单。按等待时间从久到近排序，最多 200 条。

```jsonc
{
  "generated_at": "2026-12-01T02:00:00.000Z",
  "shadow_mode_enabled": true,          // false 时说明影子模式已经关了，汇报里要写明
  "waiting_count": 1,
  "orders": [
    {
      "order_id": "…",                  // 后台链接：/backoffice/installations/<order_id>
      "order_number": "ERP-100",        // 自家渠道为 ERP 订单号，CJ 为 CJ 订单号
      "channel": "SELF",                // SELF | CJ | MANUAL …
      "status": "READY_FOR_CANDIDATE_SELECTION",
      "waiting_since": "…",             // 进入当前状态的时间
      "waiting_for": "APPROVAL",        // APPROVAL = 推荐技师在 배정 승인 대기 等批准；MANUAL_ASSIGN = 没有分配，等管理员手动分配
      "pending_installer_id": "…",      // waiting_for=APPROVAL 时等批准的技师，否则 null
      "install_address": "서울 강서구 … 101동 202호",   // 完整地址（用户已同意）。不要传给模型
      "install_date": "2026-12-05",     // 可能为 null（兜底订单没有交期）
      "items_memo": "설치비 (K100) x1",  // ERP 品目原文
      // ── 以下为模拟结果（snapshot 和 comparison.simulation 结构相同）──
      "candidate_run_id": "…",
      "simulated_at": "…",
      "selection_mode": "DISTANCE",     // DISTANCE=按距离 | REGION=距离查询失败，按地区 | 没有候选时可能为 null
      "no_suggestion_reason": null,     // suggested 为 null 时说明原因，见下表
      "excluded_outside_distance_count": 1,   // 地区符合，但在 20km 外或没有坐标、被排除的人数
      "suggested": {                    // 自动分配本来会派给的人。null = 没人可派，由管理员决定
        "installer_id": "…",
        "installer_name": "홍길동",
        "installer_branch": "서울지점",
        "rank": 1,
        "region_tier": "EXACT_DISTRICT",  // EXACT_DISTRICT=区县精确匹配 | REGION_ONLY=只覆盖到大区
        "distance_meters": 3200,          // 只有距离模式才有，否则为 null
        "distance_source": "DRIVING",     // DRIVING=行车距离 | STRAIGHT=直线距离
        "monthly_dispatch_count": 4,      // 本月派单数（已分配 + 已接单 + 已完成，同一订单只算一次）
        "last_requested_at": "…",         // 最近一次被请求的时间（不分来源）
        "decision_reason": "EXACT_DISTRICT / 3.2km / 월 4건"
      },
      "top_candidates": [ /* 前 3 名，结构同 suggested */ ],
      "candidate_count": 4,
      "required_capabilities": ["DOORLOCK"],          // DOORLOCK | WALLPAD_HUB
      "required_aqara_app_capability": "NONE"         // NONE | DOORLOCK_AND_APP | DOORLOCK_AND_APP_AND_HUB
    }
  ]
}
```

注意：
- 这里只包含「有影子记录、有未处理 issue、当前没有进行中的分配」的订单。管理员已经发出请求、正在等技师回应的单不会出现在这里。
- 品目对不上的订单（`ORDER_PRODUCT_REQUIREMENT_UNMAPPED`）没有 issue，所以也不在这里。

## 2. `GET /api/internal/dispatch-shadow/comparison?from=YYYY-MM-DD&to=YYYY-MM-DD`
统计在指定期间（KST，含首尾两天，**最多 62 天**）内做过影子计算的订单，对比三件事：系统推荐、管理员首次分配、最终结果（每周分析用）。同一订单有多次计算时，只取期间内最近的一次。

```jsonc
{
  "from": "…", "to": "…",
  "summary": {
    "simulated_orders": 2,
    "with_suggestion": 1,                 // 系统有推荐人选
    "without_suggestion": 1,
    "human_assigned_with_suggestion": 1,  // 系统有推荐，管理员也已分配
    "matched": 0,
    "match_rate": 0,                      // matched / human_assigned_with_suggestion，分母为 0 时为 null
    "mismatch_reasons": { "CUSTOMER_REQUEST": 1 },   // 没选原因的记为 UNSPECIFIED
    "no_suggestion_reasons": { "NO_CANDIDATE_WITHIN_DISTANCE": 1 }
  },
  "orders": [
    {
      "order_id": "…", "order_number": "…", "channel": "SELF",
      "install_address": "…",             // 完整地址。传给模型前要截到 시·군·구 + 동
      "install_date": "…", "items_memo": "…",
      "simulation": { /* 结构同 snapshot 的模拟结果字段 */ },
      "human": {                          // 影子计算之后第一次「人的决定」：批准系统分配，或直接分配。还没决定时为 null
                                          // （系统建的、还没批准的分配不算人的决定）
        "assignment_id": "…",
        "assigned_at": "…",
        "assignment_source": "MANUAL_DIRECT",   // MANUAL_DIRECT | ADMIN_RETRY（管理员按「再找候选人」）| AUTO
        "decision": "ASSIGNED",                 // APPROVED_SUGGESTION = 批准了系统建的分配；ASSIGNED = 管理员直接分配
        "installer_id": "…", "installer_name": "…", "installer_branch": "…",
        "matched_suggestion": false,      // 系统没有推荐时为 null
        "candidate_rank": 2,              // 人工选的技师在这次影子计算「全部候选」里的名次(1起)；不在候选名单里为 null
        "mismatch_reason": "CUSTOMER_REQUEST",
        "mismatch_reason_label": "고객 지정·요청",
        "manual_note": "고객이 이 기사 원함",   // 管理员填的备注
        "attempt_status": "INSTALLER_ACCEPTED"
      },
      "pending_approval_installer_id": null,   // human 为 null 且系统分配还在 배정 승인 대기 时，等批准的技师
      "final": {
        "order_status": "INSTALLER_ASSIGNED",
        "installer_id": "…", "installer_name": "…",   // 当前负责的技师
        "accepted_installer_id": "…",                  // 影子计算之后第一个接单的技师
        "agent_proxy": false,                          // 是否由总代理代办
        "moved_to_partner": false,                     // 是否转给了 PL
        "request_count_after_simulation": 1            // 影子计算之后一共发了几次请求（拒单、改派会让次数增加）
      }
    }
  ]
}
```

### 不一致原因 `mismatch_reason`
| code | 说明 |
| --- | --- |
| DISTANCE | 거리 (더 가까운 기사) |
| INSTALLER_PREFERENCE | 기사 선호·숙련도 |
| INSTALLER_UNAVAILABLE | 추천 기사 일정 안 됨 |
| PRODUCT | 품목·작업 특성 |
| CUSTOMER_REQUEST | 고객 지정·요청 |
| WORKLOAD | 배정 물량 조절 |
| OTHER | 기타 |

### 没有推荐人选的原因 `no_suggestion_reason`
| code | 说明 |
| --- | --- |
| NO_CANDIDATE_WITHIN_DISTANCE | 地区符合，但 20km 内没人（或没有坐标） |
| ONLY_REGION_MATCH | 距离查询失败，按地区匹配，但只有覆盖到大区的技师 |
| NO_REGION_MATCH | 能力符合，但地区不符合 |
| NO_CAPABILITY_MATCH | 没有能力符合的技师 |
| UNPARSABLE_INSTALL_ADDRESS | 没有安装地址 |
| ORDER_PRODUCT_REQUIREMENT_UNMAPPED | 从品目推不出所需能力 |

## 隐私
- 两个接口都包含完整的客户地址（用户已同意用于日报）。
- **传给模型（每周分析）之前，地址只保留到 시·군·구 + 동**，门牌号、楼号、房号都要去掉。
- 接口不返回客户姓名和电话。
