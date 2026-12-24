# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller 打包配置：生成独立 Windows x64 可执行文件 ocr_worker.exe。
用法（在 worker/ocr/packaging 目录下）：
    python -m PyInstaller --noconfirm ocr_worker.spec
输出：dist/ocr_worker.exe
"""
from PyInstaller.utils.hooks import collect_all

datas = []
binaries = []
hiddenimports = []

for pkg in ["rapidocr_onnxruntime", "onnxruntime", "pyclipper", "shapely", "cv2", "numpy", "pymupdf", "yaml", "PIL"]:
    try:
        d, b, h = collect_all(pkg)
        datas += d
        binaries += b
        hiddenimports += h
    except Exception as exc:  # 某些包不可 collect_all 时按 hiddenimport 处理
        hiddenimports.append(pkg)

a = Analysis(
    ["../src/ocr_worker.py"],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports + ["rapidocr_onnxruntime", "onnxruntime", "pymupdf", "fitz"],
    hookspath=[],
    runtime_hooks=[],
    excludes=["matplotlib", "tkinter", "PyQt5", "IPython", "pytest"],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="ocr_worker",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
)
