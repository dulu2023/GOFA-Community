# GOFA Community

这里提供可独立编译的 TypeScript 客户端模块，供非商业学习、修改和协作。可以用示例观察舰队沿弧线移动时的位置变化，也可以用自己的数据绘制星图。

## 运行航线示例

使用 Node.js 24 和 pnpm 11，在仓库根目录运行以下命令。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
pnpm run example
```

示例在本地计算一段两分钟航线的五个位置。修改 [航线示例](examples/route.mjs) 中的起点、终点与视口大小，即可观察轨迹变化。

## 源码导览

| 目录 | 用途 |
| --- | --- |
| [星图](apps/web/src/features/space) | 星系布局、领地多边形、星图模式和相机缩放 |
| [舰队移动](apps/web/src/features/fleet-movement) | 分段进度、剩余时间与航线坐标 |
| [网络](apps/web/src/api) | 客户端请求、断线重连和刷新合并 |
| [状态](apps/web/src/state) | 服务端时钟校准、星区缓存与完整性检查 |
| [协议](packages/contracts/src) | 数据类型、消息及字段校验 |

星图渲染和浏览器缓存模块需要浏览器环境。接入时请使用自己有权使用的服务和数据。此发布范围仅涵盖上述客户端模块和协议，完整游戏运行还需要界面、素材、服务端、结算程序及数据库。

## 授权与合作

非商业使用和再分发遵循 [GOFA Community 非商业源码许可协议](LICENSE)。修改版用于收费、广告、商业托管或其他商业用途前，须另行取得书面授权。可在本仓库发起 Issue 说明拟使用的模块和业务场景，联系维护者 maxcat1208。请将联系方式、合同与财务资料留到私下沟通。许可费或分成由双方另行约定。

## English

This source-available collection contains client modules for star maps, fleet routes, network requests, caching and protocol validation. Use Node.js 24 and pnpm 11 with the commands above to compile the modules and print five points along an offline route. A playable deployment requires separate UI, assets, server, simulation and database components.

The [noncommercial license](LICENSE) allows study, modification and noncommercial sharing. Commercial use, including modified versions, requires a separate written agreement in advance. Open an issue with a brief description of the intended use to contact maxcat1208. Keep personal and financial details private.
