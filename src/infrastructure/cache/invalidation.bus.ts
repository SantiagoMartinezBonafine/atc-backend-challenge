import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';

export type InvalidationMessage =
  | { kind: 'slots'; clubId: number; courtId: number; dates: string[] }
  | { kind: 'courts'; clubId: number }
  | { kind: 'clubs-list'; placeId: string };

export type InvalidationListener = (message: InvalidationMessage) => void;

const CHANNEL = 'atc:v1:invalidate';

@Injectable()
export class InvalidationBus implements OnModuleDestroy {
  private readonly logger = new Logger(InvalidationBus.name);
  private readonly listeners = new Set<InvalidationListener>();
  private subscriber: Redis | null = null;
  private publisher: Redis | null = null;
  private readonly instanceId = `${process.pid}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  attach(publisher: Redis, subscriber: Redis): void {
    this.publisher = publisher;
    this.subscriber = subscriber;
    subscriber.subscribe(CHANNEL).catch((error: Error) => {
      this.logger.warn(`No se pudo suscribir a ${CHANNEL}: ${error.message}`);
    });
    subscriber.on('message', (channel: string, payload: string) => {
      if (channel !== CHANNEL) return;
      try {
        const parsed = JSON.parse(payload) as {
          from: string;
          message: InvalidationMessage;
        };
        if (parsed.from === this.instanceId) return;
        this.emitLocal(parsed.message);
      } catch {
      }
    });
  }

  onInvalidate(listener: InvalidationListener): void {
    this.listeners.add(listener);
  }

  private emitLocal(message: InvalidationMessage): void {
    for (const listener of this.listeners) {
      try {
        listener(message);
      } catch (error) {
        this.logger.warn(`listener fallo: ${(error as Error).message}`);
      }
    }
  }

  publish(message: InvalidationMessage): void {
    this.emitLocal(message);
    if (!this.publisher) return;
    this.publisher
      .publish(CHANNEL, JSON.stringify({ from: this.instanceId, message }))
      .catch(() => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    this.listeners.clear();
    try {
      await this.subscriber?.quit();
    } catch {
      this.subscriber?.disconnect();
    }
  }
}
