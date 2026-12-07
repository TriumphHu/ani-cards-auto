# 四万分之一：免费开包助手

用于 [四万分之一](https://ani.linxy.dev/) 的 Tampermonkey 用户脚本。自动领取免费卡包和等级宝箱，基础包攒满 10 包后使用免费连开，保留不足 10 包的零头。

## 安装

1. 在平时玩游戏的 Chrome / Edge 中安装 Tampermonkey。
2. 在该浏览器打开下面的安装网址，在 Tampermonkey 安装页确认安装：

   **[点击安装免费开包助手](https://raw.githubusercontent.com/TriumphHu/ani-cards-auto/main/userscript/ani-helper.user.js)**

   ```text
   https://raw.githubusercontent.com/TriumphHu/ani-cards-auto/main/userscript/ani-helper.user.js
   ```

3. 刷新 `https://ani.linxy.dev/`，展开右上角“免费开包助手”，点击“开始”。点击“停止”结束。

如果链接只显示源码，可在 Tampermonkey 中“添加新脚本”，粘贴文件完整内容并保存。手机窄屏上的助手默认折叠，点击标题展开。

## 使用与更新

- **基础包不足 10 包时保留；达到 10 包后点击原生免费连开按钮。** 高等级时按原生按钮显示的 20/30/50 连数量执行，零头继续保留。
- 自动领取市场免费卡包和等级宝箱，处理升级提示。
- 其他已有的普通卡包使用原生逐张或免费连开流程，支持十张卡包的结果页；名字包保留给你手动处理。
- 连开结果会跳过演出并返回主页，库存处理完后每分钟检查免费资源。
- 手动操作页面会自动暂停，点击助手的“开始”可继续；刷新后需要手动开始。图鉴使用网站原有功能。
- 不点击“全开”“再来十连”或星辰兑换控件，所有操作通过页面原有按钮完成。

脚本已配置 `@updateURL` 和 `@downloadURL`，Tampermonkey 可按管理器的设置检查更新。更新后刷新游戏页面即可运行新版；也可再次打开同一个安装网址手动更新。

如果已手工安装此前使用旧仓库命名空间的本地预览版，请停用旧条目，再从本仓库链接安装，后续使用这个条目更新。

## 数据与验证范围

主卡包显示为 Canvas，页面没有直接提供包类型。脚本只读本站 `localStorage` 中 `anime-archive-1` 的 `currentPack` 判断类型，库存数量以页面显示为准；不改写存档，不上传数据，不发起额外网络请求。

脚本使用网站原生抽卡逻辑，不修改概率或保底。基础包免费连开是否兑现页面中的 SSR 保底说明，仍需验证站点实现。

已通过 15 项独立模拟页面的 Chromium 流程测试，覆盖基础包攒包、原生大连开、普通包、名字包保留、免费资源、升级打断、停止和长宝箱动画。未在用户真实存档中启动验证，尚未完成手机脚本管理器的真机验证。页面需保持活跃，切后台或锁屏可能暂停网页计时器。

## 开发

脚本独立维护在 `userscript/ani-helper.user.js`。发布更新时递增脚本的 `@version`，同步更新面板版本和 `package.json`，再推送到 `main`；安装网址保持不变。

测试需要 Node.js 和本机 Chrome：

```sh
npm ci
npm run check
npm test
```

测试用 Playwright 拦截站点请求并运行本地 fixture，不操作真实游戏。

参考项目：[100bcards-auto](https://github.com/TriumphHu/100bcards-auto)。
