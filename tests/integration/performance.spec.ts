import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/**
 * SC-001: an enrollment is confirmed within 3 seconds of submission. The four
 * outbound reads run in parallel, so 300 ms per dependency costs ~300 ms, not
 * 1.2 s.
 */
describe('performance', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('confirms an enrollment within 3 s with every dependency answering in 300 ms', async () => {
    const gym = await Gym.ready(service);
    await gym.enrolled(); // warm: tokens obtained, connections open
    service.deps.delayMs = 300;
    try {
      const timings: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        await gym.enrolled();
        timings.push(performance.now() - t0);
      }
      expect(Math.max(...timings)).toBeLessThan(3000);
      // Parallel, not sequential: well under four dependency delays.
      expect(Math.min(...timings)).toBeLessThan(1200);
    } finally {
      service.deps.delayMs = 0;
    }
  });
});
