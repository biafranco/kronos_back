import { PrismaService } from '../prisma/prisma.service.js';
import { Test, TestingModule } from '@nestjs/testing';
import { FocusService } from './focus.service.js';

describe('FocusService', () => {
  let service: FocusService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [FocusService, { provide: PrismaService, useValue: {} }],
    }).compile();

    service = module.get<FocusService>(FocusService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
