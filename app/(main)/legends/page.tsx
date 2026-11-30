import type { Metadata } from 'next';
import LegendsPage from '../admin/legends/page';

export const metadata: Metadata = {
  title: 'Легенды ФГЦ (FGC Legends)',
  description: 'узнайте наиболее известных представителей жанра файтинг-игр в СНГ и проголосуйте за тех, кого ещё нет в списке легенд.',
};

export default function Page() {
  return <LegendsPage />;
}
