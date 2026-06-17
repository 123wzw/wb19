import axios from 'axios';
import * as fs from 'fs/promises';
import * as path from 'path';
import { RedisClient } from 'shared/redis-client';
import { BlackSwanEvent, RiskIndicator, AlertData, SliceAnalysisReport } from 'shared/types';
import { SYMBOLS, BLACK_SWAN_EVENT_TYPES, BLACK_SWAN_DEFAULT_PARAMS } from 'shared/constants';
import { ReportGenerator } from './report-generator';

const STORAGE_API_URL = 'http://localhost:3003';

interface AnalyzeOptions {
  eventId?: string;
  symbol?: string;
  eventType?: string;
  timestamp?: number;
  windowBeforeMs: number;
  windowAfterMs: number;
  outputFormat: 'json' | 'markdown';
  outputFile?: string;
}

const DEFAULT_OPTIONS: AnalyzeOptions = {
  windowBeforeMs: 300000,
  windowAfterMs: 600000,
  outputFormat: 'markdown',
};

class AnalysisTool {
  private reportGenerator: ReportGenerator;
  private redisClient: RedisClient | null = null;

  constructor() {
    this.reportGenerator = new ReportGenerator();
  }

  public async analyze(options: Partial<AnalyzeOptions>): Promise<SliceAnalysisReport | null> {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    this.reportGenerator = new ReportGenerator({
      windowBeforeMs: opts.windowBeforeMs,
      windowAfterMs: opts.windowAfterMs,
    });

    let event: BlackSwanEvent | null = null;

    if (opts.eventId) {
      event = await this.getEventById(opts.eventId);
    } else if (opts.symbol && opts.eventType && opts.timestamp) {
      event = {
        eventId: 'custom',
        eventType: opts.eventType as any,
        symbol: opts.symbol,
        timestamp: opts.timestamp,
        params: BLACK_SWAN_DEFAULT_PARAMS[opts.eventType as keyof typeof BLACK_SWAN_DEFAULT_PARAMS] || {},
        description: '自定义分析事件',
      };
    } else {
      console.error('错误: 请提供事件ID (--event-id) 或 完整事件信息 (--symbol --event-type --timestamp)');
      return null;
    }

    if (!event) {
      console.error('错误: 未找到指定的黑天鹅事件');
      return null;
    }

    console.log(`[Analysis] 正在分析事件: ${event.eventType} - ${event.symbol}`);
    console.log(`[Analysis] 事件时间: ${new Date(event.timestamp).toISOString()}`);
    console.log(`[Analysis] 分析窗口: 前 ${opts.windowBeforeMs / 1000}s / 后 ${opts.windowAfterMs / 1000}s`);

    const startTime = event.timestamp - opts.windowBeforeMs;
    const endTime = event.timestamp + opts.windowAfterMs;

    const indicators = await this.fetchIndicators(event.symbol, startTime, endTime);
    const alerts = await this.fetchAlerts(startTime, endTime, undefined, event.symbol);

    console.log(`[Analysis] 获取到 ${indicators.length} 条指标数据, ${alerts.length} 条告警数据`);

    const report = this.reportGenerator.generateReport(event, indicators, alerts);

    if (opts.outputFile) {
      await this.saveReport(report, opts.outputFile, opts.outputFormat);
      console.log(`[Analysis] 报告已保存到: ${opts.outputFile}`);
    } else {
      const output = opts.outputFormat === 'json' 
        ? JSON.stringify(report, null, 2)
        : this.reportGenerator.formatReportAsMarkdown(report);
      console.log('\n' + output);
    }

    return report;
  }

  public async listEvents(limit: number = 20): Promise<BlackSwanEvent[]> {
    try {
      const redis = RedisClient.getInstance();
      await redis.connect();
      
      const events = await redis.lRange<BlackSwanEvent>('blackswan:history', 0, limit - 1);
      
      console.log(`\n黑天鹅事件历史 (最近 ${Math.min(limit, events.length)} 条):`);
      console.log('='.repeat(80));
      console.log('ID'.padEnd(15) + '类型'.padEnd(22) + '交易对'.padEnd(12) + '时间');
      console.log('-'.repeat(80));
      
      for (const event of events) {
        const time = new Date(event.timestamp).toLocaleString();
        console.log(
          event.eventId.padEnd(15) +
          event.eventType.padEnd(22) +
          event.symbol.padEnd(12) +
          time
        );
      }
      console.log('='.repeat(80) + '\n');
      
      return events;
    } catch (err) {
      console.error('获取事件列表失败:', err);
      return [];
    }
  }

