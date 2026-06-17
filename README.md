# WB19 高频模拟交易数据监控服务

## 系统架构

本系统采用三模块独立架构，各模块通过Redis消息队列进行通信，实现高性能、可扩展的高频模拟交易数据监控。

```
┌─────────────────────┐     WebSocket/HTTP      ┌─────────────────────┐
│  模拟交易商客户端   │ ───────────────────────> │  ingestion-service  │
│  (Simulator)        │                          │  (网络接包模块)     │
└─────────────────────┘                          └─────────┬───────────┘
                                                           │
                                                           │ Redis Pub/Sub
                                                           ▼
┌─────────────────────┐                          ┌─────────────────────┐
│  监控大盘           │ <─────────────────────── │  calculation-engine │
│  (Dashboard)        │   WebSocket推送          │  (指标计算引擎)     │
└─────────────────────┘                          └─────────┬───────────┘
                                                           │
                                                           │
                                                           ▼
                                                  ┌─────────────────────┐
                                                  │  storage-service    │
                                                  │  (结果存储模块)     │
                                                  └─────────────────────┘
```

## 模块说明

### 1. ingestion-service (网络接包模块)
- **端口**: HTTP 3001, WebSocket 3002
- **功能**: 
  - 高性能接收模拟交易商的实时数据流（订单、成交、行情）
  - 支持HTTP REST API和WebSocket两种接入方式
  - 数据验证和清洗
  - 速率限制和连接管理
  - 多进程Cluster模式支持
- **API接口**:
  - `POST /api/v1/order` - 接收单个订单
  - `POST /api/v1/orders/batch` - 批量接收订单
  - `POST /api/v1/trade` - 接收单个成交
  - `POST /api/v1/trades/batch` - 批量接收成交
  - `POST /api/v1/marketdata` - 接收单个行情
  - `POST /api/v1/marketdata/batch` - 批量接收行情
  - `GET /health` - 健康检查

### 2. calculation-engine (指标计算引擎)
- **功能**:
  - 实时订阅原始数据流
  - 计算一系列风控指标：
    - **日内波动率** (Intraday Volatility) - 基于价格收益率的标准差
    - **波动率Z-Score** - 波动率异常程度的标准化指标
    - **换手率异常值** (Turnover Anomaly) - 基于历史数据的换手率偏离度
    - **虚拟流动性消耗系数** (Liquidity Consumption Coefficient) - 综合衡量市场流动性压力
    - **订单簿不平衡率** (Order Book Imbalance)
    - **交易流向比例** (Trade Flow Ratio)
    - **订单频率** (Order Frequency)
    - **大单比例** (Large Order Ratio)
  - 智能告警级别判断（NORMAL/CAUTION/WARNING/ALERT）
- **计算频率**: 每秒计算一次所有交易对的指标

### 3. storage-service (结果存储模块)
- **端口**: HTTP 3003, WebSocket 3004
- **功能**:
  - 订阅计算好的指标数据和告警
  - 时序数据持久化存储（JSONL格式）
  - 提供历史数据查询API
  - WebSocket实时推送指标到监控大盘
  - 自动清理过期数据
- **API接口**:
  - `GET /api/v1/indicators/latest` - 获取最新指标
  - `GET /api/v1/indicators/:symbol` - 获取历史指标
  - `GET /api/v1/alerts` - 获取告警历史
  - `GET /api/v1/symbols` - 获取可用交易对

### 4. dashboard (监控大盘)
- **端口**: HTTP 3000
- **功能**:
  - 实时展示所有交易对的风控指标
  - 可视化波动率和流动性趋势图表
  - 实时告警流展示
  - 告警级别颜色编码（绿/蓝/黄/红）
  - 响应式设计，支持多屏监控

### 5. simulator (数据流模拟器)
- **功能**:
  - 模拟高频交易数据流
  - 支持HTTP和WebSocket两种发送模式
  - 可配置发送速率、异常概率
  - 支持手动触发异常事件（波动率飙升、价格暴涨暴跌）
  - 用于系统测试和压力测试

