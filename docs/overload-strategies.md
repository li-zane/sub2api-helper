# 过载处理策略

在“任务设置 → 过载”配置默认处理方式（降并发或冷却）、默认目标并发、默认冷却时长、统计窗口和触发阈值。当前固定格达到阈值，或图表累计达到三倍阈值时触发。没有有效降智结论、没有长效／轮转标签或未配置分类策略时，采用默认处理。

在“Sub2API 配置 → 配置方案 → 按 PlanType 指纹分池策略”中，四组过载策略与分级并发、分级优先级放在一起。先选择方案和 PlanType，每组独立设置：

| 分类 | 字段 |
| --- | --- |
| 降智长效 | mismatchedLongTerm |
| 不降智长效 | matchedLongTerm |
| 降智轮转 | mismatchedRotation |
| 不降智轮转 | matchedRotation |

每组包含启用开关、处理方式、目标并发或冷却时长。关闭某组后跳过该组处理，其余组继续运行。降低并发的目标为 1–10000，当前并发已经更低时保留原值；冷却时长为 1–43200 分钟。冷却只暂停本功能管理的号池记录，到期恢复。已开始的冷却继续遵循记录下来的时长。

选择降并发时，还可为每组独立设置“降并发时长（分钟）”，范围为 0–43200。0 表示不自动恢复，与旧版规则一致；大于 0 时记录本次调整前的并发和固定截止时间，到期自动恢复。持续时间内反复过载不会延长此次截止时间或覆盖原并发。即使关闭规则，已经开始的定时恢复仍会按原截止时间处理。

恢复意图在降低并发前持久化，重启后继续；恢复失败会重试，并通过读回判断请求是否已经成功。若你手动修改了并发，或其他策略已经改动该值或接管其设置，则保留较新的设置。后端切换、账号暂停或检查受限时等待合适状态再处理；已恢复的统计格不会立即重复降低并发。已有无时长规则不会补建自动恢复任务。

四组规则按 Sub2API 配置方案和 PlanType 保存，账号使用其 PlanType 绑定的方案；未绑定时使用当前方案。分类规则优先于默认规则，已有单账号覆盖不能绕过分类规则。账号的过载统计和自动处理开关继续独立决定是否参与处理。读取已有检测结论不会额外发起模型请求。

默认规则通过 `POST /api/task-settings` 的 `overloadAutoCooldown` 保存，字段为 `strategy`、`concurrency`、`cooldownMinutes`、`windowMinutes` 和 `threshold`。四组规则通过已有 `POST /api/sub2api/settings` 保存到 `profiles[].fingerprintPoolPolicies[planType].overload`，其中每组的结构为：

```json
{"enabled":true,"strategy":"reduce-concurrency","concurrency":1,"cooldownMinutes":30,"reductionMinutes":60}
```

处理方式支持 `cooldown` 和 `reduce-concurrency`。未保存独立过载规则的 PlanType 使用任务设置中的默认处理；默认未指定处理方式时采用冷却。旧版任务设置里的 `stateConcurrencies`、`stateEnabled` 等四组数据保留在存储中供兼容读取，运行时和未配置规则的编辑界面均不会用它们覆盖当前默认处理；旧四组数据附带的账号类型开关也不再介入此回退路径。保存某个 PlanType 的独立规则后，以对应 Sub2API 方案中的规则为准。

尚未完成的降并发会在重试前核对当前策略；组关闭、分类改变或切换为冷却后取消旧调整。重启保留策略、冷却期限和恢复意图，相同格内不会重复执行已经完成的同一降并发操作。

验证：`npm run test:overload-strategies`。界面验证：`npm run test:ui:overload`。
