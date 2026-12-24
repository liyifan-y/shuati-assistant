# OCR Worker JSONL 协议 v1

Rust 侧（`src-tauri/src/services/ocr_service.rs`）与 Python 侧（`worker/ocr/src/ocr_worker.py`）共用。

## 传输

- 启动 worker 进程后，向 **stdin 写入一行 JSON 请求** 并关闭 stdin。
- worker 向 **stdout 逐行输出 JSON 事件**；stderr 仅用于诊断日志，不参与协议。
- 所有文本均为 UTF-8；`PYTHONIOENCODING=utf-8`。
- 取消：Rust 侧直接终止子进程（kill）；已落库的页结果保留，可只对未完成页重跑。
- 安全：worker 不接收、不输出任何模型 API Key；请求中的多余字段被忽略。

## 请求

```json
{
  "protocolVersion": 1,
  "op": "ocr",
  "jobId": "uuid",
  "sourceId": "uuid",
  "pdfPath": "D:/.../sources/ab12/xxx.pdf",
  "imagePaths": { "2": "D:/.../page2.png" },
  "pageNumbers": [1, 2, 3],
  "dpi": 150,
  "confidenceThreshold": 0.8,
  "minChars": 12,
  "garbleThreshold": 0.08
}
```

- `op`：
  - `"ocr"`（默认）：对 `pageNumbers` 逐页 OCR；
  - `"render"`：仅把页面渲染为 PNG（供视觉补跑），额外字段 `outDir`；
  - `"extract_text"`：用 PyMuPDF 抽取整本 PDF 的原生文本层（支持 UniGB/Identity-H 等中文 CMap），不需要 `pageNumbers`，事件为 `started → page_text* → done`。导入/预检优先走此路径，worker 不可用时 Rust 侧退回 pdf-extract。
- `pdfPath` 与 `imagePaths` 二选一：有 `imagePaths[page]` 时优先读图（测试/合成图片），否则用 PyMuPDF 按 `dpi` 渲染 PDF 页。
- `render` 额外字段 `outDir`：PNG 输出目录。
- `extract_text` 只需 `pdfPath`；加密文件返回 `error{pdf_encrypted}`，损坏文件返回 `error{pdf_corrupt}`。

## 事件（`type` 字段区分）

| type | 字段 | 说明 |
|---|---|---|
| `started` | `jobId, protocolVersion, totalPages` | 开始处理 |
| `progress` | `jobId, completedPages, totalPages, currentPage` | 某页开始处理 |
| `page_result` | `jobId, pageNumber, text, blocks[{text, confidence, box[x0,y0,x1,y1]}], avgConfidence, charCount, garbledRatio, quality("good"\|"fair"\|"poor"), qualityReasons[]` | 单页完成；`blocks` 保持识别输出顺序 |
| `page_image` | `jobId, pageNumber, path, width, height` | `render` 操作的单页结果 |
| `page_text` | `jobId, pageNumber, text` | `extract_text` 操作的单页原生文本 |
| `done` | `jobId, completedPages, failedPages` | 全部页处理结束 |
| `error` | `code, message, pageNumber?` | 带 `pageNumber` 表示单页失败（继续下一页）；不带表示致命错误 |

错误码：`bad_request`、`protocol_version_mismatch`、`bad_op`、`ocr_engine_unavailable`、`page_failed`、`render_failed`、`pdf_encrypted`、`pdf_corrupt`、`ocr_worker_error`。

## 质量门禁

worker 输出指标并按请求阈值给出 `quality`：

- `poor`：`charCount == 0`（空白页/图太差）、`avgConfidence < confidenceThreshold`、`garbledRatio > garbleThreshold`、`charCount < minChars`
- `fair`：`avgConfidence < confidenceThreshold + 0.07` 或 `garbledRatio > garbleThreshold / 2.5`
- `good`：其余

阈值来自用户设置（`ocrConfidenceThreshold` / `ocrDpi`），`minChars` 与文字层判定一致（12）。

## Smoke 示例

```bash
echo '{"protocolVersion":1,"op":"ocr","jobId":"smoke","pageNumbers":[1],"dpi":150,"imagePaths":{"1":"tests/fixtures/images/ocr_normal.png"},"confidenceThreshold":0.8,"minChars":12,"garbleThreshold":0.08}' \
  | python worker/ocr/src/ocr_worker.py
```
