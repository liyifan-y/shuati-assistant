# 助手入库 SOP（换新对话 / 新书 / 新考试通用流程）

> 这份文档写给**新对话里的助手**（也写给用户看）：照此执行即可，不需要读之前的聊天记录。

## 0. 角色与分工

- **桌面软件（综合刷题助手）**：管理目录、把用户选好的 PDF 上传到「收件箱」（`inbox_uploads` 表）、刷题 / 改题 / 答题卡 / 统计 / 备份恢复。软件**没有内置 AI**。
- **助手**：就是用户在 WorkBuddy 对话里说话的对象（你）。你在这台电脑上运行解析脚本（随安装包附带在 `<安装目录>\scripts\ingest_siyer_bank.py`；开发机上在工程目录 `scripts\ingest_siyer_bank.py`），把收件箱里的 PDF 解析成「学科 → 平台 → 科目 → 章节 → 题目 + 答案 + 解析」写进本机题库。用户不用自己做命令行操作。
- **用户只需要**：在软件里上传 PDF，然后在对话里发一句话（见第 2 节模板）。

## 1. 路径与环境

> **给别人安装的电脑**：软件安装包（和便携版目录）里自带 `docs\助手入库SOP.md`（就是本文件）、`docs\上手指南.md` 和 `scripts\ingest_siyer_bank.py`，都在安装目录下。下表中带「本机」的是当前开发机的实际路径；换电脑后把「工程目录 / 入库脚本」换成**安装目录**下的 `scripts\ingest_siyer_bank.py`，Python 用那台电脑上装了 PyMuPDF 的 Python 即可。数据目录始终以 `root.json` 为准。

