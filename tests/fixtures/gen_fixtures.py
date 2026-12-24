"""生成合成测试 PDF（全部为自制内容，不含任何真实教材）。

用法：
    python tests/fixtures/gen_fixtures.py

输出到 tests/fixtures/pdf/ 与 tests/fixtures/images/。
"""
from __future__ import annotations

import io
import os
import sys
from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
PDF_DIR = HERE / "pdf"
IMG_DIR = HERE / "images"
PDF_DIR.mkdir(parents=True, exist_ok=True)
IMG_DIR.mkdir(parents=True, exist_ok=True)

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simsun.ttc",
]


def _font(size: int) -> ImageFont.FreeTypeFont:
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    raise RuntimeError("no CJK font found")


def _write_text_page(doc: pymupdf.Document, lines: list[str], fontsize: float = 12) -> None:
    page = doc.new_page(width=595, height=842)
    y = 60.0
    for line in lines:
        page.insert_text((50, y), line, fontname="china-s", fontsize=fontsize)
        y += fontsize * 1.65
        if y > 800:
            break


def make_text_question_pdf() -> Path:
    """文字版题目册：4 页，含目录与两章题目。"""
    doc = pymupdf.open()
    _write_text_page(
        doc,
        [
            "会计习题集（合成测试用）",
            "目录",
            "第一章 会计概述 ................ 2",
            "第二章 存货 .................... 4",
        ],
    )
    _write_text_page(
        doc,
        [
            "第一章 会计概述",
            "一、单项选择题",
            "1. 下列各项中，属于会计基本假设的是（  ）。",
            "A. 权责发生制  B. 会计主体  C. 历史成本  D. 谨慎性",
            "2. 企业对应收账款计提坏账准备，体现的会计信息质量要求是（  ）。",
            "A. 相关性  B. 可比性  C. 谨慎性  D. 及时性",
            "3. 下列各项中，属于企业资产的是（  ）。",
            "A. 租入的设备（短期租赁）  B. 经营租出的设备",
            "C. 计划购买的设备  D. 盘亏的设备",
            "二、多项选择题",
            "4. 下列各项中，属于会计要素的有（  ）。",
            "A. 资产  B. 负债  C. 所有者权益  D. 利润",
        ],
    )
    _write_text_page(
        doc,
        [
            "5. 下列关于会计计量属性的表述中，正确的有（  ）。",
            "A. 历史成本是基本的计量属性",
            "B. 重置成本适用于盘盈资产",
            "C. 可变现净值考虑货币时间价值",
            "D. 公允价值以市场参与者在计量日的有序交易为基础",
            "6. 下列各项中，关于权责发生制的说法正确的有（  ）。",
            "A. 凡是当期已经实现的收入，不论款项是否收付，均应确认为当期收入",
            "B. 凡是不属于当期的收入，即使款项已在当期收付，也不应确认为当期收入",
            "C. 权责发生制以现金收付为确认基础",
            "D. 权责发生制要求收入与其成本费用相互配比",
        ],
    )
    _write_text_page(
        doc,
        [
            "第二章 存货",
            "一、单项选择题",
            "1. 下列各项中，不应计入存货成本的是（  ）。",
            "A. 采购存货的进口关税  B. 入库前的挑选整理费",
            "C. 自然灾害造成的存货毁损净损失  D. 运输途中的合理损耗",
            "2. 甲公司期末库存商品账面余额为 100 万元，可变现净值为 90 万元，",
            "此前未计提存货跌价准备，则期末应计提的存货跌价准备为（  ）万元。",
            "A. 0  B. 10  C. 90  D. 100",
            "二、多项选择题",
            "3. 下列各项中，属于存货的有（  ）。",
            "A. 原材料  B. 在产品  C. 周转材料  D. 工程物资",
        ],
    )
    out = PDF_DIR / "text_question.pdf"
    doc.save(out)
    doc.close()
    return out


def make_answer_book_pdf() -> Path:
    """文字版答案册：2 页，章末答案表 + 解析。"""
    doc = pymupdf.open()
    _write_text_page(
        doc,
        [
            "会计习题集参考答案",
            "第一章 会计概述",
            "一、单项选择题",
            "1. B",
            "【解析】会计基本假设包括会计主体、持续经营、会计分期和货币计量。权责发生制是会计基础，历史成本和谨慎性属于会计信息质量要求或计量属性。",
            "2. C",
            "【解析】谨慎性要求企业对交易或者事项进行会计确认、计量和报告时保持应有的谨慎，不应高估资产或者收益、低估负债或者费用。计提坏账准备体现谨慎性。",
            "3. B",
            "【解析】经营租出的设备属于企业的资产；短期租入的设备不属于企业资产；计划购买的设备尚未取得；盘亏的设备已不在企业控制之下。",
            "二、多项选择题",
            "4. ABCD",
            "【解析】资产、负债、所有者权益、收入、费用和利润均为会计要素。",
        ],
    )
    _write_text_page(
        doc,
        [
            "5. ABD",
            "【解析】可变现净值不考虑货币时间价值，选项 C 错误；其余表述正确。",
            "6. ABD",
            "【解析】权责发生制不以现金收付为确认基础，选项 C 错误。",
            "第二章 存货",
            "一、单项选择题",
            "1. C",
            "【解析】自然灾害造成的存货毁损净损失计入营业外支出，不计入存货成本。",
            "2. B",
            "【解析】应计提存货跌价准备 = 100 - 90 = 10（万元）。",
            "二、多项选择题",
            "3. ABC",
            "【解析】工程物资不属于存货，选项 D 错误。",
        ],
    )
    out = PDF_DIR / "answer_book.pdf"
    doc.save(out)
    doc.close()
    return out


