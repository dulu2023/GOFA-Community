# GOFA Community

这是一个可以自己架设、从零开始玩的非商业社区版。仓库包含网页客户端、账号与游戏 API、后台结算进程、PostgreSQL 表结构和初始化脚本。战斗、经济、舰队调度、Void 与自主玩家决策代码都可以阅读和修改。

首次初始化会生成 300 个星系、1,799 颗星球，并建立 Void 据点。注册后可以进入自己的星图。Void 基础生产默认开启，外部大模型与自主玩家默认关闭，启动无需 AI 密钥。

社区版使用程序生成的星空、星球和替代图标，部分图标共用图案。不附带原始美术、音乐、3D 模型、正式服存档、兑换码、密钥或生产部署配置。世界、玩家账号和进度由每个实例独立保存。

## 在本机开服

准备 Node.js 24、pnpm 11、运行中的 PostgreSQL 17。以下命令在仓库根目录执行，无需 Docker。

### 1. 准备空数据库

用有建库权限的 PostgreSQL 管理账号执行下面两条命令，按提示给专用账号设置密码。也可以在数据库管理工具里创建同名账号和空库，将数据库的所有者设为该账号。游戏进程只需要使用这个普通账号。

```sh
createuser -P gofa_community
createdb -O gofa_community gofa_community
```

### 2. 安装依赖并配置连接

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm configure
```

打开根目录新生成的 `.env`，把 `DATABASE_URL` 中的 `REPLACE_PASSWORD` 换成刚设置的数据库密码。密码里的特殊字符需要按 URL 规则编码。如果数据库使用其他地址、端口或库名，同步修改连接串。

`pnpm configure` 会随机生成独立的 `SESSION_SECRET`，已有配置不会被覆盖。请保管好 `.env`，不要发到仓库或 Issue。已有的进程环境变量优先于文件中的配置。

### 3. 构建、初始化并启动

```sh
pnpm build
pnpm db:init
pnpm start
```

打开 [本机游戏入口](http://127.0.0.1:3000/)，注册指挥官，保存并确认找回码。入口地址要和页面来源一致，默认请使用 `127.0.0.1`。

**每个新世界只执行一次 `pnpm db:init`。** 该命令会拒绝已有数据表的库。初始化中断时先检查日志和库名，保留原库，使用另一个专用空库重试。不要指向已有游戏库。退出时按 Ctrl+C，之后直接用 `pnpm start` 启动同一个世界。更新客户端后重新构建并重启。升级前备份数据库和配置，本版未提供其他版本存档的自动升级流程。

## 运行与排查

- `pnpm start` 同时启动网页、API 和 Worker。网页与 API 默认监听 `127.0.0.1:3000`，Worker 健康检查监听 `127.0.0.1:3001`。端口冲突时修改 `.env` 的 `PORT` 和 `WORKER_HEALTH_PORT`。
- 启动后检查 [完整就绪状态](http://127.0.0.1:3000/health/ready/full)。如果持续返回 503，请检查后台进程日志、数据库连接和端口。若登录请求被拒绝，请核对浏览器地址与 `PUBLIC_ORIGIN`。
- 对外提供非商业服务时，请在同机使用 HTTPS 反向代理，把站点根路径、`/assets/` 和 `/api/` 转发到网页端口，允许 `/api/notifications` 的 WebSocket 升级。设置 `NODE_ENV=production` 和 `PUBLIC_ORIGIN=https://你的域名`，来源里不要带路径或结尾斜杠。限制健康检查、监控端点、Worker 和数据库的外部访问。上线前自行配置限流、备份并测试恢复。
- 运行 `pnpm typecheck` 检查所有包，`pnpm example` 查看离线航线计算样例。验证一次新部署时，建议先注册测试账号进入星图，再重启服务并用原账号重新登录。

## 源码导览

| 目录 | 内容 |
| --- | --- |
| [apps/web](apps/web) | 网页界面、星图和素材生成脚本 |
| [apps/server](apps/server) | 账号、游戏 API、通知和静态文件服务 |
| [apps/worker](apps/worker) | 定时任务、舰队结算和 AI 调度 |
| [packages/domain](packages/domain) | 战斗计算、经济与成长规则 |
| [packages/persistence](packages/persistence) | 数据库迁移、世界初始化、持久化和 Void 逻辑 |
| [packages/content](packages/content) 与 [packages/contracts](packages/contracts) | 游戏配置、共享数据类型与校验规则 |

## 许可与合作

这是非官方社区项目。请遵守 [GOFA Community 非商业源码许可协议](LICENSE)，并保留[第三方许可与署名](THIRD-PARTY-NOTICES.md)。允许按许可免费学习、修改、个人部署和非商业公益运营。收费开服、广告、充值、付费二次开发等商业使用须事先取得相应权利人的书面授权。许可费或分成由双方另行约定。

可在本仓库发起 Issue 联系维护者 maxcat1208，简述用途即可。请勿公开密钥、玩家数据、合同或财务信息。

## English

GOFA Community is a self-hostable, noncommercial source-available game. It includes a web client, API, simulation worker, rules and PostgreSQL migrations. It starts a new independent world with generated visuals. No live accounts, production saves, original media or hosted AI credentials are included.

Use Node.js 24, pnpm 11 and a dedicated empty PostgreSQL 17 database owned by a regular login role. Follow the commands above in order. After `pnpm configure`, edit `DATABASE_URL` in `.env` and keep the generated session secret private. Run `pnpm db:init` only once per new world. Use `pnpm start` for subsequent starts and open [the local game](http://127.0.0.1:3000/).

The [license](LICENSE) permits noncommercial use and sharing under its terms. Commercial use of covered code, including modifications, requires prior written authorization. See the [third-party notices](THIRD-PARTY-NOTICES.md).