  private async getEventById(eventId: string): Promise<BlackSwanEvent | null> {
    try {
      const redis = RedisClient.getInstance();
      await redis.connect();
      
      const events = await redis.lRange<BlackSwanEvent>('blackswan:history', 0, -1);
      return events.find(e => e.eventId === eventId) || null;
    } catch {
      return null;
    }
  }

  private async fetchIndicators(
    symbol: string,
    startTime: number,
    endTime: number
  ): Promise<RiskIndicator[]> {
    try {
      const response = await axios.get(
        `${STORAGE_API_URL}/api/v1/indicators/${symbol}`,
        {
          params: { startTime, endTime },
          timeout: 10000,
        }
      );
      return response.data.data || [];
    } catch (err) {
      console.warn('[Analysis] 无法从API获取指标数据，尝试从Redis获取...');
      
      try {
        const redis = RedisClient.getInstance();
        await redis.connect();
        
        const indicators: RiskIndicator[] = [];
        const startMinute = Math.floor(startTime / 60000);
        const endMinute = Math.floor(endTime / 60000);
        
        for (let min = startMinute; min <= endMinute; min++) {
          const key = `indicators:${symbol}:${min}`;
          const data = await redis.lRange<RiskIndicator>(key, 0, -1);
          indicators.push(...data.filter(
            i => i.timestamp >= startTime && i.timestamp <= endTime
          ));
        }
        
        return indicators.sort((a, b) => a.timestamp - b.timestamp);
      } catch {
        console.error('[Analysis] 获取指标数据失败');
        return [];
      }
    }
  }

  private async fetchAlerts(
    startTime: number,
    endTime: number,
    level?: string,
    symbol?: string
  ): Promise<AlertData[]> {
    try {
      const response = await axios.get(
        `${STORAGE_API_URL}/api/v1/alerts`,
        {
          params: { startTime, endTime, level, symbol },
          timeout: 10000,
        }
      );
      return response.data.data || [];
    } catch (err) {
      console.warn('[Analysis] 无法从API获取告警数据');
      return [];
    }
  }

  private async saveReport(
    report: SliceAnalysisReport,
    filePath: string,
    format: 'json' | 'markdown'
  ): Promise<void> {
    const content = format === 'json'
      ? JSON.stringify(report, null, 2)
      : this.reportGenerator.formatReportAsMarkdown(report);
    
    const resolvedPath = path.resolve(filePath);
    await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
    await fs.writeFile(resolvedPath, content, 'utf-8');
  }

  public async triggerBlackSwan(
    symbol: string,
    eventType: string,
    params?: Record<string, number>
  ): Promise<void> {
    console.log(`[Trigger] 触发黑天鹅事件: ${eventType} - ${symbol}`);
    
    try {
      const redis = RedisClient.getInstance();
      await redis.connect();
      
      const event: BlackSwanEvent = {
        eventId: `BS_MANUAL_${Date.now()}`,
        eventType: eventType as any,
        symbol,
        timestamp: Date.now(),
        params: params || {},
        description: '手动触发的黑天鹅事件',
      };
      
      await redis.publish('blackswan:events', event);
      await redis.lPush('blackswan:history', event);
      
      console.log(`[Trigger] 事件已发布，ID: ${event.eventId}`);
      console.log(`[Trigger] 请运行分析命令查看效果: npm run analyze -- --event-id ${event.eventId}`);
    } catch (err) {
      console.error('[Trigger] 触发事件失败:', err);
    }
  }
}

