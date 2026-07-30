import { HttpService } from '@nestjs/axios';
import { Inject, Injectable } from '@nestjs/common';
import * as http from 'http';
import * as https from 'https';

import { Club } from '../../domain/model/club';
import { Court } from '../../domain/model/court';
import { Slot } from '../../domain/model/slot';
import { AlquilaTuCanchaClient } from '../../domain/ports/aquila-tu-cancha.client';
import { APP_CONFIG, AppConfig } from '../../config/configuration';
import { toDateKey } from '../cache/cache-keys';

@Injectable()
export class HTTPAlquilaTuCanchaClient implements AlquilaTuCanchaClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly httpAgent: http.Agent;
  private readonly httpsAgent: https.Agent;

  constructor(
    private readonly httpService: HttpService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.baseUrl = config.atcBaseUrl;
    this.timeoutMs = config.httpTimeoutMs;
    const agentOptions = { keepAlive: true, maxSockets: 64, timeout: 30000 };
    this.httpAgent = new http.Agent(agentOptions);
    this.httpsAgent = new https.Agent(agentOptions);
  }

  private get requestDefaults() {
    return {
      baseURL: this.baseUrl,
      timeout: this.timeoutMs,
      httpAgent: this.httpAgent,
      httpsAgent: this.httpsAgent,
      validateStatus: (status: number) =>
        (status >= 200 && status < 300) || status === 404,
    };
  }

  async getClubs(placeId: string): Promise<Club[]> {
    const res = await this.httpService.axiosRef.get<Club[]>('clubs', {
      ...this.requestDefaults,
      params: { placeId },
    });
    return res.data;
  }

  async getCourts(clubId: number): Promise<Court[]> {
    const res = await this.httpService.axiosRef.get<Court[]>(
      `/clubs/${clubId}/courts`,
      this.requestDefaults,
    );
    return res.status === 404 ? [] : res.data;
  }

  async getAvailableSlots(
    clubId: number,
    courtId: number,
    date: Date,
  ): Promise<Slot[]> {
    const res = await this.httpService.axiosRef.get<Slot[]>(
      `/clubs/${clubId}/courts/${courtId}/slots`,
      { ...this.requestDefaults, params: { date: toDateKey(date) } },
    );
    return res.status === 404 ? [] : res.data;
  }
}
