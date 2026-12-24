#!/usr/bin/env python3
"""CPA Study 本地 OCR worker（stdin/stdout JSONL 协议 v1）。

协议：读取 stdin 的一行 JSON 请求，向 stdout 逐行输出事件：
  started -> (progress -> page_result)* -> done/error
请求字段（op = "ocr"）：
  { protocolVersion: 1, op: "ocr", jobId, sourceId, pdfPath | imagePaths, pageNumbers: [1-based], dpi,
    confidenceThreshold, minChars, garbleThreshold }
op = "render"：
  { protocolVersion: 1, op: "render", jobId, pdfPath, pageNumbers, dpi, outDir }
  事件：started -> (page_image)* -> done/error

约束：
  * 不接收、不输出任何模型 API Key；请求中的未知字段一律忽略。
  * 模型（RapidOCR 自带 onnx 文件 / PyMuPDF）随安装包分发，运行时绝不联网下载。
  * 所有诊断信息写 stderr；stdout 只输出协议事件。
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import traceback

PROTOCOL_VERSION = 1


def _setup_stdio() -> None:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:
            pass


def emit(event: dict) -> None:
    sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def emit_error(code: str, message: str, page_number: int | None = None) -> None:
    ev: dict = {"type": "error", "code": code, "message": str(message)[:500]}
    if page_number is not None:
        ev["pageNumber"] = int(page_number)
    emit(ev)


_ENGINE = None


def load_engine():
    global _ENGINE
    if _ENGINE is None:
        from rapidocr_onnxruntime import RapidOCR

        _ENGINE = RapidOCR()
    return _ENGINE


def render_pdf_pages(pdf_path: str, page_numbers: list[int], dpi: int, out_dir: str) -> dict[int, tuple[str, int, int]]:
    import pymupdf

    os.makedirs(out_dir, exist_ok=True)
    doc = pymupdf.open(pdf_path)
    result: dict[int, tuple[str, int, int]] = {}
    zoom = max(36, min(400, int(dpi))) / 72.0
    try:
        for p in page_numbers:
            idx = int(p) - 1
            if idx < 0 or idx >= doc.page_count:
                raise ValueError(f"page {p} out of range (1..{doc.page_count})")
            page = doc[idx]
            pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
            out_path = os.path.join(out_dir, f"page_{int(p)}.png")
            pix.save(out_path)
            result[int(p)] = (out_path, int(pix.width), int(pix.height))
    finally:
        doc.close()
    return result


def _normalize_box(box) -> list[float] | None:
    try:
        pts = [float(x) for pt in box for x in (pt[0], pt[1])]
        xs = pts[0::2]
        ys = pts[1::2]
        return [round(min(xs), 1), round(min(ys), 1), round(max(xs), 1), round(max(ys), 1)]
    except Exception:
        return None


def ocr_image(engine, image_path: str):
    """返回 (blocks, text, avgConfidence, charCount, garbledRatio)。blocks 保持识别输出顺序。"""
    try:
        result, _ = engine(image_path)
    except Exception as exc:  # onnxruntime / 图像解码失败
        raise RuntimeError(f"图像识别失败：{type(exc).__name__}: {exc}") from exc
    blocks: list[dict] = []
    for item in result or []:
        try:
            box, text, score = item[0], str(item[1]), float(item[2])
        except Exception:
            continue
        text = text.strip()
        if not text:
            continue
        blocks.append({"text": text, "confidence": round(score, 4), "box": _normalize_box(box)})
    text = "\n".join(b["text"] for b in blocks)
    char_count = sum(1 for ch in text if not ch.isspace())
    if blocks:
        weights = [max(1, len(b["text"])) for b in blocks]
        avg_conf = sum(b["confidence"] * w for b, w in zip(blocks, weights)) / sum(weights)
    else:
        avg_conf = 0.0
    bad = 0
    for ch in text:
        o = ord(ch)
        if ch in "\ufffd\u25a1\u25a0" or (o < 32 and ch not in "\n\t"):
            bad += 1
    garbled = (bad / char_count) if char_count else 0.0
    return blocks, text, round(avg_conf, 4), char_count, round(garbled, 4)


def assess_quality(avg_conf: float, char_count: int, garbled: float, th: dict) -> tuple[str, list[str]]:
    conf_th = float(th.get("confidenceThreshold", 0.8))
    min_chars = int(th.get("minChars", 12))
    garble_th = float(th.get("garbleThreshold", 0.08))
    reasons: list[str] = []
    if char_count == 0:
        return "poor", ["未识别到文字（空白页或图像质量差）"]
    if avg_conf < conf_th:
        reasons.append(f"平均置信度 {avg_conf:.2f} 低于阈值 {conf_th:.2f}")
    if garbled > garble_th:
        reasons.append(f"乱码/替换符比例 {garbled:.1%} 偏高")
    if char_count < min_chars:
        reasons.append(f"识别文字过少（{char_count} 字）")
    if reasons:
        return "poor", reasons
    if avg_conf < conf_th + 0.07:
        return "fair", [f"平均置信度 {avg_conf:.2f} 接近阈值，建议抽查"]
    if garbled > garble_th / 2.5:
        return "fair", ["存在少量可疑字符，建议抽查"]
    return "good", []


def run_render(req: dict, job_id: str, pages: list[int], dpi: int) -> int:
    pdf_path = req.get("pdfPath")
    out_dir = req.get("outDir") or tempfile.mkdtemp(prefix="cpa_render_")
    emit({"type": "started", "jobId": job_id, "protocolVersion": PROTOCOL_VERSION, "totalPages": len(pages)})
    if not pdf_path:
        emit_error("bad_request", "render 操作需要 pdfPath")
        return 2
    try:
        rendered = render_pdf_pages(str(pdf_path), pages, dpi, str(out_dir))
    except Exception as exc:
        emit_error("render_failed", f"页面渲染失败：{type(exc).__name__}: {exc}")
        return 3
    for p in pages:
        path, w, h = rendered[p]
        emit({"type": "page_image", "jobId": job_id, "pageNumber": int(p), "path": path, "width": w, "height": h})
    emit({"type": "done", "jobId": job_id, "completedPages": len(pages), "failedPages": 0})
    return 0


def run_extract_text(req: dict, job_id: str) -> int:
    """用 PyMuPDF 抽取每页原生文本层（支持 UniGB/Identity-H 等中文 CMap，pdf-extract 不支持的编码）。"""
    import pymupdf

    pdf_path = req.get("pdfPath")
    emit({"type": "started", "jobId": job_id, "protocolVersion": PROTOCOL_VERSION, "totalPages": 0})
    if not pdf_path or not os.path.exists(str(pdf_path)):
        emit_error("pdf_corrupt", "PDF 文件不存在或无法读取")
        return 3
    try:
        doc = pymupdf.open(str(pdf_path))
    except Exception as exc:
        msg = str(exc).lower()
        if "password" in msg or "encrypt" in msg:
            emit_error("pdf_encrypted", "该 PDF 已加密，请先移除密码后再导入")
        else:
            emit_error("pdf_corrupt", f"PDF 文件已损坏或格式不受支持：{type(exc).__name__}")
        return 3
    try:
        if getattr(doc, "needs_pass", False):
            emit_error("pdf_encrypted", "该 PDF 已加密，请先移除密码后再导入")
            return 3
        total = doc.page_count
        if total <= 0:
            emit_error("pdf_corrupt", "PDF 没有可读取的页面")
            return 3
        for i in range(total):
            page = doc.load_page(i)
            try:
                text = page.get_text("text") or ""
            except Exception:
                text = ""
            emit({"type": "page_text", "jobId": job_id, "pageNumber": i + 1, "text": text})
        emit({"type": "done", "jobId": job_id, "completedPages": total, "failedPages": 0})
        return 0
    finally:
        doc.close()


def run_ocr(req: dict, job_id: str, pages: list[int], dpi: int) -> int:
    th = {
        "confidenceThreshold": float(req.get("confidenceThreshold", 0.8)),
        "minChars": int(req.get("minChars", 12)),
        "garbleThreshold": float(req.get("garbleThreshold", 0.08)),
    }
    pdf_path = req.get("pdfPath")
    image_paths = req.get("imagePaths") or {}
    emit({"type": "started", "jobId": job_id, "protocolVersion": PROTOCOL_VERSION, "totalPages": len(pages)})
    try:
        engine = load_engine()
    except Exception as exc:
        emit_error("ocr_engine_unavailable", f"无法加载 RapidOCR 引擎：{type(exc).__name__}: {exc}")
        return 3
    tmpdir = tempfile.mkdtemp(prefix="cpa_ocr_")
    completed = 0
    failed = 0
    try:
        for p in pages:
            try:
                emit({"type": "progress", "jobId": job_id, "completedPages": completed, "totalPages": len(pages), "currentPage": int(p)})
                img = image_paths.get(str(p)) if isinstance(image_paths, dict) else None
                if not img:
                    if not pdf_path:
                        raise ValueError("缺少 pdfPath 或 imagePaths")
                    img = render_pdf_pages(str(pdf_path), [int(p)], dpi, tmpdir)[int(p)][0]
                if not os.path.exists(str(img)):
                    raise FileNotFoundError(f"图像不存在：{img}")
                blocks, text, avg, cc, garbled = ocr_image(engine, str(img))
                quality, reasons = assess_quality(avg, cc, garbled, th)
                emit(
                    {
                        "type": "page_result",
                        "jobId": job_id,
                        "pageNumber": int(p),
                        "text": text,
                        "blocks": blocks,
                        "avgConfidence": avg,
                        "charCount": cc,
                        "garbledRatio": garbled,
                        "quality": quality,
                        "qualityReasons": reasons,
                    }
                )
                completed += 1
            except Exception as exc:
                failed += 1
                emit_error("page_failed", f"第 {p} 页 OCR 失败：{type(exc).__name__}: {exc}", page_number=int(p))
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
    emit({"type": "done", "jobId": job_id, "completedPages": completed, "failedPages": failed})
    return 0


def main() -> int:
    _setup_stdio()
    raw = sys.stdin.readline()
    if not raw or not raw.strip():
        emit_error("bad_request", "缺少请求行（期望一行 JSON）")
        return 1
    try:
        req = json.loads(raw)
    except Exception:
        emit_error("bad_request", "请求不是合法 JSON")
        return 1
    if not isinstance(req, dict):
        emit_error("bad_request", "请求必须是 JSON 对象")
        return 1
    version = req.get("protocolVersion")
    if version != PROTOCOL_VERSION:
        emit_error("protocol_version_mismatch", f"协议版本不匹配：需要 {PROTOCOL_VERSION}，收到 {version}")
        return 2
    job_id = str(req.get("jobId") or "")
    op = str(req.get("op") or "ocr")
    try:
        pages = [int(p) for p in (req.get("pageNumbers") or [])]
        dpi = int(req.get("dpi") or 150)
    except Exception:
        emit_error("bad_request", "pageNumbers / dpi 必须是数字")
        return 2
    if op == "extract_text":
        return run_extract_text(req, job_id)
    if not pages:
        emit_error("bad_request", "pageNumbers 不能为空")
        return 2
    if op == "extract_text":
        return run_extract_text(req, job_id)
    if op == "render":
        return run_render(req, job_id, pages, dpi)
    if op == "ocr":
        return run_ocr(req, job_id, pages, dpi)
    emit_error("bad_op", f"不支持的操作：{op}")
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception:
        traceback.print_exc(file=sys.stderr)
        try:
            emit_error("ocr_worker_error", "OCR worker 内部错误，详见 stderr")
        except Exception:
            pass
        sys.exit(1)