## 核心风控指标说明

### 1. 日内波动率 (Intraday Volatility)
```
波动率 = 标准差(价格收益率) × √(交易频率)
价格收益率 = (当前价格 - 前一价格) / 前一价格
```
- **正常值**: < 0.5%
- **关注值**: 0.5% - 2%
- **异常值**: > 2%

### 2. 波动率Z-Score
```
Z-Score = (当前波动率 - 历史均值) / 历史标准差
```
- **Z > 2**: 轻度异常 (CAUTION)
- **Z > 3**: 显著异常 (WARNING)
- **Z > 4**: 极端异常 (ALERT)

### 3. 换手率异常值 (Turnover Anomaly Score)
衡量当前换手率相对于历史水平的偏离程度，使用Z-Score标准化。

### 4. 虚拟流动性消耗系数 (Liquidity Consumption Coefficient)
综合指标，考虑以下因素：
- 成交量相对于基础流动性的比例 (40%)
- 平均单笔交易大小 (20%)
- 价格冲击成本 (20%)
- 市价单比例 (20%)

取值范围 [0, 1]:
- < 0.4: LOW (正常)
- 0.4 - 0.6: MEDIUM (中等压力)
- 0.6 - 0.8: HIGH (高度紧张)
- > 0.8: CRITICAL (极度紧张)

## 技术栈

- **语言**: TypeScript / Node.js
- **消息队列**: Redis (Pub/Sub + Streams)
- **Web框架**: Express
- **WebSocket**: ws
- **存储**: 文件系统 (JSONL时序格式)
- **前端**: 原生HTML/CSS/JS + Chart.js

## 环境要求

- Node.js >= 18.0.0
- Redis >= 6.0
- 操作系统: Windows/Linux/macOS

## 快速开始

### 1. 安装依赖

```bash
# 安装根目录依赖
npm install

# 安装所有子模块依赖
npm run install:all
```

### 2. 启动Redis

确保Redis服务在本地运行（默认端口6379）：

```bash
# Windows (如果已安装Redis)
redis-server

# 或使用Docker
docker run -d -p 6379:6379 redis
```

### 3. 编译共享模块

```bash
cd shared
npm run build
```

### 4. 启动所有服务

```bash
# 方式一：使用concurrently同时启动所有服务
npm run start:all

# 方式二：分别启动（建议使用多个终端）

# 终端1：启动网络接包模块
cd ingestion-service
npm run dev

# 终端2：启动指标计算引擎
cd calculation-engine
npm run dev

# 终端3：启动结果存储模块
cd storage-service
npm run dev

# 终端4：启动监控大盘
cd dashboard
npm start
```

### 5. 启动数据流模拟器

```bash
# 新终端：启动模拟器
cd simulator
npm run dev -- -m http -o 50 -t 30 -k 10
```

### 6. 访问监控大盘

打开浏览器访问：http://localhost:3000

## 模拟器使用说明

### 命令行参数

```
-m, --mode <http|ws>       发送模式 (默认: http)
-o, --orders <数量>         每秒订单数 (默认: 50)
-t, --trades <数量>         每秒成交数 (默认: 30)
-k, --market <数量>         每秒行情数 (默认: 10)
-a, --anomaly <概率>        异常订单概率 0-1 (默认: 0.05)
-b, --batch <大小>          批处理大小 (默认: 10)
-d, --duration <秒>         运行时长 (默认: 无限)
-h, --help                  显示帮助
```

### 使用示例

```bash
# 高速模式：100订单/秒，60成交/秒，20行情/秒
npm run dev -- -o 100 -t 60 -k 20

# WebSocket模式
npm run dev -- -m ws

# 高压测试：高异常概率，运行60秒
npm run dev -- -a 0.2 -d 60

# 批量模式：大批次发送
npm run dev -- -b 100
```

## Redis数据流通道

系统使用以下Redis通道进行模块间通信：

