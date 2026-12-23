"""《雪落无声》v28.2 · 离线装载清单。只读包内文件，结果仅供主持人。

解压后可在根目录调用。本工具可省略，直接按入口的表取同一组 Markdown。
  python3 索引/装载.py                         # 初十新局，打印当前路径
  python3 索引/装载.py 15/14 --from 14/13     # 换日所需增删
  python3 索引/装载.py 16/14 --text           # 十五夜未睡，拼出当前正文
  python3 索引/装载.py 16/15 --ending HE      # 已确认 HE
已核对的脚本也可用 --zip 指定原包，不必展开原作和图片。
stage/closed = 日期档（初十至十六，后续一律 16）/ 已睡后收束至（9 表示尚无）。
不模拟剧情、不推定睡眠、不改存档。重建上下文另附本分支最新 log。
"""
import argparse
import json
from contextlib import ExitStack
from pathlib import Path
from zipfile import ZipFile


def select(index, state, ending="未定"):
    if state not in index["stages"]:
        raise ValueError("请用 stage/closed。10 ≤ stage ≤ 16，9 ≤ closed < stage。")
    if ending not in index["endings"]:
        raise ValueError("结局取未定、BE、NE、无名、HE 或 PE。")
    files = index["resident"] + index["stages"][state] + index["endings"][ending]
    if len(files) != len(set(files)):
        raise ValueError("清单有重复项目。")
    return files


def diff(old, new):
    return {"卸下": [n for n in old if n not in new],
            "装入": [n for n in new if n not in old]}


def main():
    cli = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    cli.add_argument("state", nargs="?", default="10/9", help="stage/closed，默认是全新开局")
    cli.add_argument("--ending", default="未定", help="本分支已确定的结局")
    cli.add_argument("--zip", type=Path, help="如脚本在包外，指定原始 ZIP")
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--from", dest="old", help="前一次 stage/closed，列出要卸下和新装入的路径")
    mode.add_argument("--text", action="store_true", help="把整组当前剧本按顺序输出到标准输出，另附 log")
    cli.add_argument("--from-ending", default="未定", help="前一次结局，仅用于 --from")
    a = cli.parse_args()
    if not a.old and a.from_ending != "未定":
        cli.error("--from-ending 需要 --from")
    with ExitStack() as stack:
        if a.zip:
            book = stack.enter_context(ZipFile(a.zip))
            def read(name):
                return book.read(name).decode("utf-8-sig")
        else:
            root = Path(__file__).resolve().parent.parent
            def read(name):
                target = (root / name).resolve()
                if root not in target.parents:
                    raise ValueError("路径越出模组目录。")
                return target.read_text(encoding="utf-8-sig")
        index = json.loads(read("索引/装载.json"))
        try:
            now = select(index, a.state, a.ending)
            prior = select(index, a.old, a.from_ending) if a.old else None
        except ValueError as error:
            cli.error(str(error))
        if prior is not None:
            print(json.dumps(diff(prior, now), ensure_ascii=False, indent=2))
        elif a.text:
            material = [(name, read(name)) for name in now]
            print("GM 私读｜本局", a.state, "｜结局", a.ending, "｜以随附的本分支 log 为准。")
            for name, text in material:
                print("\n<!-- " + name + " -->\n")
                print(text.rstrip())
        else:
            print("\n".join(now))


if __name__ == "__main__":
    main()

