# Blog Editor

为 [Blog Style](https://github.com/Minyaako/blog-style) 搭建的个人博客写文章、发动态、管理媒体。正式编辑器把内容提交到你自己的博客仓库，浏览器体验版让你在本地完成一次写作和发布。

[创建博客](https://github.com/Minyaako/blog-style/generate) · [内容格式和预览分支](docs/astro.md) · [媒体服务接口](docs/media.md) · [示例内容](examples/blog/)

## 先在本地试写

使用 Node.js 24 和 pnpm 11。克隆后在仓库根目录运行以下命令，打开终端显示的 `/editor-demo/` 地址。

```sh
pnpm install --frozen-lockfile
pnpm demo
```

试着在文章中插入图片和公式，给动态配一组照片，再导入一首带封面的 MP3 和同名 LRC。点击本地发布后打开示例博客，即可看到排版和播放效果。体验版使用当前浏览器的 IndexedDB，不需要账号，清除站点数据会删除试写内容。请使用自己有权使用的媒体文件。

## 连接自己的博客

1. 从 [blog-style](https://github.com/Minyaako/blog-style) 生成自己的博客仓库，创建 `editor-preview` 分支。先按[接入指南](docs/astro.md)配置站点、预览和内容目录。
2. 将 `.env.example` 复制为 `.env.local`，填写自己的博客仓库、作者和各服务的 HTTPS 地址。需要上传时按[媒体接口](docs/media.md)配置上传服务和 CDN。编辑器仓库不包含云存储、上传服务或 OAuth 凭据。
3. 两个项目放在相邻目录时，在编辑器中运行 `pnpm check:blog ../my-blog`。这项检查会读取博客的文章、动态、标签、曲库和图片 ID，检查写作格式和引用。

**公开仓库中的草稿源文件也公开。** 本地自动保存留在浏览器，提交到 GitHub 后，读者可以查看分支和历史。编辑器只更新 `editor-preview`，核对预览后再通过拉取请求合并至 `main`。

## 部署编辑器

[部署样例](deploy/Caddyfile) 使用同一台主机上的 Caddy 和 Node.js。请准备两个不同的域名，分别提供编辑器和免登录体验站。编辑器站点只公开登录必需的文件，网关检查其余页面及静态资源的会话。

- `EDITOR_HOST` 和 `DEMO_HOST` 只填写主机名，分别对应 `VITE_EDITOR_ORIGIN` 和 `DEMO_URL`。体验地址使用 `https://你的体验域名/editor-demo/#home`。
- `GITHUB_OWNER_ID` 是允许使用后台的 GitHub 账号数字 ID，在所属账号运行 `gh api user --jq .id` 获取。该账号应有博客仓库写权限。其他账号完成登录后直接进入体验版。
- `AUTH_ORIGIN` 指向自建的 [Sveltia 兼容 OAuth 服务](https://github.com/sveltia/sveltia-cms-auth)。为 GitHub OAuth App 设置该服务的 `/callback` 地址，授权服务的允许域名只填写编辑器主机名。应用密钥只配置在授权服务。请检查服务实际请求的权限，部分实现请求 `repo,user`，覆盖私有仓库。访客可以直接免登录体验。
- `VITE_*` 是浏览器公开配置，不能填写密钥。编辑器服务用同一份配置启动。GitHub 令牌从授权弹窗交给服务器，保存在进程内存，浏览器只持久保存 HttpOnly 会话 Cookie。会话四小时后或服务重启后失效。打开登录页或设置页可以退出。
- 预览工作流默认只构建静态文件。将工作流接入自己的预览托管服务后，再设 `VITE_PREVIEW_DEPLOYED=true` 并重新构建，启用预览链接。

```sh
pnpm test
pnpm build
pnpm build:demo
node --env-file=.env.local server/start.mjs
```

将项目放在 `/srv/blog-editor`，或修改 Caddy 配置中的两个静态目录。在另一个终端执行以下命令。正式部署时由进程管理器托管两个服务，确保 Caddy 能读取静态目录，部署配置仅限服务账号读取。只对外开放网关，避免公开开发服务器和源代码目录。

```sh
caddy validate --envfile .env.local --config deploy/Caddyfile --adapter caddyfile
caddy run --envfile .env.local --config deploy/Caddyfile --adapter caddyfile
```

## 项目结构

| 目录 | 职责 |
| --- | --- |
| `src/pages`、`src/editor-workbench`、`src/editor-resources` | 写作台、分屏预览、快捷操作、标签与媒体抽屉 |
| `src/content`、`src/contracts`、`src/github` | 博客文件解析、字段校验、Git 提交与冲突检查 |
| `src/media`、`src/music` | 图片登记、曲库、歌词和封面 |
| `server`、`deploy` | 登录、账号核验、仓库请求和网关配置 |
| `demo` | 离线写作与示例博客 |
| `docs`、`examples`、`scripts` | 接入说明、关联样例与兼容性检查 |
