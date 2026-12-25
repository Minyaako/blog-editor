# 接入媒体服务

先[从 blog-style 创建博客并配置编辑器](astro.md)。图片上传成功后，还要把图片登记到 `VITE_BLOG_REPO` 指定的博客仓库的 `editor-preview` 分支。文章和动态通过逻辑 ID（如 `stone-bridge`）引用图片。若登记失败，从上传历史找回图片再重试登记，无需重复上传。

## 模板如何显示媒体

- `blog-style` 从 `media/media.lock.json` 读取图片地址和尺寸。模板内置的 `media/samples.json` 只供演示，新增图片请在编辑器登记，避免与演示 ID 重名。
- `src/content/music/library.json` 中的 `enabled` 控制播放器。设为 `true` 后，动态可通过 `track` 引用未列出的曲目。设为 `false` 时，模板仍检查曲目 ID，但不显示播放器。
- [示例动态](../examples/blog/src/content/moments/20250412-083000-a1b2c3d4.mdx) 同时引用图片 `stone-bridge` 和曲目 `morning-walk`。接入实际资源时，先登记图片并保存曲库，再关联动态。

## 上传授权

以下 `/auth/` 和 `/v1/` 路径均相对编辑器构建时设置的 `VITE_UPLOAD_ORIGIN`（示例为 `https://upload.example.invalid`）。上传服务需允许来自 `VITE_EDITOR_ORIGIN` 的请求。

1. 上传服务使用独立会话。浏览器带 Cookie 请求 `GET /v1/me`，成功返回 JSON，`namespaces` 数组须包含 `"blog"`，`csrfToken` 须为非空字符串。
2. 收到 401/403 后清除缓存的令牌。用户点击授权，在弹窗打开 `GET /auth/github/start`。上传服务完成 GitHub OAuth 回调并设置会话 Cookie，编辑器重新查询 `/v1/me`。仓库写入使用编辑器自己的 GitHub 会话，上传请求不传仓库令牌。
3. `/v1/` 接口直接返回 JSON，禁止重定向。浏览器使用 `credentials: 'include'` 或 `withCredentials = true`。所有 POST 都带 `X-CSRF-Token` 和 `Idempotency-Key`，后者是 32 位小写十六进制随机串。服务端校验会话、来源和 CSRF 令牌，同一请求键的重试应复用结果。

上传服务需响应 OPTIONS 预检，实际响应（含错误）也要允许编辑器源携带凭据。下例的 `Access-Control-Allow-Origin` 要与 `VITE_EDITOR_ORIGIN` 完全一致。限流时可返回 429 和以秒为单位的 `Retry-After`。

```http
Access-Control-Allow-Origin: https://editor.example.invalid
Access-Control-Allow-Credentials: true
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Accept, Content-Type, X-CSRF-Token, Idempotency-Key
Access-Control-Expose-Headers: Retry-After
Vary: Origin
```

## 直传接口

文件上传使用 `multipart/form-data`，由浏览器填写 boundary。下表用 `?` 标记可省略的字段。

| 请求 | 输入 | 成功响应 |
| --- | --- | --- |
| `POST /v1/images` | `namespace=blog`、`file`（PNG、JPEG、WebP 或 GIF，最大 20 MiB）、`name?`、`alt?`、`rights?`、`sourceUrl?` | `{image}`，仅接受单帧 WebP 结果 |
| `GET /v1/images?namespace=blog&limit=100&includeArchived=true` | 后续页追加 `cursor` | `{images, nextCursor}`，每条图片另含 `archivedAt`（字符串或 `null`）。游标为非空且不重复的字符串，末页为 `null` |
| `POST /v1/tracks` | `namespace=blog`、`audio`（MP3）、`lyrics?`（LRC） | `{track}`，服务端省略 `groupId`，编辑器保存时补入 |
| `POST /v1/images/<sourceImageId>/music-cover` | 路径填图床图片 ID，请求体为空 | 仅 `{cover}`，`cover.sourceImageId` 与路径相同 |

- `image` 必含 `id`（匹配 `^img_[A-Za-z0-9_-]{24}$`）、`namespace: "blog"`、`kind: "webp"`、`contentType: "image/webp"`、`frames: 1`、`sha256`、`url`、正整数 `width` 和 `height`、非负整数 `bytes`、UTC `createdAt`（如 `2025-04-12T00:30:00.000Z`）。`name`、`alt`、`rights` 也须返回，无值填 `null`。
- `track` 包含非空 `id`、`title`、非空字符串数组 `artists`、正数 `duration`、`audio`、`lyrics`，可选非空 `album` 和 `cover`。无歌词时返回 `lyrics: null`。音频和歌词对象只含 `url`、`contentType`、`sha256`、正整数 `bytes`。`cover` 另含 `sourceImageId`、`width: 800`、`height: 800`。
- [曲库](../examples/blog/src/content/music/library.json) 顶层为 `version: 1`、布尔值 `enabled`、`groups` 和 `tracks`。分组含唯一数字字符串 `id`、非空 `label`、布尔值 `listed` 和非负整数 `order`。组 `"0"` 必须隐藏。曲目 ID 唯一，`groupId` 必须指向已有组。

