## 改动目的
<!-- 用一两句话说明这次改动解决什么问题 -->

## 确认清单
- [ ] 这项需求**不能**仅通过 `settings.json`（改设置）或 `user_playbook.md`（教教练个人偏好）解决
- [ ] 本地已运行 `scripts/agent-dev.ps1 -ReviewOnly`（静态闸门 + tsc + 单元测试 + AI 审查全部通过）
- [ ] 未新增不必要依赖，未破坏 Riot Vanguard 只读规则和 `src/main/preload.ts` sandbox 安全
