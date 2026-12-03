import { OnboardingService } from './onboarding.service.js';
import { JwtGuard } from '../auth/guards/jwt/jwt.guard.js';
import { Test, TestingModule } from '@nestjs/testing';
import { OnboardingController } from './onboarding.controller.js';

describe('OnboardingController', () => {
  let controller: OnboardingController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [OnboardingController],
      providers: [{ provide: OnboardingService, useValue: {} }],
    })
      .overrideGuard(JwtGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<OnboardingController>(OnboardingController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
