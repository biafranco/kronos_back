import { GoalsService } from './goals.service.js';
import { JwtGuard } from '../auth/guards/jwt/jwt.guard.js';
import { Test, TestingModule } from '@nestjs/testing';
import { GoalsController } from './goals.controller.js';

describe('GoalsController', () => {
  let controller: GoalsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [GoalsController],
      providers: [{ provide: GoalsService, useValue: {} }],
    })
      .overrideGuard(JwtGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<GoalsController>(GoalsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
