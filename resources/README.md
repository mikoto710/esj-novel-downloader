# 映射字体参考索引

`glyph-index.zip` 用于构建按需下载的字库。包内的 `profiles.json` 含七个字体字重的名称、来源指纹、字体单位、轮廓摘要、Unicode 候选和少量采样坐标。`normalized` 记录逐轮廓核实的等价写法，原候选保留在 `outlines` 中。

| 字体               | 字重           | 参考                             |
| ------------------ | -------------- | -------------------------------- |
| Microsoft JhengHei | Regular        | Microsoft Word 随附的 `MSJH.ttf` |
| Noto Sans CJK TC   | Light、Regular | 上游 `Sans2.004`                 |
| PingFang HK        | Light、Regular | macOS 随附的 `PingFang.ttc`      |
| Swei Sans CJK TC   | Light、Regular | 上游 Light 2.070、Regular 2.101  |

[Noto CJK 上游](https://github.com/notofonts/noto-cjk/tree/Sans2.004/Sans/OTF/TraditionalChinese) · [Swei Sans 上游](https://github.com/max32002/swei-sans/tree/52f4a145bb924487fe43f3c2ac2558d20d09da1b)

## 更新索引

按参考字体、字重和字体单位核对轮廓。新增数字、符号或归一规则时，用已知显示文字的样例复核，并保留等形但含义不同的候选。可以用下列命令检查源包和比较两个版本的 JSON。

```sh
shasum -a 256 resources/glyph-index.zip
unzip -p resources/glyph-index.zip profiles.json | python3 -m json.tool --sort-keys --no-ensure-ascii
```
