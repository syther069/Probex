import { describe, expect, it } from 'vitest';
import DashboardPage from '@/app/dashboard/page';

describe('/dashboard', () => {
  it('sends visitors to the markets list', () => {
    let digest = '';
    try {
      DashboardPage();
    } catch (error) {
      digest = String((error as { digest?: string }).digest ?? '');
    }
    expect(digest).toContain('/markets');
    expect(digest).toContain('307');
  });
});
