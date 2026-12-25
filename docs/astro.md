# 从 blog-style 创建博客并连接编辑器

编辑器目前仅支持从 [blog-style](https://github.com/Minyaako/blog-style) 创建的博客，主要是为了适配很多独有功能，虽然其实应该也能直接兼容astro风格的博客但没有特意做兼容。博客仓库保存内容并生成站点，[blog-editor](https://github.com/Minyaako/blog-editor) 负责编辑内容并提交到博客仓库。

## 创建博客仓库

1. 从 `blog-style` 创建自己的 GitHub 仓库，例如 `example-owner/example-blog`。保留模板的内容目录、校验规则和页面组件。
2. 在博客仓库中，从 `main` 创建 `editor-preview` 分支。用有权读写该分支的 GitHub 账号登录编辑器。
3. 按博客仓库的说明配置站点和预览部署。模板已提供 `.github/workflows/pages-preview.yml`，在推送到 `editor-preview` 时构建。默认只上传构建产物。工作流接入预览托管服务并等待部署成功后，在编辑器中设置 `VITE_PREVIEW_DEPLOYED=true` 并重新构建。

## 配置编辑器

在**编辑器项目**的构建环境中设置以下变量。本地构建时可将它们写入编辑器根目录的 `.env.local`。

```dotenv
VITE_BLOG_REPO=example-owner/example-blog
VITE_MEDIA_ORIGIN=https://media.example.invalid
VITE_UPLOAD_ORIGIN=https://upload.example.invalid
VITE_PREVIEW_ORIGIN=https://preview.example.invalid
VITE_EDITOR_ORIGIN=https://editor.example.invalid
```

- `VITE_BLOG_REPO` 填刚创建的博客仓库，格式为 `所有者/仓库名`，不带 GitHub 网址、分支名或 `.git` 后缀。
- `VITE_MEDIA_ORIGIN` 是读取图片、音频和歌词的地址。`VITE_UPLOAD_ORIGIN` 是授权和上传接口所在的地址，详见[媒体服务](media.md)。
- `VITE_PREVIEW_ORIGIN` 是预览分支生成的博客地址。`VITE_EDITOR_ORIGIN` 是用户打开编辑器的地址。

将示例域名换成实际的 HTTPS 地址，只填协议、小写主机名和可选的非默认端口，省略路径和末尾斜杠。这些值会写入浏览器加载的代码，请勿填入密钥或令牌。修改后重新构建编辑器，博客仓库中已有的媒体 URL 不会随之改写。

## 内容与引用

模板已配置好内容读取和页面渲染。可对照[示例文件](../examples/blog/)查看各类内容的关联方式。示例中的 `.invalid` 地址仅展示格式，图片和音频不会加载。

| 内容 | 博客仓库中的路径 | 引用规则 |
| --- | --- | --- |
| 文章 | `src/content/posts/<domain>/<id>.mdx` | 目录对应领域，文件名对应文章 ID。不同领域的文章 ID 也要唯一。 |
| 动态 | `src/content/moments/<id>.mdx` | 保留编辑器生成的 ID。`track` 填曲目 ID，`images` 中的 `media` 填图片 ID。 |
| 标签 | `src/content/tags/<id>.json` | 文章和动态的 `tags` 引用标签 ID。修改显示名称时保留 ID。 |
| 音乐 | `src/content/music/library.json` | 曲目通过 `groupId` 关联分组。可上传 MP3 并附加 LRC 歌词。 |
| 图片 | `media/media.yaml` 和 `media/media.lock.json` | 清单与锁文件按图片 ID 配对。文章封面、正文插图和动态图库共用这套登记表。 |

### blog-style 的 Astro 内容集合与字段

模板的 `src/content.config.ts` 定义了 `posts` 和 `tags` 两个集合。编辑器只管理领域目录下的 `.mdx` 文章。模板用文件名生成文章网址，文件名须与 YAML 头部的 `id` 一致。动态由 `src/lib/moments.ts` 直接读取，按置顶状态和发布时间倒序排列。

- **文章**必填 `id`、`translationKey`、`title`、`description`、`domain`、`subcategory`、`publishedAt` 和非空字符串数组 `authors`。可选 `updatedAt`、字符串数组 `tags` 和 `collections`、布尔值 `draft` 和 `featured`。若填写 `lang` 和 `license`，分别用 `zh-CN` 和 `CC-BY-4.0`。封面 `cover` 包含 `media`、`alt`、`credit` 和可选 `sourceUrl`。
- **动态**必填 `id`、带时区的 RFC 3339 字符串 `publishedAt`、数组 `tags`、布尔值 `pinned` 和非空正文。ID 由上海时间 `YYYYMMDD-HHmmss`、连字符和 8 位小写十六进制数组成。可选 `title`、`track`、`images` 和字符串 `contentWarning`。每张图必填 `media`、`alt`，可加 `caption`。
- **标签**包含 `id`、`label`、字符串数组 `aliases` 和 `description`。不同标签的名称和别名经规范化后不能冲突。标签 ID、文章 ID 和 `translationKey` 均用小写字母和数字，段间用单个连字符。

文章的可选字段 `contentWarning` 是对象，可含 `type`（`none`、`spoiler`、`sensitive`）、`scope`（`none`、`page`、`blocks`）和字符串 `message`。

| domain | 允许的 subcategory |
| --- | --- |
| `academic` | `paper-reading`、`research-notes` |
| `engineering` | `tutorials`、`devlogs`、`tools` |
| `life` | `journals`、`travel` |
| `games` | `reviews`、`reflections`、`gallery` |

### MDX 正文

编辑器可预览标题、列表、引用、代码、删除线、表格、行内和块级数学公式，以及 `||隐藏文字||`。可点击链接限公开 HTTPS 地址，不能带凭据、查询串或片段。普通 Markdown 图片和小写 HTML 标签按源码显示。

在文章中可用工具栏插入链接卡片，例如将 `https://github.com/Minyaako/blog-style [title="博客模板"]` 单独写成一段。模板在文章和动态中将这种写法和普通段落里的 `||隐藏文字||` 转换为交互组件。

文章和动态都可使用自闭合的 `MediaFigure`。先在媒体库登记图片 `stone-bridge`，再插入下例。模板根据 `media` 查找图片地址和尺寸，`alt` 描述图片内容。

```mdx
<MediaFigure media="stone-bridge" alt="水中的桥影" caption="北岸" layout="wide" />
```

`media` 和 `alt` 必填。可选属性有 `caption`、`credit`、HTTPS 来源页 `sourceUrl` 和 `layout`（默认 `normal`，也可用 `wide`）。属性使用字符串。编辑器只支持这一种自定义组件，正文中请勿使用导入、导出、JavaScript 表达式或属性展开。

## 检查预览并发布

1. 在编辑器中打开文章列表，确认显示的是自己博客中的内容。先保存一篇草稿，在博客仓库的 `editor-preview` 分支核对文件和提交号。模板会跳过 `draft: true` 的文章，仓库读者仍可看到源文件。
2. 选择保存为预览后，文章的 `draft` 变为 `false`。预览部署完成后，在 `VITE_PREVIEW_ORIGIN` 下检查文章 `/posts/<id>` 或动态 `/moments/<id>`。编辑器的文章链接带末尾斜杠，请让预览站也能访问 `/posts/<id>/`。预览站若公开，任何拿到链接的人都能查看。
3. 编辑器核对最新预览工作流的路径，只有运行的 `head_sha`、预览分支头和本次提交号一致时才确认本次预览状态。状态未知时可在博客仓库的 Actions 中核对。确认预览后，比较 `main...editor-preview`，通过拉取请求将更改合并到 `main`。

保存采用比较后更新（CAS）。编辑器以读取时的分支头 `expectedParent` 为父提交，写入前复查分支头，再用 `force: false` 更新分支。若分支已移动或更新返回 409/422，请保留本地草稿，刷新并合并最新内容后再保存。
