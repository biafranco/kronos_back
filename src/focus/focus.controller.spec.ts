import { FocusService } from './focus.service.js';
import { JwtGuard } from '../auth/guards/jwt/jwt.guard.js';
import { Test, TestingModule } from '@nestjs/testing';
import { FocusController } from './focus.controller.js';

describe('FocusController', () => {
  let controller: FocusController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [FocusController],
      providers: [{ provide: FocusService, useValue: {} }],
    })
      .overrideGuard(JwtGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<FocusController>(FocusController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
