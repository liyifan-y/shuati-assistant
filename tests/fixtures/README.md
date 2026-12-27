# 测试样本（fixtures）

这个目录里的扫描页图片（`images/*.png`）和测试 PDF（`pdf/*.pdf`）都是**合成生成**的测试数据（不含任何真实教材），
因为体积较大**不纳入仓库**——仓库里只保留空的 `images/.gitkeep`、`pdf/.gitkeep` 占位，以及生成脚本 `gen_fixtures.py`。

跑 Rust 集成测试 / OCR 用例前，在本机重新生成一次即可（生成后会被 `.gitignore` 忽略，不会误提交）：

```bash
python tests/fixtures/gen_fixtures.py
```

依赖：Python 3 + `pymupdf` + `Pillow`（脚本只产出合成内容）。生成后在 `tests/fixtures/pdf/` 与 `tests/fixtures/images/` 下得到全部样本文件。
