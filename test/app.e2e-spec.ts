import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as request from 'supertest';

import { AppModule } from '../src/app.module';
import { ALQUILA_TU_CANCHA_CLIENT } from '../src/domain/ports/aquila-tu-cancha.client';

describe('API (e2e)', () => {
  let app: INestApplication;

  const clienteFalso = {
    getClubs: jest.fn(async () => [{ id: 1, name: 'Club Uno' }]),
    getCourts: jest.fn(async () => [{ id: 10, name: 'Cancha 1' }]),
    getAvailableSlots: jest.fn(async () => [
      {
        price: 8000,
        duration: 60,
        datetime: '2022-08-25 10:00:00',
        start: '10:00',
        end: '11:00',
        _priority: 0,
      },
    ]),
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ALQUILA_TU_CANCHA_CLIENT)
      .useValue(clienteFalso)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /search devuelve clubes con canchas y disponibilidad', async () => {
    const res = await request(app.getHttpServer())
      .get('/search')
      .query({ placeId: 'ChIJW9fXNZNTtpURV6VYAumGQOw', date: '2022-08-25' })
      .expect(200);

    expect(res.body).toEqual([
      {
        id: 1,
        name: 'Club Uno',
        courts: [
          {
            id: 10,
            name: 'Cancha 1',
            available: [
              {
                price: 8000,
                duration: 60,
                datetime: '2022-08-25 10:00:00',
                start: '10:00',
                end: '11:00',
                _priority: 0,
              },
            ],
          },
        ],
      },
    ]);
  });

  it('GET /search rechaza una fecha con formato invalido', async () => {
    await request(app.getHttpServer())
      .get('/search')
      .query({ placeId: 'x', date: '25-08-2022' })
      .expect(400);
  });

  it('GET /search rechaza si falta placeId', async () => {
    await request(app.getHttpServer())
      .get('/search')
      .query({ date: '2022-08-25' })
      .expect(400);
  });

  it('POST /events acepta un booking_created y responde 202', async () => {
    await request(app.getHttpServer())
      .post('/events')
      .send({
        type: 'booking_created',
        clubId: 1,
        courtId: 10,
        slot: {
          price: 8000,
          duration: 60,
          datetime: '2022-08-25 10:00:00',
          start: '10:00',
          end: '11:00',
          _priority: 0,
        },
      })
      .expect(202);
  });

  it('POST /events rechaza un evento con forma invalida', async () => {
    await request(app.getHttpServer())
      .post('/events')
      .send({ type: 'algo_raro', clubId: 1 })
      .expect(400);
  });

  it('GET /health responde ok', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /metrics expone hit rate, presupuesto y memoria', async () => {
    const res = await request(app.getHttpServer()).get('/metrics').expect(200);
    expect(res.body).toHaveProperty('cache');
    expect(res.body).toHaveProperty('upstream');
    expect(res.body).toHaveProperty('memory.heapUsedMb');
  });
});