def _text_image(lines: list[str], width: int = 1240, height: int = 1754, fontsize: int = 34, angle: float = 0.0) -> Image.Image:
    img = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(img)
    font = _font(fontsize)
    y = 90
    for line in lines:
        draw.text((90, y), line, fill="black", font=font)
        y += int(fontsize * 1.8)
    if angle:
        img = img.rotate(angle, expand=False, fillcolor="white", resample=Image.BICUBIC)
    return img


def make_scanned_pdf() -> Path:
    """纯扫描版 PDF：两页图像，无文本层。"""
    doc = pymupdf.open()
    pages = [
        [
            "第一章 会计概述",
            "一、单项选择题",
            "1. 会计的基本假设不包括（  ）。",
            "A. 会计主体 B. 持续经营",
            "C. 会计分期 D. 权责发生制",
            "2. 下列各项中，属于会计计量属性的是（  ）。",
            "A. 历史成本 B. 可靠性",
            "C. 相关性 D. 及时性",
        ],
        [
            "第二章 存货",
            "1. 存货的初始计量应当按照（  ）计量。",
            "A. 成本 B. 可变现净值",
            "C. 公允价值 D. 重置成本",
            "2. 下列各项中，不属于存货的是（  ）。",
            "A. 原材料 B. 在产品",
            "C. 库存商品 D. 工程物资",
        ],
    ]
    for idx, lines in enumerate(pages):
        img = _text_image(lines)
        png = IMG_DIR / f"scan_page_{idx + 1}.png"
        img.save(png)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=82)
        page = doc.new_page(width=595, height=842)
        page.insert_image(page.rect, stream=buf.getvalue())
    out = PDF_DIR / "scanned.pdf"
    doc.save(out)
    doc.close()
    return out


def make_mixed_pdf() -> Path:
    """混合版 PDF：第 1、3 页有文本层，第 2 页仅为图像。"""
    doc = pymupdf.open()
    _write_text_page(doc, ["第一章 总论", "1. 会计的本质是（  ）。", "A. 管理活动 B. 信息系统", "C. 经济管理活动 D. 以上都对"])
    img = _text_image(["2. 下列各项中，属于会计职能的是（  ）。", "A. 核算 B. 监督", "C. 预测 D. 以上都对"])
    png = IMG_DIR / "mixed_scan_page_2.png"
    img.save(png)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=82)
    page = doc.new_page(width=595, height=842)
    page.insert_image(page.rect, stream=buf.getvalue())
    _write_text_page(doc, ["3. 判断：会计只服务于企业内部管理者。", "A. 正确 B. 错误"])
    out = PDF_DIR / "mixed.pdf"
    doc.save(out)
    doc.close()
    return out


def make_encrypted_pdf() -> Path:
    doc = pymupdf.open()
    _write_text_page(doc, ["加密文档", "1. 不应被解析的题目"])
    out = PDF_DIR / "encrypted.pdf"
    doc.save(
        out,
        encryption=pymupdf.PDF_ENCRYPT_AES_256,
        user_pw="secret",
        owner_pw="owner-secret",
    )
    doc.close()
    return out


def make_corrupt_pdf() -> Path:
    out = PDF_DIR / "corrupt.pdf"
    out.write_bytes(b"%PDF-1.7\nthis is not a real pdf \x00\x01\x02 truncated")
    return out


def make_blank_pdf() -> Path:
    """无文本层也无图像的空白 PDF（应产生 low_ocr_quality / 空白页警告）。"""
    doc = pymupdf.open()
    doc.new_page(width=595, height=842)
    doc.new_page(width=595, height=842)
    out = PDF_DIR / "blank.pdf"
    doc.save(out)
    doc.close()
    return out


def make_long_pdf() -> Path:
    """8 页文字版 PDF：每页 3 道题，用于多块分块 / 取消 / 恢复 / 缓存测试。"""
    doc = pymupdf.open()
    for p in range(1, 9):
        lines = ["第一章 长期股权投资"]
        for k in range(1, 4):
            no = (p - 1) * 3 + k
            lines.append(f"{no}. 第{no}题题干：下列关于长期股权投资的表述中，正确的是（  ）。")
            lines.append("A. 选项甲  B. 选项乙  C. 选项丙  D. 选项丁")
        _write_text_page(doc, lines)
    out = PDF_DIR / "long_question.pdf"
    doc.save(out)
    doc.close()
    return out


