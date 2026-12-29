import { Module } from '@nestjs/common';
import { AuditController } from './audit.controller.js';
import { Denials } from './denied.js';

@Module({ controllers: [AuditController], providers: [Denials] })
export class AuditModule {}
