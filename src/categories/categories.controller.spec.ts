import { CategoriesService } from './categories.service.js';
import { JwtGuard } from '../auth/guards/jwt/jwt.guard.js';
import { Test, TestingModule } from '@nestjs/testing';
import { CategoriesController } from './categories.controller.js';

describe('CategoriesController', () => {
  let controller: CategoriesController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CategoriesController],
      providers: [{ provide: CategoriesService, useValue: {} }],
    })
      .overrideGuard(JwtGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<CategoriesController>(CategoriesController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
