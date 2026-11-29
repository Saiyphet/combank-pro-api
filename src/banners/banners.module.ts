import { Module } from '@nestjs/common';
import { AdminImagesController, BannersAdminController, BannersController } from './banners.controller';
import { BannersService } from './banners.service';

@Module({ controllers: [BannersController, BannersAdminController, AdminImagesController], providers: [BannersService] })
export class BannersModule { }