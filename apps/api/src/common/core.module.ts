import { Global, Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { DatabaseService } from "../db";
import { CryptoService } from "./crypto.service";
import { RedisService } from "./redis.service";
import { R2StorageService } from "./r2-storage.service";
import { AuditService } from "./audit.service";
import { QueuesService } from "./queues.service";
import { AuthTenantGuard } from "./guards/auth-tenant.guard";
import { CsrfGuard } from "./guards/csrf.guard";
import { GlobalHttpExceptionFilter } from "./filters/http-exception.filter";

@Global()
@Module({
  providers: [
    DatabaseService,
    CryptoService,
    RedisService,
    R2StorageService,
    AuditService,
    QueuesService,
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: AuthTenantGuard },
    { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter },
  ],
  exports: [
    DatabaseService,
    CryptoService,
    RedisService,
    R2StorageService,
    AuditService,
    QueuesService,
  ],
})
export class CoreModule {}
