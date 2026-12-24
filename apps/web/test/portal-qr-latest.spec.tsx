import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* QR de alta: nunca se ve el de otro profesional. Datos ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/QrPoster', () => ({ __esModule: true, default: ({ value }: { value: string }) => value }));
const mockViewer = { userId: 'a', role: 'OWNER', isClinician: true };
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import PortalQrPage from '../app/settings/portal-qr/page';
import { answer, open, pick, startNetwork, stopNetwork } from './pending-requests';

const TEAM = { professionals: [{ id: 'a', name: 'Profesional A' }, { id: 'b', name: 'Profesional B' }] };
const team = (path: string) => (path.startsWith('/scheduling/professionals') ? TEAM : undefined);
afterEach(stopNetwork);

describe('QR de alta', () => {
  const link = (token: string) => ({ exists: true, isActive: true, token, rotatedAt: '2027-01-05T09:00:00.000Z' });

  it('el QR de A desaparece en el mismo pintado y no vuelve aunque conteste el último', async () => {
    startNetwork(team);
    const view = await open(<PortalQrPage />);
    await answer('intake-link', link('TOKEN-A'));
    expect(view.text()).toContain('TOKEN-A');
    pick('select', 'b');
    expect(view.text()).not.toContain('TOKEN-A');
    await view.settle();
    pick('select', 'a');
    await view.settle();
    await answer('/a', link('TOKEN-A'));
    await answer('/b', link('TOKEN-B'));
    expect(view.text()).toContain('TOKEN-A');
    expect(view.text()).not.toContain('TOKEN-B');
  });
});