| 项 | 路径 / 值 |
|---|---|
| 随包附带（任何电脑） | `<安装目录>\docs\助手入库SOP.md`、`<安装目录>\docs\上手指南.md`、`<安装目录>\scripts\ingest_siyer_bank.py`（安装版默认装在 `%LOCALAPPDATA%\综合刷题助手`，安装时也可改目录；便携版就是 exe 所在文件夹） |
| 工程目录（本机开发） | `D:\workbudy结果\CPA刷题桌面软件` |
| 入库脚本 | 本机 `D:\workbudy结果\CPA刷题桌面软件\scripts\ingest_siyer_bank.py`；别人电脑用 `<安装目录>\scripts\ingest_siyer_bank.py` |
| 带 PyMuPDF 的 Python | 本机 `C:\Users\李一帆\.workbuddy\binaries\python\envs\default\Scripts\python.exe`；别人电脑需要 Python 3 且 `pip install pymupdf`（`import fitz` 可用），没有 Python 时先安装或请提供安装包的人用其环境入库。解析 Word（.docx/.doc）还需要本机安装 Microsoft Word 且 `pip install pywin32`（脚本会自动把 Word 转成 PDF） |
| 题库数据目录 | 由 `%APPDATA%\com.cpastudy.desktop\root.json` 的 `dataRoot` 指定，本机当前为 `D:\我的项目本地的\刷题题库汇总`（2026-12-25 15:48 从 `D:\课程\CPA\cpa刷题` 在设置里迁移过去；`cpa-study.db`、`sources/`、`inbox/`、`backups/`） |
| 备份目录 | `<dataRoot>\backups\`（每次写入前脚本自动 `VACUUM INTO` 生成 `cpa-direct-import-<时间>.db`） |

> 数据目录以 `root.json` 为准（脚本不传 `--db` 时自动读取）；**做实验请复制副本并用 `--db` 指到副本，别直接试真实库。**

## 2. 用户操作 + 新对话开场模板

用户在软件里的操作：
1. 左侧「题库」按 **学科 → 平台 → 科目 → 章节** 建目录（没有就点右上角「＋ 学科」，在学科行点「＋平台」，平台行点「＋科目」，科目行点「＋章节」）。
   - 学科示例：注册会计师、中级会计职称、税务师、法考……
   - 每个平台拥有**自己独立的科目列表**：斯尔下的「税法」与东奥下的「税法」互不影响。
2. 在左侧目录点科目名或章节名（或在右侧直接选）→ 上传面板 **① 目标科目 → ② 目标章节** → 选题目文件与答案文件（**支持 PDF 与 Word：.pdf / .docx / .doc**）→ 「上传到收件箱」，记录显示「待解析」。
   - **整本书（新科目）**：该科目下还没有任何题目时，② 里默认选中「整本科目（按 PDF 里的「第X章」自动分章入库）」，直接上传整本题目册 + 答案册即可。软件会自动建占位章节「整本上传（待解析）」，助手入库时按整书拆章并删掉占位（见 4.3）。已有题目的科目没有「整本科目」选项，只能按章上传。
3. 换到**新的对话**（或本对话）发下面这句（路径换成实际安装目录；本机开发目录为 `D:\workbudy结果\CPA刷题桌面软件\docs\助手入库SOP.md`）：

```text
请阅读 <安装目录>\docs\助手入库SOP.md，然后按里面的流程处理收件箱里待解析的资料。
```

## 3. 助手标准流程

先设好命令别名（PowerShell 或 bash 均可；以下是 PowerShell。别人电脑把 `$PY` 换成带 PyMuPDF 的 Python，`$S` 换成 `<安装目录>\scripts\ingest_siyer_bank.py`；路径有空格时加引号）：

```powershell
$PY = "C:\Users\李一帆\.workbuddy\binaries\python\envs\default\Scripts\python.exe"
$S  = "D:\workbudy结果\CPA刷题桌面软件\scripts\ingest_siyer_bank.py"
```

### Step 1 查看收件箱

```powershell
& $PY $S --list-inbox
```

输出每条待解析记录的 `id / discipline_name / platform_name / subject_name / chapter_title / question_file_name / answer_file_name / 字节数`。
- 没有待解析记录 → 告诉用户：软件里还没有上传，请先在题库页上传题目与答案 PDF。
- 有记录 → 继续。

### Step 2A 已适配过的书（斯尔《只做好题》系列：注会 6 科；中级 2026 新版《会计实务只做好题》《经济法只做好题》《财务管理只做好题》；注会「斯尔其他」专项书：《5年真题》《精准冲刺200题》）

一条命令处理全部待解析上传：

```powershell
& $PY $S --inbox-all --apply
```

脚本行为（自动判断，无需你手动选模式）：
0. **Word 转换**（仅当收件箱里的题目/答案是 `.docx` / `.doc`）：脚本先用本机 Microsoft Word（COM）把 Word 另存为 PDF 到 `<dataRoot>\tmp\word_convert\<upload_id>\`，再按下面的 PDF 流程解析；写入来源的 PDF 是转换后的 PDF（“看原文”正常可用），临时文件用完自动清理。需要本机装有 Microsoft Word 且 `pip install pywin32`；没有 Word 时脚本报错并保持 `pending`，让用户先在 Word 里另存为 PDF 后重新上传。
1. 写前备份：`<dataRoot>\backups\cpa-direct-import-<时间>.db`。
2. **单章模式**：目标章节标题含「第X章 …」，或上传的 PDF 本身只有一章 → 只替换目标章节的题目（校验页码范围），记录标 `done`。若目标是软件自动建的占位章节「整本上传（待解析）」且上传的 PDF 只有一章，脚本会把该章节改名成解析出的「第X章 …」再写入题目。
3. **整本模式**（自动）：目标章节是占位名（没有「第X章」，如软件自动建的「整本上传（待解析）」或手建的「1」），但 PDF 含多章，且该科目下**还没有任何题目** → 解析整本书，在目标平台/科目下创建（或复用）内部资料「`<科目>练习`」，删除空的占位章节与容器，写入全部章节与题目（全部 `confirmed`，每题带题目册 / 答案册两条来源页），清理收件箱记录和 `inbox/<upload_id>/` 副本。
4. **保护**：多章 PDF 但目标章节标题没有「第X章」，且该科目下已有题目 → 报错并保持 `pending`，不改动任何数据（提示把目标章节改名为「第X章 …」后重传，或分章上传）。
5. **专项书型**（注会「斯尔其他」）：题目册没有「第X章」，`find_q_chapters` 为空时会自动识别 `detect_special_style`：①《5年真题》按页眉年份（`2021 年·会计 真题试卷`）分 5 章，每套 29 题（单选 13 / 多选 12 / 计算分析 2 / 综合 2），题型内题号从 1 重排 → 入库按套内顺序连续编号 1–29；②《精准冲刺200题》按页眉模块（第一模块 基础夯实篇 / 第二模块 提升掌握篇 / 第三模块 重难点掌握篇 / 第四模块 难点背记篇）分 4 章，全书题号 1–200 连续（题号单独成行）。两者同样只在目标科目 0 题 + 占位章节时走整本自动入库，资料名为「历年真题练习」「冲刺200题练习」。

成功输出 `已入库：{...}`，退出码 0；失败退出码 1 并打印原因（保持 `pending`）。
软件（如果在运行）每 5 秒轮询收件箱，入库后会自动刷新目录并提示；即使当时没开软件，下次打开也能看到。

### Step 3 入库后校验（每次必做，用数据说话）

把下面脚本里的 `SUBJECT` 改成刚入库的科目名，整段粘贴到终端执行即可（自动从 `root.json` 找数据目录）：

```powershell
@'
import sqlite3, json, os
from pathlib import Path
SUBJECT = "税法"   # ← 改成刚入库的科目名
root = Path(json.loads((Path(os.environ["APPDATA"]) / "com.cpastudy.desktop" / "root.json").read_text(encoding="utf-8"))["dataRoot"])
con = sqlite3.connect(str(root / "cpa-study.db")); con.row_factory = sqlite3.Row
rows = con.execute("select s.id subject_id, s.name subject, p.id platform_id, p.name platform, d.name discipline from subjects s join platforms p on p.id=s.platform_id join disciplines d on d.id=p.discipline_id where s.name=?", (SUBJECT,)).fetchall()
for r in rows:
    ch = con.execute("select count(*) n, coalesce(sum((select count(*) from questions q where q.chapter_id=c.id and q.deleted_at is null)),0) qn from chapters c join materials m on m.id=c.material_id where m.platform_id=? and m.subject_id=?", (r["platform_id"], r["subject_id"])).fetchone()
    kinds = con.execute("select q.kind, count(*) from questions q join chapters c on c.id=q.chapter_id join materials m on m.id=c.material_id where m.platform_id=? and m.subject_id=? and q.deleted_at is null group by q.kind", (r["platform_id"], r["subject_id"])).fetchall()
    bad = con.execute("select count(*) from questions q join chapters c on c.id=q.chapter_id join materials m on m.id=c.material_id where m.platform_id=? and m.subject_id=? and q.deleted_at is null and (q.review_status<>'confirmed' or (select count(*) from question_sources s where s.question_id=q.id)<>2 or q.explanation is null or length(trim(q.explanation))<5)", (r["platform_id"], r["subject_id"])).fetchone()[0]
    badpages = con.execute("select count(*) from question_sources s join questions q on q.id=s.question_id join chapters c on c.id=q.chapter_id join materials m on m.id=c.material_id join source_documents sd on sd.id=s.source_id where m.platform_id=? and m.subject_id=? and (s.page_start<1 or s.page_end>sd.page_count)", (r["platform_id"], r["subject_id"])).fetchone()[0]
    print(f"{r['discipline']} / {r['platform']} / {r['subject']}: {ch['n']} 章 {ch['qn']} 题 | kinds={[(k[0], k[1]) for k in kinds]} | 不合格题={bad} 越界页码={badpages}")
