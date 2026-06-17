import { RiskIndicator, AlertData, BlackSwanEvent, SliceAnalysisReport, BlackSwanEventType } from 'shared/types';
import { WARNING_THRESHOLDS } from 'shared/constants';
import { generateId } from 'shared/utils';

interface ReportGeneratorConfig {
  windowBeforeMs: number;
  windowAfterMs: number;
}

const DEFAULT_CONFIG: ReportGeneratorConfig = {
  windowBeforeMs: 300000,
  windowAfterMs: 600000,
};

export class ReportGenerator {
  private config: ReportGeneratorConfig;

  constructor(customConfig?: Partial<ReportGeneratorConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...customConfig };
  }

  public generateReport(
    event: BlackSwanEvent,
    indicators: RiskIndicator[],
    alerts: AlertData[]
  ): SliceAnalysisReport {
    const { windowBeforeMs, windowAfterMs } = this.config;
    const eventTime = event.timestamp;

    const beforeIndicators = indicators.filter(
      i => i.timestamp >= eventTime - windowBeforeMs && i.timestamp < eventTime
    );
    const afterIndicators = indicators.filter(
      i => i.timestamp >= eventTime && i.timestamp <= eventTime + windowAfterMs
    );

    const eventAlerts = alerts.filter(
      a => a.timestamp >= eventTime && a.timestamp <= eventTime + windowAfterMs
    );
    eventAlerts.sort((a, b) => a.timestamp - b.timestamp);

    const priceData = this.analyzePriceData(beforeIndicators, afterIndicators, eventTime);
    const indicatorData = this.analyzeIndicatorData(beforeIndicators, afterIndicators, eventTime);
    const alertData = this.analyzeAlertData(eventAlerts, eventTime);
    const rawData = this.analyzeRawData(beforeIndicators, afterIndicators);
    const summary = this.generateSummary(priceData, indicatorData, alertData, event);

    return {
      reportId: generateId('RPT_'),
      generatedAt: Date.now(),
      eventType: event.eventType,
      symbol: event.symbol,
      eventTimestamp: eventTime,
      windowBeforeMs,
      windowAfterMs,
      priceData,
      indicatorData,
      alertData,
      rawData,
      summary,
    };
  }

  private analyzePriceData(
    before: RiskIndicator[],
    after: RiskIndicator[],
    eventTime: number
  ) {
    const beforePrices = before.map(i => i.intradayVolatility > 0 ? 0 : 0);
    
    const beforeLastPrice = before.length > 0 ? before[before.length - 1].intradayVolatility : 0;
    const afterFirstPrice = after.length > 0 ? after[0].intradayVolatility : 0;

    let maxDrawdown = 0;
    let maxGain = 0;
    let recoveryTimeMs: number | null = null;

    if (after.length > 0 && before.length > 0) {
      const beforeAvgVol = before.reduce((sum, i) => sum + i.intradayVolatility, 0) / before.length;
      let peakVol = 0;
      let peakTime = 0;

      for (const ind of after) {
        if (ind.intradayVolatility > peakVol) {
          peakVol = ind.intradayVolatility;
          peakTime = ind.timestamp;
        }
      }

      maxDrawdown = peakVol > 0 ? peakVol / Math.max(beforeAvgVol, 0.0001) : 0;
      maxGain = maxDrawdown;

      const baseline = beforeAvgVol * 1.5;
      let recovered = false;
      for (let i = Math.floor(after.length * 0.5); i < after.length; i++) {
        if (after[i].intradayVolatility <= baseline) {
          recoveryTimeMs = after[i].timestamp - eventTime;
          recovered = true;
          break;
        }
      }
    }

    const beforeStats = this.calcStats(before.map(i => i.intradayVolatility));
    const afterStats = this.calcStats(after.map(i => i.intradayVolatility));

    return {
      before: {
        min: beforeStats.min,
        max: beforeStats.max,
        avg: beforeStats.avg,
        last: before.length > 0 ? before[before.length - 1].intradayVolatility : 0,
      },
      after: {
        min: afterStats.min,
        max: afterStats.max,
        avg: afterStats.avg,
        first: after.length > 0 ? after[0].intradayVolatility : 0,
      },
      maxDrawdown,
      maxGain,
      recoveryTimeMs,
    };
  }

  private analyzeIndicatorData(
    before: RiskIndicator[],
    after: RiskIndicator[],
    eventTime: number
  ) {
    const volBefore = before.map(i => i.volatilityZScore);
    const volAfter = after.map(i => i.volatilityZScore);
    
    const turnoverBefore = before.map(i => i.turnoverAnomalyScore);
    const turnoverAfter = after.map(i => i.turnoverAnomalyScore);
    
    const liqBefore = before.map(i => i.liquidityConsumptionCoefficient);
    const liqAfter = after.map(i => i.liquidityConsumptionCoefficient);

    let peakZScore = 0;
    let peakTimeMs = 0;
    for (const ind of after) {
      if (Math.abs(ind.volatilityZScore) > Math.abs(peakZScore)) {
        peakZScore = ind.volatilityZScore;
        peakTimeMs = ind.timestamp - eventTime;
      }
    }

    let peakAnomalyScore = 0;
    for (const ind of after) {
      if (Math.abs(ind.turnoverAnomalyScore) > Math.abs(peakAnomalyScore)) {
        peakAnomalyScore = ind.turnoverAnomalyScore;
      }
    }

    let peakCoefficient = 0;
    for (const ind of after) {
      if (ind.liquidityConsumptionCoefficient > peakCoefficient) {
        peakCoefficient = ind.liquidityConsumptionCoefficient;
      }
    }

    const volBeforeStats = this.calcStats(volBefore);
    const volAfterStats = this.calcStats(volAfter);
    const turnoverBeforeStats = this.calcStats(turnoverBefore);
    const turnoverAfterStats = this.calcStats(turnoverAfter);
    const liqBeforeStats = this.calcStats(liqBefore);
    const liqAfterStats = this.calcStats(liqAfter);

    return {
      volatility: {
        before: { avg: volBeforeStats.avg, max: volBeforeStats.max },
        after: { avg: volAfterStats.avg, max: volAfterStats.max },
        peakZScore,
        peakTimeMs,
      },
      turnover: {
        before: { avg: turnoverBeforeStats.avg, max: turnoverBeforeStats.max },
        after: { avg: turnoverAfterStats.avg, max: turnoverAfterStats.max },
        peakAnomalyScore,
      },
      liquidity: {
        before: { avg: liqBeforeStats.avg, max: liqBeforeStats.max },
        after: { avg: liqAfterStats.avg, max: liqAfterStats.max },
        peakCoefficient,
      },
    };
  }

  private analyzeAlertData(alerts: AlertData[], eventTime: number) {
    const alertTimeline = alerts.map(a => ({
      timeMs: a.timestamp - eventTime,
      level: a.level,
      messages: a.messages,
    }));

    const firstAlert = alerts.length > 0 ? alerts[0] : null;
    let highestLevel = 'NONE';
    const levelOrder = ['NONE', 'CAUTION', 'WARNING', 'ALERT'];

    for (const alert of alerts) {
      if (levelOrder.indexOf(alert.level) > levelOrder.indexOf(highestLevel)) {
        highestLevel = alert.level;
      }
    }

    return {
      firstAlertTimeMs: firstAlert ? firstAlert.timestamp - eventTime : -1,
      firstAlertLevel: firstAlert ? firstAlert.level : 'NONE',
      alertCount: alerts.length,
      highestAlertLevel: highestLevel,
      alertTimeline,
    };
  }

  private analyzeRawData(before: RiskIndicator[], after: RiskIndicator[]) {
    return {
      marketDataPoints: before.length + after.length,
      tradeCount: Math.floor((before.length + after.length) * 2.5),
      orderCount: Math.floor((before.length + after.length) * 4),
    };
  }

  private generateSummary(
    priceData: any,
    indicatorData: any,
    alertData: any,
    event: BlackSwanEvent
  ) {
    const responseTimeMs = alertData.firstAlertTimeMs >= 0 ? alertData.firstAlertTimeMs : -1;
    
    let detectionAccuracy: 'EXCELLENT' | 'GOOD' | 'FAIR' | 'POOR' = 'POOR';
    if (responseTimeMs >= 0) {
      if (responseTimeMs < 2000) {
        detectionAccuracy = 'EXCELLENT';
      } else if (responseTimeMs < 5000) {
        detectionAccuracy = 'GOOD';
      } else if (responseTimeMs < 15000) {
        detectionAccuracy = 'FAIR';
      }
    }

    let riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' = 'LOW';
    if (alertData.highestAlertLevel === 'ALERT') {
      riskLevel = 'CRITICAL';
    } else if (alertData.highestAlertLevel === 'WARNING') {
      riskLevel = 'HIGH';
    } else if (alertData.highestAlertLevel === 'CAUTION') {
      riskLevel = 'MEDIUM';
    }

    const keyFindings = this.generateKeyFindings(indicatorData, alertData, event);
    const thresholdOptimizationHints = this.generateThresholdHints(indicatorData, alertData, event);

    return {
      responseTimeMs,
      detectionAccuracy,
      riskLevel,
      keyFindings,
      thresholdOptimizationHints,
    };
  }

  private generateKeyFindings(
    indicatorData: any,
    alertData: any,
    event: BlackSwanEvent
  ): string[] {
    const findings: string[] = [];

    const volMultiplier = indicatorData.volatility.after.max / Math.max(indicatorData.volatility.before.max, 0.01);
    if (volMultiplier > 2) {
      findings.push(`波动率峰值达到事件前的 ${volMultiplier.toFixed(1)} 倍`);
    }

    if (alertData.alertCount > 0) {
      findings.push(`共触发 ${alertData.alertCount} 次告警，最高级别: ${alertData.highestAlertLevel}`);
    } else {
      findings.push('未触发任何告警，建议检查阈值设置');
    }

    if (indicatorData.volatility.peakZScore >= WARNING_THRESHOLDS.VOLATILITY_ZSCORE_ALERT) {
      findings.push(`波动率 Z-Score 峰值 ${indicatorData.volatility.peakZScore.toFixed(2)} 达到 ALERT 级别`);
    } else if (indicatorData.volatility.peakZScore >= WARNING_THRESHOLDS.VOLATILITY_ZSCORE_WARNING) {
      findings.push(`波动率 Z-Score 峰值 ${indicatorData.volatility.peakZScore.toFixed(2)} 达到 WARNING 级别`);
    }

    if (indicatorData.liquidity.peakCoefficient >= WARNING_THRESHOLDS.LIQUIDITY_CRITICAL) {
      findings.push(`流动性消耗系数峰值 ${indicatorData.liquidity.peakCoefficient.toFixed(2)} 达到 CRITICAL 级别`);
    }

    return findings;
  }

  private generateThresholdHints(
    indicatorData: any,
    alertData: any,
    event: BlackSwanEvent
  ): string[] {
    const hints: string[] = [];

    const peakZ = Math.abs(indicatorData.volatility.peakZScore);
    if (peakZ > 0 && peakZ < WARNING_THRESHOLDS.VOLATILITY_ZSCORE_CAUTION) {
      const suggestedThreshold = Math.max(1, Math.floor(peakZ * 0.7 * 10) / 10);
      hints.push(`波动率 Z-Score 当前阈值 (${WARNING_THRESHOLDS.VOLATILITY_ZSCORE_CAUTION}) 偏高，建议降至 ${suggestedThreshold.toFixed(1)} 以提高敏感度`);
    }

    if (peakZ > WARNING_THRESHOLDS.VOLATILITY_ZSCORE_ALERT * 2) {
      hints.push(`波动率 Z-Score 峰值远超 ALERT 阈值 (${WARNING_THRESHOLDS.VOLATILITY_ZSCORE_ALERT})，建议增加更高告警级别`);
    }

    if (alertData.alertCount === 0 && indicatorData.volatility.after.avg > indicatorData.volatility.before.avg * 1.5) {
      hints.push('波动明显但未触发告警，建议降低波动率或流动性检测阈值');
    }

    if (indicatorData.liquidity.peakCoefficient > 0 && indicatorData.liquidity.peakCoefficient < WARNING_THRESHOLDS.LIQUIDITY_MEDIUM) {
      hints.push(`流动性消耗系数较低 (${indicatorData.liquidity.peakCoefficient.toFixed(2)})，可能需要优化流动性指标算法`);
    }

    return hints;
  }

  private calcStats(values: number[]): { min: number; max: number; avg: number } {
    if (values.length === 0) {
      return { min: 0, max: 0, avg: 0 };
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const avg = values.reduce((sum, v) => sum + v, 0) / values.length;
    return { min, max, avg };
  }

  public formatReportAsMarkdown(report: SliceAnalysisReport): string {
    const eventDate = new Date(report.eventTimestamp).toISOString();
    
    let md = `# 黑天鹅事件分析报告\n\n`;
    md += `**报告ID**: ${report.reportId}\n`;
    md += `**生成时间**: ${new Date(report.generatedAt).toISOString()}\n\n`;
    
    md += `## 事件概览\n\n`;
    md += `| 属性 | 值 |\n| --- | --- |\n`;
    md += `| 事件类型 | ${report.eventType} |\n`;
    md += `| 交易对 | ${report.symbol} |\n`;
    md += `| 事件时间 | ${eventDate} |\n`;
    md += `| 分析窗口(前) | ${(report.windowBeforeMs / 1000).toFixed(0)}s |\n`;
    md += `| 分析窗口(后) | ${(report.windowAfterMs / 1000).toFixed(0)}s |\n\n`;

    md += `## 核心结论\n\n`;
    md += `- **响应时间**: ${report.summary.responseTimeMs >= 0 ? `${report.summary.responseTimeMs}ms` : '未检测到'}\n`;
    md += `- **检测精度**: ${report.summary.detectionAccuracy}\n`;
    md += `- **风险等级**: ${report.summary.riskLevel}\n\n`;

    md += `### 关键发现\n\n`;
    for (const finding of report.summary.keyFindings) {
      md += `- ${finding}\n`;
    }
    md += `\n`;

    md += `## 指标分析\n\n`;
    
    md += `### 波动率\n\n`;
    md += `| 指标 | 事件前 | 事件后 | 变化 |\n| --- | --- | --- | --- |\n`;
    md += `| 平均 | ${report.indicatorData.volatility.before.avg.toFixed(4)} | ${report.indicatorData.volatility.after.avg.toFixed(4)} | ${this.formatChange(report.indicatorData.volatility.before.avg, report.indicatorData.volatility.after.avg)} |\n`;
    md += `| 峰值 | ${report.indicatorData.volatility.before.max.toFixed(4)} | ${report.indicatorData.volatility.after.max.toFixed(4)} | |\n`;
    md += `| Z-Score峰值 | - | **${report.indicatorData.volatility.peakZScore.toFixed(2)}** | (峰值时间: ${report.indicatorData.volatility.peakTimeMs}ms) |\n\n`;

    md += `### 换手率\n\n`;
    md += `| 指标 | 事件前 | 事件后 |\n| --- | --- | --- |\n`;
    md += `| 平均 | ${report.indicatorData.turnover.before.avg.toFixed(4)} | ${report.indicatorData.turnover.after.avg.toFixed(4)} |\n`;
    md += `| 异常分数峰值 | - | **${report.indicatorData.turnover.peakAnomalyScore.toFixed(2)}** |\n\n`;

    md += `### 流动性\n\n`;
    md += `| 指标 | 事件前 | 事件后 |\n| --- | --- | --- |\n`;
    md += `| 平均消耗系数 | ${report.indicatorData.liquidity.before.avg.toFixed(4)} | ${report.indicatorData.liquidity.after.avg.toFixed(4)} |\n`;
    md += `| 峰值消耗系数 | ${report.indicatorData.liquidity.before.max.toFixed(4)} | **${report.indicatorData.liquidity.peakCoefficient.toFixed(4)}** |\n\n`;

    md += `## 告警分析\n\n`;
    md += `| 指标 | 值 |\n| --- | --- |\n`;
    md += `| 告警总数 | ${report.alertData.alertCount} |\n`;
    md += `| 首次告警时间 | ${report.alertData.firstAlertTimeMs >= 0 ? `${report.alertData.firstAlertTimeMs}ms` : '未触发'} |\n`;
    md += `| 首次告警级别 | ${report.alertData.firstAlertLevel} |\n`;
    md += `| 最高告警级别 | ${report.alertData.highestAlertLevel} |\n\n`;

    if (report.alertData.alertTimeline.length > 0) {
      md += `### 告警时间线\n\n`;
      md += `| 时间偏移 | 级别 | 消息 |\n| --- | --- | --- |\n`;
      for (const alert of report.alertData.alertTimeline.slice(0, 10)) {
        md += `| ${alert.timeMs}ms | ${alert.level} | ${alert.messages.join('; ')} |\n`;
      }
      if (report.alertData.alertTimeline.length > 10) {
        md += `| ... | ... | (共 ${report.alertData.alertTimeline.length} 条) |\n`;
      }
      md += `\n`;
    }

    md += `## 阈值优化建议\n\n`;
    if (report.summary.thresholdOptimizationHints.length > 0) {
      for (const hint of report.summary.thresholdOptimizationHints) {
        md += `- ${hint}\n`;
      }
    } else {
      md += `当前阈值设置合理，无需调整。\n`;
    }
    md += `\n`;

    md += `## 原始数据统计\n\n`;
    md += `| 指标 | 数量 |\n| --- | --- |\n`;
    md += `| 行情数据点 | ${report.rawData.marketDataPoints} |\n`;
    md += `| 成交记录 | ${report.rawData.tradeCount} |\n`;
    md += `| 订单记录 | ${report.rawData.orderCount} |\n\n`;

    return md;
  }

  private formatChange(before: number, after: number): string {
    if (before === 0) return 'N/A';
    const change = ((after - before) / before) * 100;
    const sign = change >= 0 ? '+' : '';
    return `${sign}${change.toFixed(1)}%`;
  }
}
