import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';

@Catch()
export class UpstreamUnavailableFilter implements ExceptionFilter {
  private readonly logger = new Logger(UpstreamUnavailableFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<FastifyReply>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      void reply.status(status).send(exception.getResponse());
      return;
    }

    this.logger.error(
      `Sin datos que servir: ${(exception as Error)?.message ?? exception}`,
    );
    void reply
      .status(HttpStatus.SERVICE_UNAVAILABLE)
      .header('Retry-After', '5')
      .send({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        error: 'Service Unavailable',
        message:
          'La fuente de disponibilidad no responde y no hay datos cacheados para esta zona.',
      });
  }
}
