#!/usr/bin/env bash
# 把工程同步到纯 ASCII 构建目录，供本机 MinGW 工具链编译（MinGW windres/ld 不能处理中文路径）。
# 只用于本机开发环境；源码真身仍在原目录，产物构建后复制回 release/。
# 除 dist/ 外采用增量覆盖；dist/ 每次先清空再整体同步，避免 Vite 旧哈希资源残留被打进安装包。
# 用法：bash scripts/sync-build.sh
set -euo pipefail

SRC="/d/workbudy结果/CPA刷题桌面软件"
DST="/d/cpa-build"

mkdir -p "$DST/dist" "$DST/src-tauri" "$DST/tests/fixtures" "$DST/worker/ocr/src" "$DST/worker/ocr/protocol" "$DST/worker/ocr/packaging" "$DST/docs" "$DST/scripts"

if [ -d "$SRC/dist" ]; then
  rm -rf "$DST/dist"
  mkdir -p "$DST/dist"
  cp -r "$SRC/dist/." "$DST/dist/"
fi
cp -r "$SRC/src-tauri/." "$DST/src-tauri/"
# 随安装包 / 便携目录附带的说明文档与入库脚本（tauri.conf.json bundle.resources 引用，供别人安装后按 SOP 入库）
cp "$SRC/docs/助手入库SOP.md" "$DST/docs/助手入库SOP.md"
cp "$SRC/docs/上手指南.md" "$DST/docs/上手指南.md"
cp "$SRC/scripts/ingest_siyer_bank.py" "$DST/scripts/ingest_siyer_bank.py"
cp -r "$SRC/tests/fixtures/." "$DST/tests/fixtures/"
cp -r "$SRC/worker/ocr/src/." "$DST/worker/ocr/src/"
cp -r "$SRC/worker/ocr/protocol/." "$DST/worker/ocr/protocol/"
cp "$SRC/worker/ocr/packaging/ocr_worker.spec" "$DST/worker/ocr/packaging/ocr_worker.spec"
if [ -f "$SRC/worker/ocr/packaging/dist/ocr_worker.exe" ]; then
  mkdir -p "$DST/worker/ocr/packaging/dist"
  cp -u "$SRC/worker/ocr/packaging/dist/ocr_worker.exe" "$DST/worker/ocr/packaging/dist/ocr_worker.exe"
fi
# 构建目录专用 package.json（跳过 tauri beforeBuildCommand 里的 vite 构建；前端已在源码目录构建并同步）
cat > "$DST/package.json" <<'JSON'
{
  "name": "cpa-study-build",
  "private": true,
  "version": "0.3.7",
  "scripts": {
    "build": "node -e \"console.log('frontend already built in source dir')\""
  }
}
JSON
# 清理构建目录里已从源码删除的测试文件（仅针对 tests 目录下的 .rs）
for f in "$DST/src-tauri/tests/"*.rs; do
  [ -e "$f" ] || continue
  base="$(basename "$f")"
  if [ ! -f "$SRC/src-tauri/tests/$base" ]; then rm -f "$f"; fi
done

echo "synced -> $DST"
