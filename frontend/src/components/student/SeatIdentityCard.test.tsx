import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import SeatIdentityCard from './SeatIdentityCard';

describe('SeatIdentityCard', () => {
  it('shows photo, name, registered number, seat/PC and waiting-for-approval state', () => {
    render(
      <SeatIdentityCard
        seat={{
          assigned: true,
          seatNo: 12,
          deviceId: 'LAB-PC-12',
          deviceName: 'LAB-PC-12',
          name: 'Asha Rao',
          rollNo: '2026CS001',
          photoUrl: 'https://example.test/asha.jpg',
          identityApproved: false,
          onAssignedPc: true,
        }}
      />
    );
    expect(screen.getByAltText('Photo of Asha Rao')).toBeInTheDocument();
    expect(screen.getByText('Asha Rao')).toBeInTheDocument();
    expect(screen.getByText('2026CS001')).toBeInTheDocument();
    expect(screen.getByText(/Seat 12 · LAB-PC-12/)).toBeInTheDocument();
    expect(screen.getByText(/waiting for invigilator approval/i)).toBeInTheDocument();
  });

  it('shows initials without a photo and the approved state', () => {
    render(
      <SeatIdentityCard
        seat={{
          assigned: true,
          seatNo: 3,
          deviceId: 'LAB-PC-03',
          deviceName: 'LAB-PC-03',
          name: 'Bala Kumar',
          rollNo: '2026CS002',
          photoUrl: null,
          identityApproved: true,
          onAssignedPc: true,
        }}
      />
    );
    expect(screen.getByText('BK')).toBeInTheDocument();
    expect(screen.getByText(/identity approved/i)).toBeInTheDocument();
  });
});
