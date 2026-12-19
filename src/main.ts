import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { readConfig } from './config';

async function bootstrap() {
  const config = readConfig();
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.use(helmet());
  app.enableCors({ origin: config.CORS_ALLOWED_ORIGINS.split(',').map((s) => s.trim()), exposedHeaders: ['Retry-After'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.setGlobalPrefix('api/v1');
  const document = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('PAHADORA API').setVersion('1').build());
  SwaggerModule.setup('api/docs', app, document);
  await app.listen(config.PORT, config.BIND_HOST);
}
void bootstrap();
