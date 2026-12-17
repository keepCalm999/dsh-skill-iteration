# 开发、验证与发布

`dsh-skill-iteration` 是独立的 DSH Web 插件。`src/index.ts` 注册技能来源和所有者接口，`src/registry.ts` 保存版本，`src/trace.ts` 按回答定位实际加载的版本，`src/workflow.ts` 管理评价和两次试跑，`src/trial.ts` 提供只读文件工具。网页入口在 `src/client.tsx`。

## 本地构建

在插件目录运行以下命令。安装使用插件自己的锁文件。`npm pack` 会依次检查类型、运行测试并构建安装包，仓库根目录需已有 `output` 文件夹。

```powershell
pnpm.cmd --ignore-workspace install --frozen-lockfile
npm.cmd pack --pack-destination ../../output
```

`npm test` 可单独运行。`tests/recorded/skill-turn.json` 来自本地模拟模型驱动的 Web 会话，仅保留与本轮相关的事件。路径、技能名和消息标识已替换，输出包含核对用的评价输入。

## 浏览器回归测试

从构建过的 Harness 仓库根目录打开一个专用 PowerShell 窗口，用临时配置安装刚打出的包。这里使用本地模拟服务，勿填入真实密钥。

```powershell
$env:DSH_HOME = Join-Path $PWD "tmp/skill-iteration/check-$([guid]::NewGuid())"
$env:DSH_AGENTS_HOME = Join-Path $env:DSH_HOME "agents"
$env:DEEPSEEK_BASE_URL = "http://127.0.0.1:19679"
$env:DEEPSEEK_API_KEY = "local-test-only"
$env:DSH_PROFILE = $null
pnpm.cmd dsh plugin --profile web add (Resolve-Path .\output\dsh-skill-iteration-0.4.0.tgz).Path
pnpm.cmd dsh web --patch apps/web/tests/pin-browse-picker.overlay.yml --no-open --port 19678
```

在第二个窗口从仓库根目录执行以下命令，粘贴上一个窗口显示的临时登录地址。测试使用仓库内的 Playwright 和本机 Chromium。若浏览器安装在其他位置，用 `CHROMIUM_PATH` 指定可执行文件。

```powershell
$env:SI_URL = Read-Host "粘贴本地测试地址"
node plugins/dsh-skill-iteration/tests/web-smoke.mjs
```

测试会导入一个随机命名的技能，用模拟服务触发自动加载、改写、两次 CSV 读取、启用、开关切换和恢复。测试结束后停止临时 Web 进程。用真实模型评估质量时，请另外使用获得授权的数据，核对运行结果和调用费用。

## H5 验证

在仓库根目录运行 `node --experimental-strip-types plugins/dsh-skill-iteration/tests/h5-trial.mjs` 检查本机 Python。用 `--input` 传入 H5 路径，用 `--python` 指定解释器。可用 `--missing` 测试缺少依赖的情况。仅在确认允许下载两个依赖时指定 `--index https://pypi.tuna.tsinghua.edu.cn/simple` 测试临时环境。

浏览器回归默认使用 CSV。将运行浏览器测试的窗口中 `SI_H5` 设为 `1` 可使用本地 R003 文件和模拟模型，分别从官方 PyPI 和清华镜像实际安装依赖。测试会产生临时试跑数据。结束后关闭测试用窗口。

## 准备上架

1. 确定包名归属、作者、许可证和公开仓库，再补齐 `package.json` 的对应字段。若改包名，同步修改 `cordis.patch.yml` 的加载名及 `build.mjs` 中浏览器模块标识，验证打包安装。
2. 按[打包与安装插件](../../docs/user/develop/basic/publish.zh.md)在目标 DSH 版本上验证。当前仅声明 `0.3.0-rc.2`。核对中英文信息、图标、第三方声明和打包文件。安装包无需包含任何用户配置、实验数据或密钥。
3. 发布后按目标社区的收录流程提交 npm 包和版本。DSH 的[插件索引](../../docs/user/guide/plugin-market.zh.md)也支持固定提交的 Git 来源，选用该方式前应确保对应提交含构建产物。当前源码默认忽略 `lib/`，直接引用源码提交无法加载。打包不会自动上传或上架。
