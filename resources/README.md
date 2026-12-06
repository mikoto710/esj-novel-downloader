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

## 构建发行字库

更新索引、字形解码器、随包依赖或许可证，以及准备新脚本版本时，运行 `npm run build:glyph`。命令按 `package.json` 版本生成 `dist/esj-glyph-library-<版本>.zip`，并更新[脚本引用的发行信息](../src/storage/glyph-release.ts)。将发行信息随相关改动提交，ZIP 由 Release 上传。

Release 运行 `npm run build:glyph -- --check`，从标签源码重建 ZIP，并与已提交的版本、下载地址、字节数和 SHA-256 核对。每版脚本从自己的标签下载字库。已发布字库的内容更新随新版本分发。