兼容上传窗口使用上传服务的 `/bridge?version=1&requestId=<32位小写十六进制串>`。弹窗通过 `postMessage` 向编辑器源发送 [BridgeCompletedMessage](../src/media/hosted-bridge-contract.ts)，仅含 `type`、`version: 1`、`requestId` 和 `image`。图片将 `id` 改名为 `providerId`，不带额外字段。编辑器核对上传源、弹窗和请求 ID。整页回跳可用 `/media/#bridge=v1.<载荷>`，载荷为 RFC 8785 规范 JSON 的无填充 Base64URL 编码，整个片段最多 8192 字节。

## CDN 与图片登记

上传服务返回的资源 URL 由 `VITE_MEDIA_ORIGIN`（示例为 `https://media.example.invalid`）和下表路径组成。`<hash>` 为对应文件的 64 位小写十六进制 SHA-256，`<hh>` 取其前两位。URL 必须精确匹配，不附加查询串或片段。

| 文件 | contentType | 路径 |
| --- | --- | --- |
| 托管图片 | `image/webp` | `/blog/<hh>/<hash>.webp` |
| 音频 | `audio/mpeg` | `/blog/music/audio/<hh>/<hash>.mp3` |
| 歌词 | `text/plain` | `/blog/music/lyrics/<hh>/<hash>.lrc` |
| 曲目封面 | `image/webp` | `/blog/music/covers/<hh>/<hash>.webp` |

[清单和锁文件](../examples/blog/media/) 同时提交，`version` 相同，`assets` 按逻辑 `id` 一一配对。空库可在两文件中都写 `{"version":2,"assets":[]}`。逻辑 ID 只用小写字母和数字，段间用单个连字符。不同 ID 不可共用图床 ID、文件路径、哈希或 URL。

- 托管图片用版本 2。两边都写 `id`、`mode: hosted`、`provider` 和 `providerId`（上传响应的 `image.id`）。`media/media.yaml` 可加 `name`、`alt`、`rights`、`sourceUrl`。`media/media.lock.json` 另存 `sha256`、`bytes`、`contentType`、`width`、`height`、`frames`、`url`、`createdAt`。两边都不写 `file`、`objectKey`、`sourceRef`，图片留在图床。
- 仓库图片支持版本 1 和 2。清单写 `id`、`file`，锁记录再加 `sha256`、`contentType`、`width`、`height`、`url`、`sourceRef` 和可选 `rights`。图片 URL 位于 `VITE_MEDIA_ORIGIN` 的 `/blog/` 路径下。`sourceRef` 使用图片导入服务返回的来源引用。
- 托管图片及文章封面的 `sourceUrl` 请填公开 HTTPS 来源页，不能含用户信息、查询串、片段、IP 地址或保留域名。示例域名以 `.invalid` 结尾，此字段应省略。

托管图片的 `provider` 必须与 [HostedManifestAsset](../src/media/contracts.ts) 的固定值一致。仓库图片的 `sourceRef` 使用 `shared://minyako/blog/` 协议前缀。

## 可选的同源图片导入

以下接口位于 `VITE_EDITOR_ORIGIN`，使用同源凭据。两个 POST 均用表单提交 `file`、`id`、`rights`、当前 `manifestText` 和 `lockText`。

| 路径 | GET | POST 附加字段 |
| --- | --- | --- |
| `/api/media/prepare-source` | 精确返回 `{"version":1,"inputTypes":["image/png","image/jpeg","image/webp"],"maxBytes":20971520}` | 可选 `sourceUrl`，输入为上述三种格式之一 |
| `/api/media/prepare-imported` | 2xx 表示可用 | 必填 `objectBase`（如 `https://media.example.invalid/blog/`）和 `sourceRef`，输入为单帧 WebP |

输入和输出图片均不得超过 20 MiB。POST 返回 `application/json`，顶层为 `{media, asset, manifestText, lockText}`。`media` 是仓库图片锁记录，`file` 为 `media/assets/<文件名>.webp`。`asset` 为 `{contentType: "image/webp", base64: "..."}`。两个文本字段返回更新后的完整登记表，保留其他条目。原图接口禁止重定向，客户端核对单帧 WebP 的摘要与解码尺寸后，将图片和两份登记表一起提交。
