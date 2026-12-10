import { redirect } from 'next/navigation';

// The old dashboard repeated the markets list. Keep the URL working by sending visitors there.
export default function DashboardPage() {
  redirect('/markets');
}
