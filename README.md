# inspector

Safari 轻量开发者工具，基于 [Scripting](https://apps.apple.com/app/apple-store/id6479691128) 的 Safari 扩展运行，使用 Eruda，并增加 Cookies 页签。

## 一键导入

1. 打开 Scripting 的 Safari 扩展弹窗。
2. 选择「从 URL 安装」。
3. 粘贴下面的地址并安装：

```
https://raw.githubusercontent.com/Wangsc1/inspector/main/netdebug.user.js
```

脚本带有 `updateURL`，之后可在扩展弹窗中更新。

## 使用

- 页面左下角出现 Eruda 齿轮图标，点开即是开发者工具，面板默认收起。已拖动并保存过的按钮位置不变。
- 页签：Cookies、Console、Elements、Network、Resources、Sources、Info、Snippets、Settings；默认打开 Console。
- Cookies 页签读取 Safari 页面的 Cookie（`GM.cookie` + `document.cookie`），并定向补查 `cf_clearance`。未读到只表示接口当前未返回，不能据此断定 Cookie 不存在；脚本不会生成 Cookie。
- 开发者工具内的文字可长按选择复制。

## 说明

- 默认匹配所有网站，如只需调试特定站点，请修改 `@match`。
- 页面 CSP 严格时 Eruda 可能无法启动，会弹出提示。
- Cookie 等同登录凭证，请勿公开分享。仓库不含任何账号、Cookie 或密钥。
- 部分网站会把登录会话绑定到登录时的 IP，导出的 Cookie 换到别的网络或服务器上可能无效。

## 能力边界

这不是 Chrome F12 的完整替代品：缺少浏览器级断点/单步、完整网络抓取、堆快照和性能火焰图。Eruda 初始化前的请求和日志可能遗漏，未对 iframe 注入。

## 更新记录

- 2.9.6：移除 `@inject-into` 元数据头与头部后注释，保持与旧版 Scripting 解析器兼容（有 `@grant` 时默认仍在内容世界运行）。
- 2.9.5：Cookies 面板隔离至扩展内容世界的闭合 Shadow DOM，防止网页脚本读取 `HttpOnly` Cookie；移除无域名限制的 `cf_clearance` 查询；修复沙箱页面启动报错、悬浮按钮重置跳回右下角与刷新并发竞态，请求头按路径长度降序排列。
- 2.9.4：Cookies 页签移到 Console 左边。
- 2.9.3：移除「App内操作」按钮。
- 2.9.2：悬浮按钮首次默认显示在左下角。
- 2.9.1：补充按名称及当前标签页真实 `storeId` 查询 `cf_clearance`。
- 2.9.0：各页签文字可原生选择和长按复制。
- 2.8.x：`cf_clearance` 定向补查，Cookies 页签跟随深浅主题。
- 已移除配套的 CookieReader 脚本。