function parseArgs(): { command: string; options: any } {
  const args = process.argv.slice(2);
  const options: any = {};
  let command = 'analyze';

  if (args.length > 0 && !args[0].startsWith('-')) {
    command = args.shift()!;
  }

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--event-id':
      case '-e':
        options.eventId = args[++i];
        break;
      case '--symbol':
      case '-s':
        options.symbol = args[++i];
        break;
      case '--event-type':
      case '-t':
        options.eventType = args[++i];
        break;
      case '--timestamp':
        options.timestamp = parseInt(args[++i]);
        break;
      case '--before':
      case '-b':
        options.windowBeforeMs = parseInt(args[++i]) * 1000;
        break;
      case '--after':
      case '-a':
        options.windowAfterMs = parseInt(args[++i]) * 1000;
        break;
      case '--format':
      case '-f':
        options.outputFormat = args[++i];
        break;
      case '--output':
      case '-o':
        options.outputFile = args[++i];
        break;
      case '--limit':
      case '-n':
        options.limit = parseInt(args[++i]);
        break;
      case '--params':
        const paramsStr = args[++i];
        options.params = JSON.parse(paramsStr);
        break;
      case '--help':
      case '-h':
        printHelp();
        process.exit(0);
        break;
    }
  }

  return { command, options };
}

function printHelp(): void {
  console.log('黑天鹅事件数据分析工具');
  console.log('');
  console.log('用法: npm run analyze [命令] [选项]');
  console.log('');
  console.log('命令:');
  console.log('  analyze     分析指定事件 (默认)');
  console.log('  list        列出历史黑天鹅事件');
  console.log('  trigger     手动触发黑天鹅事件');
  console.log('');
  console.log('分析选项:');
  console.log('  -e, --event-id <ID>           要分析的事件ID');
  console.log('  -s, --symbol <交易对>         交易对符号 (与--event-type配合)');
  console.log('  -t, --event-type <类型>       事件类型 (自定义分析)');
  console.log('  --timestamp <时间戳>          事件时间戳 (自定义分析)');
  console.log('  -b, --before <秒>             事件前分析窗口 (默认: 300)');
  console.log('  -a, --after <秒>              事件后分析窗口 (默认: 600)');
  console.log('  -f, --format <json|markdown>  输出格式 (默认: markdown)');
  console.log('  -o, --output <文件>           输出到文件');
  console.log('');
  console.log('列表选项:');
  console.log('  -n, --limit <数量>            显示最近N条事件 (默认: 20)');
  console.log('');
  console.log('触发选项:');
  console.log('  -s, --symbol <交易对>         交易对符号');
  console.log('  -t, --event-type <类型>       事件类型');
  console.log('  --params <JSON>              事件参数 JSON');
  console.log('');
  console.log('可用事件类型:');
  for (const type of BLACK_SWAN_EVENT_TYPES) {
    console.log(`  ${type.padEnd(25)} ${(BLACK_SWAN_DEFAULT_PARAMS as any)[type] ? '' : ''}`);
  }
  console.log('');
  console.log('示例:');
  console.log('  # 列出历史事件');
  console.log('  npm run analyze -- list -n 10');
  console.log('');
  console.log('  # 分析指定事件');
  console.log('  npm run analyze -- -e BS_123456');
  console.log('');
  console.log('  # 分析指定时间点并导出报告');
  console.log('  npm run analyze -- -s BTCUSDT -t FLASH_CRASH --timestamp 1234567890000 -o report.md');
  console.log('');
  console.log('  # 手动触发事件');
  console.log('  npm run analyze -- trigger -s BTCUSDT -t FLASH_CRASH');
  console.log('');
  console.log('  # 带自定义参数触发');
  console.log('  npm run analyze -- trigger -s BTCUSDT -t FLASH_CRASH --params \'{"priceDropPercent":0.3,"durationMs":60000}\'');
}

async function main() {
  const { command, options } = parseArgs();
  const tool = new AnalysisTool();

  try {
    switch (command) {
      case 'list':
        await tool.listEvents(options.limit || 20);
        break;
      case 'trigger':
        if (!options.symbol || !options.eventType) {
          console.error('错误: 触发事件需要指定 --symbol 和 --event-type');
          process.exit(1);
        }
        await tool.triggerBlackSwan(options.symbol, options.eventType, options.params);
        break;
      case 'analyze':
      default:
        const report = await tool.analyze(options);
        if (!report) {
          process.exit(1);
        }
        break;
    }
  } catch (err) {
    console.error('执行出错:', err);
    process.exit(1);
  }

  process.exit(0);
}

main();

export { AnalysisTool, ReportGenerator };
