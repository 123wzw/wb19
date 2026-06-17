import { OrderData, TradeData, MarketData } from 'shared/types';
import { SYMBOLS } from 'shared/constants';

export class DataValidator {
  private lastErrors: string[] = [];

  public validateOrder(order: any): order is OrderData {
    this.lastErrors = [];

    if (!order || typeof order !== 'object') {
      this.lastErrors.push('Order must be an object');
      return false;
    }

    if (!order.symbol || typeof order.symbol !== 'string') {
      this.lastErrors.push('symbol is required and must be a string');
    } else if (!SYMBOLS.includes(order.symbol)) {
      this.lastErrors.push(`symbol ${order.symbol} is not supported`);
    }

    if (!order.traderId || typeof order.traderId !== 'string') {
      this.lastErrors.push('traderId is required and must be a string');
    }

    if (!order.side || !['BUY', 'SELL'].includes(order.side)) {
      this.lastErrors.push('side must be BUY or SELL');
    }

    if (!order.orderType || !['MARKET', 'LIMIT', 'STOP'].includes(order.orderType)) {
      this.lastErrors.push('orderType must be MARKET, LIMIT, or STOP');
    }

    if (typeof order.price !== 'number' || order.price <= 0) {
      this.lastErrors.push('price must be a positive number');
    }

    if (typeof order.quantity !== 'number' || order.quantity <= 0) {
      this.lastErrors.push('quantity must be a positive number');
    }

    if (order.status && !['NEW', 'FILLED', 'CANCELLED', 'PARTIAL'].includes(order.status)) {
      this.lastErrors.push('status must be NEW, FILLED, CANCELLED, or PARTIAL');
    }

    return this.lastErrors.length === 0;
  }

  public validateTrade(trade: any): trade is TradeData {
    this.lastErrors = [];

    if (!trade || typeof trade !== 'object') {
      this.lastErrors.push('Trade must be an object');
      return false;
    }

    if (!trade.orderId || typeof trade.orderId !== 'string') {
      this.lastErrors.push('orderId is required and must be a string');
    }

    if (!trade.symbol || typeof trade.symbol !== 'string') {
      this.lastErrors.push('symbol is required and must be a string');
    } else if (!SYMBOLS.includes(trade.symbol)) {
      this.lastErrors.push(`symbol ${trade.symbol} is not supported`);
    }

    if (!trade.traderId || typeof trade.traderId !== 'string') {
      this.lastErrors.push('traderId is required and must be a string');
    }

    if (!trade.side || !['BUY', 'SELL'].includes(trade.side)) {
      this.lastErrors.push('side must be BUY or SELL');
    }

    if (typeof trade.price !== 'number' || trade.price <= 0) {
      this.lastErrors.push('price must be a positive number');
    }

    if (typeof trade.quantity !== 'number' || trade.quantity <= 0) {
      this.lastErrors.push('quantity must be a positive number');
    }

    return this.lastErrors.length === 0;
  }

  public validateMarketData(md: any): md is MarketData {
    this.lastErrors = [];

    if (!md || typeof md !== 'object') {
      this.lastErrors.push('Market data must be an object');
      return false;
    }

    if (!md.symbol || typeof md.symbol !== 'string') {
      this.lastErrors.push('symbol is required and must be a string');
    } else if (!SYMBOLS.includes(md.symbol)) {
      this.lastErrors.push(`symbol ${md.symbol} is not supported`);
    }

    if (typeof md.lastPrice !== 'number' || md.lastPrice <= 0) {
      this.lastErrors.push('lastPrice must be a positive number');
    }

    if (typeof md.bidPrice !== 'number' || md.bidPrice <= 0) {
      this.lastErrors.push('bidPrice must be a positive number');
    }

    if (typeof md.askPrice !== 'number' || md.askPrice <= 0) {
      this.lastErrors.push('askPrice must be a positive number');
    }

    if (typeof md.bidSize !== 'number' || md.bidSize < 0) {
      this.lastErrors.push('bidSize must be a non-negative number');
    }

    if (typeof md.askSize !== 'number' || md.askSize < 0) {
      this.lastErrors.push('askSize must be a non-negative number');
    }

    if (typeof md.high24h !== 'number' || md.high24h <= 0) {
      this.lastErrors.push('high24h must be a positive number');
    }

    if (typeof md.low24h !== 'number' || md.low24h <= 0) {
      this.lastErrors.push('low24h must be a positive number');
    }

    if (typeof md.volume24h !== 'number' || md.volume24h < 0) {
      this.lastErrors.push('volume24h must be a non-negative number');
    }

    return this.lastErrors.length === 0;
  }

  public getLastErrors(): string[] {
    return this.lastErrors;
  }
}
