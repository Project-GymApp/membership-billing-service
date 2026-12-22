import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

describe('performance', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('confirms an enrollment within 3 s with every dependency answering in 300 ms', async () => {
    const gym = await Gym.ready(service);
    await gym.enrolled();
    service.deps.delayMs = 300;
    try {
      const timings: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        await gym.enrolled();
        timings.push(performance.now() - t0);
      }
      expect(Math.max(...timings)).toBeLessThan(3000);
      expect(Math.min(...timings)).toBeLessThan(1200);
    } finally {
      service.deps.delayMs = 0;
    }
  });
});
