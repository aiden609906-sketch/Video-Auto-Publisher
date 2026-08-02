# B站封面入口修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 B站自动化在当前发布页准确点击“添加封面”，确认封面制作弹窗打开后继续现有上传流程。

**Architecture:** 在 `Publisher` 内增加 B站专用封面入口方法，避免通用文本点击误选静态“封面”标签。现有双封面上传、完成按钮和弹窗关闭校验保持不变。

**Tech Stack:** TypeScript、Node.js test runner、Playwright Core

## Global Constraints

- 仅修改 B站封面流程。
- 不改变抖音、快手和小红书行为。
- 必须确认“封面制作”弹窗出现后才能上传图片。

---

### Task 1: 修复 B站封面入口

**Files:**
- Modify: `tests/publisher-douyin-fill.test.ts`
- Modify: `src/server/publisher.ts:2336-2357`

**Interfaces:**
- Consumes: `Publisher.uploadBilibiliCovers(page, covers)` 和现有 `hasBilibiliCoverEditor(page)`。
- Produces: `Publisher.openBilibiliCoverPanel(page, timeoutMs): Promise<boolean>`。

- [ ] **Step 1: Write the failing test**

在测试页面中同时放置静态“封面”标签和“添加封面”按钮；按钮点击后才创建“封面制作”弹窗。调用真实 `uploadBilibiliCovers`，断言按钮被点击、弹窗被完成并返回 `true`。

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test --test-name-pattern="bilibili opens the current add-cover control" tests/publisher-douyin-fill.test.ts`

Expected: FAIL，因为现有通用入口误点静态“封面”标签，封面弹窗没有打开。

- [ ] **Step 3: Write minimal implementation**

新增 B站专用入口方法：滚动到封面区域，精确查找“添加封面”，点击后轮询 `hasBilibiliCoverEditor`；只有确认弹窗打开才返回 `true`。`uploadBilibiliCovers` 在入口失败时立即返回 `false`。

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test --test-name-pattern="bilibili opens the current add-cover control" tests/publisher-douyin-fill.test.ts`

Expected: PASS。

- [ ] **Step 5: Run regression verification**

Run: `node --import tsx --test tests/publisher-douyin-fill.test.ts`

Run: `npm run check`

Run: `npm run build`

Expected: 全部通过。