print("pending inbox:", con.execute("select count(*) from inbox_uploads where status='pending'").fetchone()[0], "| fk issues:", con.execute("PRAGMA foreign_key_check").fetchall()[:3])
print("全部已入库:", con.execute("select d.name, p.name, s.name, count(distinct c.id) ch, count(q.id) q from subjects s join platforms p on p.id=s.platform_id join disciplines d on d.id=p.discipline_id left join materials m on m.subject_id=s.id left join chapters c on c.material_id=m.id left join questions q on q.chapter_id=c.id and q.deleted_at is null group by s.id having count(q.id)>0 order by d.sort_index, p.sort_index, s.sort_index").fetchall())
'@ | & $PY -
```

校验清单：
- 该学科/平台/科目下的章节数、题目总数、题型分布（single_choice / multiple_choice / true_false / calculation / comprehensive / short_answer）；
- 所有题 `review_status='confirmed'`，`deleted_at IS NULL`；
- 每题 2 条 `question_sources`（question + answer），且 `page_start>=1`、`page_end <= source_documents.page_count`；
- 解析/参考答案非空；选择题 4 个选项 A–D、答案字母个数与题型一致；判断题无选项、答案只能是 `T`（正确）或 `F`（错误）；简答题无选项、无选项答案（参考答案在 explanation）；
- 其它科目题数没有被改动（当前基线：注册会计师/斯尔/会计 624 题；注册会计师/斯尔/税法 635 题；注册会计师/斯尔/财务成本管理 582 题；注册会计师/斯尔/公司战略与风险管理 383 题；注册会计师/斯尔/经济法 765 题；注册会计师/斯尔/审计 819 题；注册会计师/斯尔其他/历年真题 145 题（5 章）；注册会计师/斯尔其他/冲刺200题 200 题（4 章）；中级会计师/斯尔/会计 679 题；中级会计师/斯尔/经济法 633 题；中级会计师/斯尔/财务管理 630 题）；
- `PRAGMA foreign_key_check` 为空；`inbox_uploads` 无 `pending`。

然后把结果告诉用户：入库到哪个 学科/平台/科目、多少章多少题、备份文件路径，并让他看软件题库页（没自动刷新就点一下「刷新」或重新点「题库」）。

### Step 2B 新出版社 / 新考试 / 新排版（脚本尚未适配）

1. **在副本上工作**：用 Python `sqlite3` 的 backup API（或 `VACUUM INTO`）把 `<dataRoot>\cpa-study.db` 复制到 `D:\cpa-tools\tmp\<测试目录>\cpa-study.db`，把 `sources/` 也复制过去；后续命令加 `--db <副本路径>`，不要碰真实库。
2. **看样本**：用 PyMuPDF 打印题目册 / 答案册各几页的原始文本行，确认：
   - 页眉页脚 / 广告 / 水印行有哪些（需要过滤）；
   - 章节起始怎么标识（正文页眉「第X章 …」或首页章标题 + 题型分节）；
   - 题型分节名称（单项选择题 / 多项选择题 / 判断题 / 计算分析题 / 计算问答题 / 综合题 / 简答题…）；
   - 题号格式（`2.1`、`1.` 等）、选项格式（`A.` / `A．` / `A、`）、答案解析标记（`斯尔解析`、`【答案】`、`【解析】`、答案表 + 解析等）。
3. **适配 `ingest_siyer_bank.py`（或新写 importer）**：
   - 目录结构已变更为四级：`disciplines`(id,name) → `platforms`(discipline_id) → `subjects`(platform_id) → `materials`(platform_id, subject_id) → `chapters` → `questions…`；
   - 现有 `is_furniture / find_q_chapters / find_a_chapters / parse_questions / parse_details / _validate_and_build / extract_book / apply_book / process_inbox_upload` 可作模板；
   - 写库统一走 `insert_chapter_questions(conn, chapter_id, q_src_id, a_src_id, questions, now)`；来源 PDF 用 `ensure_source(conn, data_root, material_id, role, path)` 复制进 `sources/<sha16>/`；
   - 质检必须保留：4 个非空选项 A–D、单选 1 个 / 多选 2–4 个答案字母且都在 A–D、判断题答案从解析开头 `√/×/对/错/正确/错误` 提取并归一为 T/F、简答题按主观题（无选项、参考答案非空）、解析非空、题型与答案册一致、题号连续；质检不过要抛错并回滚（保持 pending）。
4. **回归**：用 `sources/` 里已入库的会计两册 PDF 重跑 `extract_book`，与库内 624 题逐字段（kind/stem/options/correct_keys/explanation）比对 **0 差异**；再在副本上测试收件箱 / 整书导入；确认无误才可去掉 `--db` 对真实库执行。
5. **整书 CLI**（直接解析一本新书，不经收件箱；适合批量或调试）：

```powershell
& $PY $S --question-pdf "D:\路径\题目.pdf" --answer-pdf "D:\路径\答案.pdf" `
  --discipline "注册会计师" --platform "斯尔" --subject "税法" --material "税法练习" `
  --ensure-material --apply
