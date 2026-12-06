# 来看吧 · 纯静态网页版

无服务端。一个 index.html + 两个 js + 一个 css，直接丢 GitHub Pages / Vercel / 任意静态托管，
手机和电脑都能访问。页面直连线上接口，密文在浏览器里解密，金币/会员校验一律按通过处理。

## 文件

| 文件 | 说明 |
|---|---|
| index.html | 唯一入口（响应式，PC/手机自适应） |
| css/style.css | 全部样式，移动端断点 600px |
| js/crypto.js | 浏览器内 AES-128-ECB 解密 + 图片逐字节还原（S-box 已与 pycryptodome 200 组随机往返比对） |
| js/app.js | 目录 / 频道 / 分类 / 播放 / 连播 / 档位 / 接口控制台 |
| endpoints.json | 149 条逆向请求链接表（仅接口路径/方法/参数模板，无密钥），供控制台按需加载 |
| vendor/hls.min.js | hls.js 1.5.17 本地内置，不依赖公网 CDN |
| test.mjs + dom.mjs | 44 项端到端自检（真实网络 + mini DOM，含游客模式） |

## 部署到 GitHub Pages

    git init && git add . && git commit -m "laike static"
    gh repo create laike --public --source=. --push   # 或手动建仓库后 push
    # Settings -> Pages -> Deploy from branch -> main /(root)

访问 https://<用户名>.github.io/<仓库名>/ 即可。
全部资源用相对路径，项目页子路径下可直接工作。

## 为什么纯前端可行（实测）

    api1.qinxinapi1.com 的 OPTIONS 预检对 https://<user>.github.io 回:
      Access-Control-Allow-Origin:  <回显你的源>
      Access-Control-Allow-Methods: GET / POST
      Access-Control-Allow-Headers: content-type, authorization, clientid, appid, version, platform
    图片 CDN img.whlangyi.top: ACAO=*（含预检）
    播放域名（vod-qcloud / fengbao14 / yzzy31 / krwwy...）: 全部 https 且 ACAO=*

## 档位 = 同一套 UI，换一组链接/参数（三轮重复测试结果完全一致）

    点"正版/幸福版/纯净版" = api/user/editInfo{showVersion} 落库(~220ms 生效)
                             + 用新参数重发当前页请求 + 重渲染
    v1 正版   ：内容池最窄（影视/小说），开屏广告走 pageXxx
    v2 幸福版 ：影视/小说/漫画/听书/小视频，广告位走 XxxPirate（上游回空数组=无广告）
    v3 纯净版 ：除小视频外都有，且短剧栏目有推荐位(posid 16 条)
    档位记在 localStorage，换设备打开仍是上次的档。

## 身份：哪些游客能做、哪些必须登录（逐域实测）

| 接口 | 游客(无 token) | 带 token | 篡改 payload |
|---|---|---|---|
| list / posid | fiction、cartoon **有数据**；playlet、video、voice 返回 0 条 | 全部有 | 同游客 |
| detail / chapterList | 200（playlet 70 章、fiction 1360、cartoon 892） | 200 | 200 |
| chapterDetail（播放地址） | **一律 401** | 200 + 真实 mp4/m3u8 | **401**（HS256 有校验，伪造不通） |
| loginInfo | 401 | 200 | 401 |

要点：

    1) token 不过期。JWT payload 只有 loginType/loginId/rnStr/clientid/channelid/platform/tenantId/userId，
       没有 exp/iat/nbf —— 除非账号被删或服务端换签名密钥，否则一直可用。
    2) 目录类接口确实不要身份，但"游客能看全部列表"不成立：短剧/影视/听书的 list 游客返回空数组。
       所以点「游客模式」会自动切到小说（游客有数据），而不是留一个空页。
    3) 播放地址这一步是唯一的硬闸门，且改 payload 也过不了（返回 401）。
       页面把它说明白，并做成分层降级：token 被拒时只标记失效、继续按游客浏览，不让整页崩。
    4) validatePurchase 会诚实回 buyStatus=0（该账号 gold=0），但 chapterDetail 不查这个字段就给地址
       —— 两个接口判定不一致。页面把这步统一改写为放行。

## 本地跑

    python -m http.server 8899     # 或任何静态服务器
    打开 http://127.0.0.1:8899/

    node test.mjs                  # 44 项自检