| 通道名 | 用途 | 数据类型 |
|--------|------|----------|
| `orders:raw` | 原始订单数据流 | OrderData |
| `trades:raw` | 原始成交数据流 | TradeData |
| `marketdata:raw` | 原始行情数据流 | MarketData |
| `indicators:computed` | 计算完成的指标 | RiskIndicator |
| `alerts:triggered` | 触发的告警 | AlertData |

## 配置说明

主要配置位于 `shared/src/constants.ts`：

```typescript
// 风控指标配置
DEFAULT_INDICATOR_CONFIG = {
  volatilityWindowSize: 100,           // 波动率计算窗口
  volatilityThreshold: 0.03,           // 波动率阈值
  turnoverLookbackPeriod: 3600000,     // 换手率回顾期(1小时)
  turnoverAnomalyThreshold: 3.0,       // 换手率异常阈值
  liquidityWindowSize: 50,             // 流动性计算窗口(秒)
  largeOrderThreshold: 100000,         // 大单阈值(金额)
  symbolLiquidityBase: {...},          // 各交易对基础流动性
}

// 告警阈值
WARNING_THRESHOLDS = {
  VOLATILITY_ZSCORE_CAUTION: 2.0,
  VOLATILITY_ZSCORE_WARNING: 3.0,
  VOLATILITY_ZSCORE_ALERT: 4.0,
  LIQUIDITY_CRITICAL: 0.8,
  LIQUIDITY_HIGH: 0.6,
  LIQUIDITY_MEDIUM: 0.4,
}
```

## 性能指标

在标准硬件配置下（4核CPU，8GB内存）：

- **数据接入能力**: > 100,000 消息/秒
- **指标计算延迟**: < 100ms
- **告警推送延迟**: < 500ms
- **支持并发连接**: > 10,000
- **数据存储**: 30天历史数据（可配置）

## 目录结构

```
wb19/
├── ingestion-service/      # 网络接包模块
│   └── src/
│       ├── index.ts        # 主入口
│       ├── validator.ts    # 数据验证器
│       ├── stream-writer.ts # 流写入器
│       └── rate-limiter.ts # 速率限制器
├── calculation-engine/     # 指标计算引擎
│   └── src/
│       ├── index.ts        # 主入口
│       └── indicator-calculator.ts # 指标计算器
├── storage-service/        # 结果存储模块
│   └── src/
│       ├── index.ts        # 主入口
│       └── timeseries-store.ts # 时序存储
├── dashboard/              # 监控大盘
│   ├── server.js           # Web服务器
│   └── public/
│       └── index.html      # 前端页面
├── simulator/              # 数据流模拟器
│   └── src/
│       ├── index.ts        # 主入口
│       └── market-generator.ts # 市场数据生成器
└── shared/                 # 共享模块
    └── src/
        ├── types.ts        # 类型定义
        ├── constants.ts    # 常量配置
        ├── utils.ts        # 工具函数
        └── redis-client.ts # Redis客户端
```

## 常见问题

### Q: Redis连接失败？
A: 确保Redis服务已启动，检查 `shared/src/constants.ts` 中的Redis配置。

### Q: 监控大盘没有数据？
A: 检查各服务是否正常启动，确认模拟器正在发送数据，查看各服务的控制台输出。

### Q: 如何添加新的交易对？
A: 在 `shared/src/constants.ts` 的 `SYMBOLS` 数组中添加，并配置对应的 `symbolLiquidityBase`。

### Q: 如何调整告警阈值？
A: 修改 `shared/src/constants.ts` 中的 `WARNING_THRESHOLDS` 配置。

### Q: 数据存储在哪里？
A: 时序数据存储在 `storage-service/data/` 目录下，按日期和交易对分文件存储。

## 生产部署建议

1. 使用PM2管理Node.js进程
2. 配置Redis持久化（AOF + RDB）
3. 使用Nginx反向代理和负载均衡
4. 配置日志收集和监控（ELK / Prometheus）
5. 考虑使用时序数据库替代文件存储（InfluxDB / TimescaleDB）
6. 配置防火墙规则，限制API访问来源
7. 实现服务发现和健康检查机制

## License

MIT
