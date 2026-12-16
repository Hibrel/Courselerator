# Courselerator

Courselerator 是一个基于 Tampermonkey 的学习通用户脚本，可自动播放当前章节的任务点，并处理播放过程中出现的防挂机弹题。实现思路参考 [xuexitong-autostudy](https://github.com/DaRin1403/xuexitong-autostudy)。

> 本项目代码由 AI 生成。

## 功能

- 从当前章节第一个内容页开始扫描，依次处理所有视频、音频任务点，已完成的任务点自动跳过。
- 仅当本章任务点全部确认完成后才切换到下一章；页面切换失败或完成状态无法确认时停止，并提示手动处理。
- 自动处理单选、多选、判断题弹题，支持 AI 与顺序尝试策略，答对后自动继续播放。
- 可设置播放倍速与静音、弹题处理策略、AI 接口及连续刷课时长限制。
- 手动开始后保存运行状态，刷新或切换页面后自动恢复。
- 不处理作业、章节测验、考试与文档类任务点，不提供题库检索，也不绕过验证码、人脸识别或平台限制。

## 安装与使用

1. 安装浏览器扩展 [Tampermonkey](https://www.tampermonkey.net/)。
2. 下载 `courselerator.user.js`，拖拽到 Tampermonkey 的配置界面（或新建脚本后粘贴全部内容）。
3. 确认脚本已启用。首次运行时 Tampermonkey 会请求 `GM_xmlhttpRequest` 与 `unsafeWindow` 权限，请按提示允许。
4. 打开学习通课程的学习页面，页面右下角会出现 **Courselerator** 面板。播放参数、弹题策略与时长限制等可在设置页调整。

## 限制与风险

- **使用自动化脚本可能违反课程平台或学校的使用规则，本项目不承担相关风险。**
- 平台调整页面结构后，任务点、目录或弹题选择器可能失效，届时需要更新 `src/platform/chaoxing.js` 或 `src/quiz.js`。
- 任务点是否完成以学习通页面标记及播放模块的判定为准；状态无法确认时脚本会停止，不会猜测或伪造进度。
- AI 配置与运行状态仅保存在本机浏览器存储中；自动恢复不保存视频播放进度。

## 开发

需要 Node.js 20 或更高版本。

```bash
npm install
npm test
npm run build
npm run check
```

构建产物为根目录下的 `courselerator.user.js`。`npm run check` 会运行测试，并检查产物元数据、面板挂载点、体积等。

### 目录结构

```text
src/
  main.js               入口，装配面板、引擎与平台
  ui.js                 Shadow DOM 面板与设置页
  engine.js             运行生命周期、弹题处理与时长限制
  platform/chaoxing.js  学习通页面扫描、播放与章节推进
  quiz.js               弹题 DOM 解析、选择与结果判定
  font.js               弹题字体混淆还原
  ai.js                 OpenAI 兼容接口调用与答案解析
  store.js              配置、运行状态与启动时间存储
  theme.js              强调色预设与解析
  util.js               通用工具
scripts/
  build.mjs             打包油猴脚本
  check-output.mjs      产物检查
tests/                  单元测试
```

## 许可证

[MIT](./LICENSE)
