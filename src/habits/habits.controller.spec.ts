import { HabitsService } from './habits.service.js';
import { JwtGuard } from '../auth/guards/jwt/jwt.guard.js';
import { Test, TestingModule } from '@nestjs/testing';
import { HabitsController } from './habits.controller.js';

describe('HabitsController', () => {
  let controller: HabitsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HabitsController],
      providers: [{ provide: HabitsService, useValue: {} }],
    })
      .overrideGuard(JwtGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<HabitsController>(HabitsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
