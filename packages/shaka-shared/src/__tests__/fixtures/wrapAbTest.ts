import { abTest } from '../../ab-test-registry';

export function wrapAbTest(name: string): void {
  abTest(name, { startingPath: '/page' }, async () => {});
}
