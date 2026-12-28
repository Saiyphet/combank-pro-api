import { Module } from '@nestjs/common';
import { HandRoundsController, ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';

@Module({
    controllers: [ImportsController, HandRoundsController],
    providers: [ImportsService],
})
export class ImportsModule { }