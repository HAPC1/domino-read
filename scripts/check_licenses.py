#!/usr/bin/env python3
"""零 GPL 红线检查：扫描 node_modules 与当前 Python 环境已安装分发的 license。

用法:
    python3 scripts/check_licenses.py
退出码 0 = 通过；1 = 发现 copyleft（GPL/AGPL/LGPL/SSPL）依赖。
"""

import glob
import importlib.metadata as md
import json
import os
import re
import sys

BAD_RE = re.compile(r"\b(A?L?GPL|GPL-[0-9]|SSPL)\b", re.I)
# 双许可（如 "(MIT OR GPL-3.0-or-later)"）不算违规：用户可选宽松许可
PERMISSIVE_RE = re.compile(r"\b(MIT|Apache|BSD|ISC|MPL|PSF|Unlicense|0BSD)\b", re.I)


def is_bad(lic: str) -> bool:
    if not BAD_RE.search(lic or ""):
        return False
    if " OR " in (lic or "").upper() and PERMISSIVE_RE.search(lic or ""):
        return False
    return True
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def npm_licenses() -> list[tuple[str, str]]:
    out = []
    base = os.path.join(ROOT, "node_modules")
    if not os.path.isdir(base):
        print("node_modules 不存在，跳过 npm 许可扫描（请在 npm ci 之后运行）")
        return out
    paths = glob.glob(os.path.join(base, "*", "package.json")) + glob.glob(
        os.path.join(base, "@*", "*", "package.json")
    )
    for pj in paths:
        try:
            j = json.load(open(pj, encoding="utf-8", errors="ignore"))
        except Exception:
            continue
        lic = j.get("license")
        if lic is None and isinstance(j.get("licenses"), list):
            lic = ",".join(x.get("type", "") for x in j["licenses"] if isinstance(x, dict))
        if isinstance(lic, dict):
            lic = lic.get("type", "")
        out.append((str(j.get("name") or pj), str(lic or "")))
    return out


def py_licenses() -> list[tuple[str, str]]:
    out = []
    for dist in md.distributions():
        name = dist.metadata.get("Name") or ""
        lic = dist.metadata.get("License") or dist.metadata.get("License-Expression") or ""
        # 有些包 license 字段是一整段文字，取前 200 字符判断
        out.append((name, str(lic).replace("\n", " ")[:200]))
    return out


def main() -> int:
    bad = []
    for kind, items in (("npm", npm_licenses()), ("python", py_licenses())):
        for name, lic in items:
            if is_bad(lic or ""):
                bad.append(f"{kind}: {name} -> {lic[:80]}")
        print(f"{kind}: scanned {len(items)} packages")
    if bad:
        print("\nCOPYLEFT FOUND (违反零 GPL/AGPL 红线):")
        for b in bad:
            print(" -", b)
        return 1
    print("OK: 未发现 GPL/AGPL/LGPL/SSPL 依赖")
    return 0


if __name__ == "__main__":
    sys.exit(main())
