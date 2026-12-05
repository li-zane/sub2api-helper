# 四组过载并发开关

在“任务设置 → 过载”直接配置四组账号：

| 分类 | 配置字段 |
| --- | --- |
| 降智长效 | mismatchedLongTerm |
| 不降智长效 | matchedLongTerm |
| 降智轮转 | mismatchedRotation |
| 不降智轮转 | matchedRotation |

每组只有一个启用开关和一个并发上限。关闭组后保留该组账号当前并发，不执行新的过载并发调整；其他组继续按各自开关执行。并发值保留，重新开启后仍可使用。四个上限都是 1–10000 的整数，当前并发已经更低时保留原值。

“跟随全局”和单账号覆盖入口已移除，四组规则在任务设置统一配置。已有单账号覆盖在四组模式下不生效，不能绕过组开关。账号原有的统计和自动调整开关继续决定是否参与自动处理。

过载达到当前固定格阈值，或累计次数阈值后，读取账号有效降智结论和“时效”标签选择对应组。缺少有效结论、未标记长效／轮转、组开关关闭时跳过。读取结论不额外发起模型检测。

组开关关闭后，之前尚未完成的调整会在重试时取消，重启后也遵循当前开关。重新开启允许重新判断此前已取消的操作。相同统计格内已经完成的相同分类与上限不会重复执行。关闭开关不会主动提高已经降低的并发。

开关与并发值分别按组保存，只提交编辑过的字段；多个页面编辑不同组时会保留各自修改。

全局接口：`POST /api/task-settings`。

```json
{
  "overloadAutoCooldown": {
    "stateConcurrencies": {
      "mismatchedLongTerm": 1,
      "matchedLongTerm": 6,
      "mismatchedRotation": 2,
      "matchedRotation": 8
    },
    "stateEnabled": {
      "mismatchedLongTerm": true,
      "matchedLongTerm": true,
      "mismatchedRotation": false,
      "matchedRotation": true
    }
  }
}
```

支持单组补丁，例如 `{"overloadAutoCooldown":{"stateEnabled":{"matchedLongTerm":false}}}`，其他组保持原值。旧配置未保存开关时，四组默认开启。

验证：`npm run test:overload-strategies`。页面验证：`UI_TEST_SCRIPT=test/overload-strategies.browser.js node test/run-ui-regressions.mjs`。
