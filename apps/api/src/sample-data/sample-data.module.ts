import { Module } from '@nestjs/common';
import { SampleDataController } from './sample-data.controller';
import { SampleDataGuideService } from './sample-data-guide.service';
import { SampleDataService } from './sample-data.service';

@Module({ controllers: [SampleDataController], providers: [SampleDataService, SampleDataGuideService] })
export class SampleDataModule {}