```

- `--discipline`：学科名。同名平台存在于多个学科下时**必须**指定；否则报错提醒。
- `--ensure-material`：平台下没有该科目时自动新建；`--apply` 才写入（不加只试解析并打印各章题量）。
- 不加 `--db` 时写真实库（脚本同样先自动备份）。

## 4. 安全红线

- **写前必须备份**（脚本自动做；不要用 `--no-backup` 处理真实库）。
- **失败保持 pending，不改真实库**；不要手工拼 SQL 补数据。
- **整本自动模式只在目标科目 0 题时触发**；已有题的科目只能按章替换（标题必须含「第X章」）。
- **不要把用户的 PDF、题库、备份提交进 Git**（`.gitignore` 已排除；`release/` 也不入库）。
- **不要改动 `identifier`（`com.cpastudy.desktop`）**：`root.json` 数据目录指针依赖它，改了软件会找不到现有题库。
- 不要对真实库做实验；副本路径用 `D:\cpa-tools\tmp\...`，用完可删。
- 不要编造入库结果：以数据库查询与实际输出为准。

## 5. 当前已适配书目与基线

| 学科 | 平台 | 科目 | 章节 | 题数（单选 / 多选 / 判断 / 计算 / 综合） |
|---|---|---|---|---|
| 注册会计师 | 斯尔 | 会计 | 30 | 624（323 / 239 / — / 27 / 35） |
| 注册会计师 | 斯尔 | 税法 | 14 | 635（306 / 269 / — / 41 / 19） |
| 注册会计师 | 斯尔 | 财务成本管理 | 20 | 582（263 / 219 / — / 86 / 14） |
| 注册会计师 | 斯尔 | 公司战略与风险管理 | 9 | 383（216 / 128 / — / 0 / 39） |
| 注册会计师 | 斯尔 | 经济法 | 12 | 765（394 / 298 / — / 0 / 73） |
| 注册会计师 | 斯尔 | 审计 | 25 | 819（316 / 423 / — / 0 / 80） |
| 注册会计师 | 斯尔其他 | 历年真题（《5年真题》2021–2025，每套 29 题） | 5 | 145（65 / 60 / — / 10 / 10） |
| 注册会计师 | 斯尔其他 | 冲刺200题（《精准冲刺200题》4 模块 58/39/83/20） | 4 | 200（97 / 82 / — / 4 / 17） |
| 中级会计师 | 斯尔 | 会计（2026 新版《中级会计实务只做好题》） | 25 | 679（215 / 206 / 205（T 81、F 124） / 39 / 14） |
| 中级会计师 | 斯尔 | 经济法（2026 新版《经济法只做好题》） | 7 | 633（247 / 190 / 160（T 65、F 95） / — / 7；简答 29） |
| 中级会计师 | 斯尔 | 财务管理（2026 新版《财务管理只做好题》） | 10 | 630（256 / 154 / 142（T 51、F 91） / 45 / 33） |

> 2026-12-26 适配中级《中级会计实务只做好题》（2026 新版排版，题目 152 页 + 答案 268 页，25 章 679 题）：① **内容流乱序**——顶部溢出文本框（题号 `8.12`、`14.12`、`6.44` 等）被排到整页最后，`is_ordered_layout(doc)` 识别到新版（前 12 页含 `购买最新网课请加微信号` / `扫码免费领取` / `中级学习计划表`）后，`raw_lines` 改走 `_ordered_page_lines`：按 span 坐标 (y, x) 聚成视觉行再排序。
> ② **页眉被拆碎/截断**（`第六章` / `|` / `长期股权投资和合营安排`，`十` / `资产负` / `|` / `答案与解析`）——`_strip_page_header` 仅在识别到竖线、`答案与解析`、`第N章`+标题前缀或截断章号等强线索时整段去掉，否则原样保留。
> ③ **广告/页码噪声**（`购买最新网课请加微信号：1005062021`、`【中级学习计划表】和【中级免费题库】`、`扫码免费领取`、`C]`、`0 新网课请加微信号…`）——补进 `is_furniture`，并跳过整行含广告关键词的行。
> ④ **重点文字双描**（同段字画两遍、错开几 pt）——span 几何覆盖（覆盖比例 ≥ 0.7 跳过）+ 行尾重叠去重；⑤ 判断题题干末尾的作答括号 `（　　）` 写入前去掉，答案册解析开头的 `√`/`×` 走 `parse_tf_answer` 归一为 `T`/`F`；⑥ `parse_details` 里跳过独立题号行的规则对新排版收紧为「紧邻下一个 `斯尔解析` 且章号匹配」，避免误删 `7.5` 这类公式数字（旧排版维持原规则）；⑦ `find_q_chapters` 跳过章标题下一行是 `|` 的页眉碎片（曾把第六章识别两次）。
> 验证：25 章 679 题（单选 215 / 多选 206 / 判断 205：T 81、F 124 / 计算 39 / 综合 14），选择题与判断题答案与答案册「速查表」626 条逐条一致，页眉残留扫描 0，真实库内 679 题与离线解析 JSON 逐字段 0 差异；注会 6 科 `extract_book` 改前改后 JSON 逐字节一致（624 / 635 / 582 / 383 / 765 / 819）。

> 2026-12-26 适配中级《经济法只做好题》（2026 新版排版，题目 106 页 + 答案 109 页，7 章 633 题：单选 247 / 多选 190 / 判断 160（T 65、F 95）/ 简答 29 / 综合 7）：沿用新排版坐标重排流程，并补充：① 每页顶部页眉带（y≤34pt）整带丢弃（书眉「只做好题·经济法答案册 / 第X章|标题」双描后碎片「只·经题」会粘到正文）；② 题号支持三位（如 `6.100`–`6.119`）；③ 去掉「做新变」栏目标徽与紧随其后的速查答案表：新排版把徽标拆成两行「做 / 新变」，`clean_lines` 用 `_merge_badge_lines` 合回 `做新变` 标记，`parse_questions` 跳过、`parse_details` 从标记处截断（否则 1.97 / 2.108 / 5.90 / 6.116 的题干末尾带「做新变」、解析尾部混进「1.98 C 1.99 B…」速查表）。该修复同样回补了中级会计 5 题（1.17 / 4.23 / 5.25 / 6.43 / 10.21，仅 stem / explanation / 页码变化）。验证：7 章 633 题；客观题与判断题答案与答案册速查表 597 条逐条一致；页眉/广告残留扫描 0；真实库与离线解析 JSON 逐字段 0 差异；注会 6 科回归 JSON 0 差异。

> 2026-12-26 适配中级《财务管理只做好题》（2026 新版排版，题目 116 页 + 答案 132 页，10 章 630 题：单选 256 / 多选 154 / 判断 142（T 51、F 91）/ 计算 45 / 综合 33）：沿用新排版流程（坐标重排 + 页眉带丢弃 + 「做新变」徽标/速查表截断），未再改脚本。各章题号 1..N 连续无跳号；第七章综合题后有 3 道新增题（7.72 多选 / 7.73、7.74 判断，答案册 85 页速查区单列）已正确解析入库。验证：客观题与判断题答案与答案册速查表 552 条逐条一致；广告/页眉/「做新变」残留扫描 0；真实库与离线解析 JSON 逐字段 0 差异；中会会计 679 / 经济法 633 与注会 6 科均未受影响。

> 2026-12-26 适配注会「斯尔其他」两本专项书型（`scripts/ingest_siyer_bank.py`，仅在 `find_q_chapters` 为空时由 `detect_special_style` 接管，旧书型路径不变）：
> ①《5年真题》会计（题目册 28 页 1190×808 大幅面左右拼版、答案册 60 页；按页眉 `20xx 年·会计 真题试卷` 分 2021–2025 五章，每套 29 题：单选 13 / 多选 12 / 计算分析 2 / 综合 2，题型内题号从 1 重新编号 → 入库按套内顺序连续编号 1–29；每套答案册首页有只含题号/字母的速查表需忽略；选择题解析以 `斯尔解析` 起头、答案字母可紧随其后（`斯尔解析D`）或在下一行；主观题以 `答案与采分点` 起头；页脚带（y≥H−55）的页码数字、广告、`背记重点 / 扫码全知道 / 正面提问 / 反面背记 / 填空练习 / 实时纠错 / 扫码示例` 记卡全部丢弃）。
> ②《精准冲刺200题》会计（题目册 70 页、答案册 98 页；页眉 `第X模块 基础夯实篇 / 提升掌握篇 / 重难点掌握篇 / 难点背记篇` 分 4 章，全书题号 1–200 连续，四模块 58 / 39 / 83 / 20 题；题号单独成行；答案册 `题号` → `斯尔解析` → 答案字母行，字母行可带前导全角空格或字母间空格（如 `C D`、`ABCD`）也可与解析同行；主观题 `斯尔解析` 后直接小问）。
> ③ 实现要点：新增 `_exam_page_lines`（按 PDF 内容流顺序取行、保留 span 内空白以便识别答案字母、按 span 几何覆盖 ≥0.6 去重双描、丢弃拼版/页脚带），`_exam_parse_q_past/_exam_parse_a_past/_exam_parse_q_200/_exam_parse_a_200` 分别解析两书题目与答案，`extract_book` 在 `find_q_chapters` 为空时分支到 `_extract_special_past/_extract_special_200`，收件箱 `process_inbox_upload` 用 `special_book_chapters` 触发整本模式；质检复用 `_validate_and_build`。
> 验证：`历年真题` 5 章 145 题（单选 65 / 多选 60 / 计算 10 / 综合 10）、`冲刺200题` 4 章 200 题（单选 97 / 多选 82 / 计算 4 / 综合 17），全部 `confirmed`、每题 2 条来源、越界 0、无空字段/广告残留（扫描 0）、DB 与离线解析 JSON 逐字段 0 差异；注会 6 科 `extract_book` 改前改后 JSON 逐字段 0 差异；中会 3 科（679 / 633 / 630）不变；`foreign_key_check` 空、`integrity_check ok`、收件箱 `pending` 0、占位章节/资料已清理；入库备份 `backups/cpa-direct-import-20261226-154943.db`。

> 2026-12-26 新增题型：**判断题（true_false）** 与 **简答题（short_answer）**。脚本 `SECTION_RE` 识别「判断题」「简答题」分节（`sec_kind` 分别映射 `true_false` / `short_answer`）；判断题题干无选项，答案册解析开头用 `parse_tf_answer` 提取 `√/×/对/错/正确/错误/是/否`（可带【答案】/括号/全角）归一为 `T`/`F`，质检要求恰好一个 T/F；简答题走主观题分支（无选项，整段作为参考答案/解析）。软件端（v0.3.6 / schema v4）刷题页判断题固定「正确/错误」两个选项自动判分，简答题看参考答案后自评；改题页分别可按 T/F 或参考答案编辑。回归：会计 624 题重跑计数 0 差异（323/239/27/35），真实 v3 库副本跑通 `v3→v4` 迁移并入库判断 2 + 简答 1 题。

> 2026-12-25 适配战略：该册「第九章 综合题演练」章标题后没有题型分节（直接 `9.1` 开题）。`find_q_chapters` 在章标题后 3 行内见到本章 `N.1` 也识别为章；`parse_questions` / `parse_details` 对整章无题型分节的按 `comprehensive` 处理。回归：会计 624 / 税法 635 / 财管 582 重跑逐字段 0 差异。
>
> 2026-12-25 适配经济法：① 第 16 页为 OCR 页，混入 `5斯尔教育` / `SINCERE EDú` / `J` / `⑥` 噪声行（`is_furniture` 精确过滤这几种）且选项写作小写 `c.`；② 答案册 4.17 的答案字母是全角 `Ａ`（`opt_letter` 统一全角/小写→A–D，`OPT_RE`/`INLINE_OPT_RE`/`KEY_RE` 均接受）。回归：会计 624 / 税法 635 / 财管 582 / 战略 383 逐字段 0 差异。

> 2026-12-25 适配财管：该册第 11 章 11.10 出现「A. … B. …」同一行并排两个选项，已在 `parse_questions` 增加 `split_option_line`（仅当行首是选项标记、且后续 A→B→C→D 顺序的字母标记紧跟空白时拆开）；全库唯一一处。回归：会计 624 / 税法 635 重跑逐字段 0 差异。

目录结构（v0.3.0 起 / schema v3；当前 v0.3.6 / schema v4）：**学科 → 平台 → 科目 → 章节**；平台归属学科、科目归属平台（每个平台独立科目列表）。资料（materials）仍是内部容器，界面不显示。上传支持**整本科目**：新科目（0 题）在「目标章节」选「整本科目」，软件自动建占位章节「整本上传（待解析）」，本脚本整本模式下自动拆章并删除占位。上传文件支持 **PDF 与 Word（.docx / .doc）**：Word 由本脚本调用本机 Microsoft Word 转成 PDF 后按同一流程解析（需 Word + pywin32）。题型支持单选 / 多选 / 判断 / 计算分析 / 综合 / 简答；旧库（schema v3 及以下）脚本会自动补迁移到 v4（与软件 `0004_question_kinds.sql` 一致，v4 SQL 也内联在脚本里兜底安装版）。

## 6. 常见问题排查

| 现象 | 处理 |
|---|---|
| `找不到…平台「X」/ 科目「Y」` | 先在软件里按 学科→平台→科目 建好；整书 CLI 可加 `--ensure-material` 自动建科目 |
| 科目下出现「整本上传（待解析）」章节 | 正常的占位章节：软件里选了「整本科目」上传整本 PDF 时自动创建，执行 `--inbox-all --apply` 入库后会被真实章节替换（整本）或改名为「第X章 …」（单章） |
| `存在多个学科下的同名平台` | 加 `--discipline "学科名"`（或先确认上传目标章节属于哪个学科） |
| 判断题质检失败「缺少答案（未能从解析开头识别 √/×/正确/错误）」 | 打开答案册对应页，看「斯尔解析」后答案标记是否常见写法（√ × ✓ ✗ 对 错 正确 错误 是 否）；如果是「A/√」或「答案：正确」等已在 `TF_KEY_RE` 覆盖范围外的新写法，把它加进 `TF_KEY_RE` / `TF_TRUE_TOKENS` 后重跑 |
| 新书里的「判断题 / 简答题」没被识别成对应题型 | 检查 `SECTION_RE` 是否包含书上实际分节标题（如「判断说明题」「简述题」），加入后在 `sec_kind` 映射到 `true_false` / `short_answer` 并做会计 624 题回归 |
| 新版排版书（中级 2026 版）解析出重复章节或页眉碎片混进题干 | 先确认 `is_ordered_layout(doc)` 能认出广告行（前 12 页含 `购买最新网课请加微信号` / `扫码免费领取` / `中级学习计划表`）；页眉碎片靠 `_strip_page_header` 的强线索（`|`、`答案与解析`、`第N章`+标题前缀、截断章号）整段去掉；新的广告词补进 `is_furniture` 和 `_ordered_page_lines` 的广告正则 |
| 题干出现重复半句（重点文字被画了两遍） | `_ordered_page_lines` 的 span 几何覆盖/行尾重叠去重阈值（覆盖 ≥ 0.7 跳过）；若两遍文字坐标差更大，打印该处 span 坐标再调阈值 |
| 题干末尾带「做新变」、解析尾部混进一串「1.98 C 1.99 B…」答案 | 这是新排版的「做新变」栏目标徽 + 该栏速查答案表：确认走了新排版分支（`clean_lines` 由 `_merge_badge_lines` 把拆开的「做 / 新变」合回标记并保留，`parse_questions` 跳过它，`parse_details` 从标记处截断）；修复后需重跑注会 6 科回归保持 0 差异 |
| 新排版里答案解析少了小数（如 `7.5` 被当题号丢掉） | `parse_details` 对独立数字行只在新排版且紧邻下一个「斯尔解析」且章号匹配时跳过；旧排版保持原规则以维持回归一致 |
| `目标章节…没有「第X章」，且该科目下已有 N 道题` | 在软件把目标章节改名为「第X章 …」后重传（只替换该章），或在新学科/新平台/新科目下整本上传 |
| 题号不连续 / 质检失败（如某题选项不完整、缺答案） | 打开报错指到的 PDF 页对照原始行，通常是排版/OCR 差异；调整解析规则，做会计回归后重试 |
| 数据库被占用 / locked | 脚本有 10s busy_timeout；重试一次，仍失败请用户先关闭软件再执行（完成后重新打开） |
| 收件箱记录缺答案 PDF | 让用户在软件删除该记录，重新上传题目 + 答案两个 PDF |
| Word 转 PDF 失败（`Word 转 PDF 失败…` / 缺 pywin32） | 确认那台电脑装了 Microsoft Word，且 Python 环境执行过 `pip install pywin32`；或让用户打开 Word 文件「另存为 PDF」，改传 PDF |
| 解析完成但软件界面还是旧的 | 让用户点一下「刷新」，或重新点左侧「题库」 |
| 新对话读不到历史 | 正常：所有规则都在本文件与工程里，按本文件执行即可 |