def make_ocr_fixtures() -> None:
    """OCR worker 合成图片：正常中文、低分辨率、倾斜页、空白页、表格页。"""
    normal = _text_image(
        [
            "第一章 会计概述",
            "1. 下列各项中，属于会计基本假设的是（  ）。",
            "A. 权责发生制  B. 会计主体",
            "C. 历史成本    D. 谨慎性",
            "2. 企业对应收账款计提坏账准备，体现的会计信息质量要求是（  ）。",
            "A. 相关性  B. 可比性  C. 谨慎性  D. 及时性",
        ],
        width=1240,
        height=900,
    )
    normal.save(IMG_DIR / "ocr_normal.png")

    small = _text_image(
        ["1. 会计的基本假设不包括（  ）。", "A. 会计主体 B. 持续经营 C. 会计分期 D. 权责发生制"],
        width=620,
        height=450,
        fontsize=17,
    )
    small.save(IMG_DIR / "ocr_lowres.png")

    skewed = _text_image(
        [
            "1. 存货的初始计量应当按照（  ）计量。",
            "A. 成本 B. 可变现净值 C. 公允价值 D. 重置成本",
        ],
        width=1240,
        height=700,
        fontsize=34,
        angle=4.0,
    )
    skewed.save(IMG_DIR / "ocr_skewed.png")

    Image.new("RGB", (1240, 900), "white").save(IMG_DIR / "ocr_blank.png")

    # 表格页：画网格与文字
    img = Image.new("RGB", (1240, 900), "white")
    draw = ImageDraw.Draw(img)
    font = _font(30)
    rows = [
        ["项目", "年初余额", "年末余额"],
        ["库存现金", "10 000", "12 000"],
        ["银行存款", "200 000", "180 000"],
        ["应收账款", "50 000", "65 000"],
    ]
    x0, y0, cw, rh = 80, 120, 360, 90
    for r, row in enumerate(rows):
        for c, cell in enumerate(row):
            draw.rectangle([x0 + c * cw, y0 + r * rh, x0 + (c + 1) * cw, y0 + (r + 1) * rh], outline="black", width=2)
            draw.text((x0 + c * cw + 14, y0 + r * rh + 24), cell, fill="black", font=font)
    draw.text((80, 60), "资产负债表（简表）  单位：元", fill="black", font=_font(34))
    img.save(IMG_DIR / "ocr_table.png")

    # 损坏图片
    (IMG_DIR / "ocr_corrupt.png").write_bytes(b"\x89PNG\r\n\x1a\n not really a png")


def make_page_ref_pdf() -> None:
    """供 Rust 文本抽取测试的英文小 PDF（避免字体差异）。"""
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((50, 70), "CPA Practice Test - Chapter 1", fontsize=14)
    page.insert_text((50, 100), "1. Which of the following is an asset?", fontsize=11)
    page.insert_text((50, 120), "A. Cash  B. Loan payable  C. Revenue  D. Expense", fontsize=11)
    page2 = doc.new_page()
    page2.insert_text((50, 70), "2. The accounting equation is:", fontsize=11)
    page2.insert_text((50, 90), "A. Assets = Liabilities + Equity", fontsize=11)
    out = PDF_DIR / "english_two_pages.pdf"
    doc.save(out)
    doc.close()
    return out


def verify() -> None:
    """生成后立即校验文本层抽取结果，确保 fixture 自身可用。"""
    doc = pymupdf.open(PDF_DIR / "text_question.pdf")
    assert doc.page_count == 4, doc.page_count
    text = doc[1].get_text()
    assert "会计基本假设" in text, text[:200]
    assert doc[0].get_text().find("目录") >= 0
    doc.close()
    doc = pymupdf.open(PDF_DIR / "scanned.pdf")
    for p in doc:
        assert p.get_text().strip() == "", "scanned.pdf 不应带文本层"
    doc.close()
    doc = pymupdf.open(PDF_DIR / "english_two_pages.pdf")
    assert "cash" in doc[0].get_text().lower()
    doc.close()


if __name__ == "__main__":
    created = [
        make_text_question_pdf(),
        make_answer_book_pdf(),
        make_scanned_pdf(),
        make_mixed_pdf(),
        make_encrypted_pdf(),
        make_corrupt_pdf(),
        make_blank_pdf(),
        make_page_ref_pdf(),
        make_long_pdf(),
    ]
    make_ocr_fixtures()
    verify()
    for p in created:
        print(f"  {p.relative_to(HERE)}  {p.stat().st_size} bytes")
    print("fixtures OK", file=sys.stderr)
