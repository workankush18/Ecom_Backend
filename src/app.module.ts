import { Controller, Get, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CatalogueModule } from './catalogue';
import { CategoriesModule } from './categories';
import { readConfig } from './config';
import { AuthModule } from './auth/auth';
import { VendorsModule } from './vendors';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';

@Controller('health')
class HealthController {
  @Get() health() { return { status: 'ok' }; }
}
@Module({
  imports: [MongooseModule.forRoot(readConfig().MONGODB_URI, { serverSelectionTimeoutMS: 5000 }), CatalogueModule, CategoriesModule, AuthModule, VendorsModule, ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
